"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-tests-"));
process.env.BENCH_SUBSET = path.join(root, "subset.json");
process.env.BENCH_JAVABENCH_ROOT = path.join(root, "jb");
fs.writeFileSync(process.env.BENCH_SUBSET, JSON.stringify({ task_ids: ["PA04/A.java", "PA04/B.java"] }));
function write(file, content, mode) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, { mode }); }
const jb = process.env.BENCH_JAVABENCH_ROOT;
const tasks = ["A", "B"].map(name => ({ task_id: `PA04/${name}.java`, target: `${name}.java`,
  code: `\u0060\u0060\u0060java\npublic class ${name} { public int f() { // TODO\nreturn 0; } }\n\u0060\u0060\u0060`, code_context: "" }));
for (const name of ["A", "B"]) for (const suffix of ["", "-Solution"]) {
  write(path.join(jb, "projects", "PA04" + suffix, "src/main/java", name + ".java"), `public class ${name} { public int f() { return 1; } }`);
  write(path.join(jb, "projects", "PA04" + suffix, "pom.xml"), "<project/>");
}
write(path.join(jb, "datasets/minimum-context/data-PA04.jsonl"), tasks.map(t => JSON.stringify(t)).join("\n") + "\n");
write(path.join(jb, "datasets/gold_validation.json"), JSON.stringify({ validation_version: 2, evaluation: {}, valid_task_ids: tasks.map(t => t.task_id) }));
write(path.join(jb, "evaluation.py"), "# fixture");
write(path.join(jb, "app/test_env.py"), "# fixture");
write(path.join(root, "bin/java"), '#!/bin/sh\necho "java.specification.version = 21" >&2\n', 0o755);
write(path.join(root, "bin/mvn"), '#!/bin/sh\necho "BUILD SUCCESS"\n', 0o755);
write(path.join(root, "bin/python"), '#!/bin/sh\nexit 0\n', 0o755);
const fake = path.join(root, "fake-api.js");
write(fake, `let count=0;global.fetch=async(url,options)=>{
 const p=JSON.parse(options.body);count++;
 if(process.env.FAIL_AFTER && count>Number(process.env.FAIL_AFTER)) throw new Error('injected outage');
 const last=p.messages.at(-1); let message;
 if(last.role==='tool' && !process.env.ALWAYS_TOOL) message={role:'assistant',content:'done'};
 else {const active=p.messages.find(m=>m.role==='user').content;const name=active.includes('B.java')?'B':'A';
 message={role:'assistant',content:'',tool_calls:[{id:'call_'+count,type:'function',function:{name:process.env.INVALID_TOOL?'made_up_tool':'replace_active_file',arguments:JSON.stringify({content:'public class '+name+' { public int f() { return 2; } }'})}}]};}
 return {ok:true,text:async()=>JSON.stringify({choices:[{message,finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})};
};`);
const { ChatClient } = require("./chat-client");
const { isPass } = require("./run-ablation");
const { CONFIGS } = require("./configs");
function child(dir, extra={}) {
  return spawnSync(process.execPath, [path.join(__dirname, "run-ablation.js"), "--generate-only"], {
    env: { ...process.env, PATH: path.join(root, "bin") + path.delimiter + process.env.PATH,
      BENCH_PYTHON: path.join(root, "bin/python"), BENCH_RESULTS_DIR: dir,
      BENCH_ONLY: "fb0_b3_mem1_rag0", NODE_OPTIONS: "--require=" + fake, ...extra }, encoding: "utf8", timeout: 30000,
  });
}
test("direct API sends model, tools and parameters, with no backend or required key", async () => {
  const old = global.fetch;
  global.fetch = async (url, options) => {
    assert.equal(url, "http://model/chat");
    assert.equal(options.headers.Authorization, undefined);
    const p=JSON.parse(options.body);
    assert.equal(p.model,"test");assert.equal(p.stream,false);assert.equal(p.tool_choice,"auto");assert.equal(p.tools.length,1);
    return {ok:true,text:async()=>JSON.stringify({choices:[{message:{tool_calls:[{function:{name:"x"}}]},finish_reason:"length"}],usage:{prompt_tokens:7}})};
  };
  try { const c=new ChatClient({model:"test",baseUrl:"http://model/chat"});await c.createChatCompletion({messages:[],tools:[{}]});assert.equal(c.stats.requests,1);assert.equal(c.stats.truncatedResponses,1);assert.equal(c.stats.toolCalls,1); }
  finally {global.fetch=old;}
});
test("partial successful test counts never override failed process or TODO", () => {
  const row={compile_errors:0,compile_returncodes:[0],can_replace:true,has_todo:false,test_success:true,test_returncode:0,test_report_error:null,test_result:[3,3]};
  assert(isPass(row));assert(!isPass({...row,test_returncode:1}));assert(!isPass({...row,has_todo:true}));assert(!isPass({...row,compile_returncodes:[]}));
});
test("checkpoint resume restores memory, skips committed task and enforces immutable settings", () => {
  const dir=path.join(root,"resume");
  let result=child(dir,{FAIL_AFTER:"2"});
  assert.notEqual(result.status,0,result.stdout+result.stderr);
  const check=path.join(dir,"fb0_b3_mem1_rag0/checkpoints");
  assert.equal(fs.readdirSync(check).length,1,result.stdout+result.stderr);
  const first=JSON.parse(fs.readFileSync(path.join(check,"0000.json")));
  assert.equal(first.meta.llmCalls,2);
  assert.equal(first.memoryAfter.entries.length,1);
  // Simulate memory mutated by an uncommitted task.
  write(path.join(dir,"fb0_b3_mem1_rag0/memory-store.json"),JSON.stringify({version:1,entries:[]}));
  result=child(dir);assert.equal(result.status,0,result.stdout+result.stderr);
  assert(!result.stdout.includes('1/2: PA04/A.java'));
  const second=JSON.parse(fs.readFileSync(path.join(check,"0001.json")));
  assert.equal(second.memoryAfter.entries.length,2);
  assert(second.meta.llmCalls<=3);
  result=child(dir,{BENCH_MAX_TOKENS:"1234"});assert.notEqual(result.status,0);assert(result.stderr.includes('settings/code/dataset changed'));
});
test("budget is a strict model-call cap even when the model keeps using tools", () => {
  const dir=path.join(root,"budget");
  const result=child(dir,{ALWAYS_TOOL:"1"});assert.equal(result.status,0,result.stdout+result.stderr);
  const record=JSON.parse(fs.readFileSync(path.join(dir,"fb0_b3_mem1_rag0/checkpoints/0000.json")));
  assert.equal(record.meta.llmCalls,3);assert.equal(record.meta.budgetExhausted,true);
});
test("invalid model tool calls consume budget and remain benchmark outcomes", () => {
  const dir=path.join(root,"invalid-tool");
  const result=child(dir,{ALWAYS_TOOL:"1",INVALID_TOOL:"1"});assert.equal(result.status,0,result.stdout+result.stderr);
  const record=JSON.parse(fs.readFileSync(path.join(dir,"fb0_b3_mem1_rag0/checkpoints/0000.json")));
  assert.equal(record.meta.llmCalls,3);assert.equal(record.meta.toolErrors,3);
  assert(record.sample.completion.includes('// TODO'));
});
test("matrix has exactly sixteen independent factors",()=>{
 assert.equal(CONFIGS.length,16);assert.equal(new Set(CONFIGS.map(c=>c.name)).size,16);
 for(const fb of [false,true]) for(const budget of [3,8]) assert.equal(CONFIGS.filter(c=>c.axes.fb===fb&&c.axes.budget===budget).length,4);
});
process.on("exit",()=>fs.rmSync(root,{recursive:true,force:true}));
