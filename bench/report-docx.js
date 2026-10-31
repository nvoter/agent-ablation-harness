"use strict";
// Optional: npm ci (including devDependencies), then node report-docx.js.
const fs = require("fs");
const path = require("path");
const { Document, Packer, Paragraph, Table, TableRow, TableCell, HeadingLevel } = require("docx");
const root = require("./settings").resultsDir;
const data = JSON.parse(fs.readFileSync(process.argv[2] || path.join(root, "results.json"), "utf8"));
const columns = ["Configuration", "Feedback", "Budget", "Memory", "RAG", "Compiled", "Passed", "Total", "Pass@1"];
const cell = text => new TableCell({ children: [new Paragraph(String(text))] });
const rows = [new TableRow({ children: columns.map(cell) })];
for (const [name, c] of Object.entries(data.configs)) rows.push(new TableRow({ children: [
  name, Number(c.axes.fb), c.axes.budget, Number(c.axes.memory), Number(c.axes.rag), c.compiled,
  c.passed, c.total, (100*c.passAt1).toFixed(1)+"%",
].map(cell) }));
const doc = new Document({ sections: [{ children: [
  new Paragraph({ text: "JavaBench: four-factor ablation (2^4)", heading: HeadingLevel.TITLE }),
  new Paragraph("Model: " + data.model),
  new Paragraph("One generated completion per task and configuration; identical fixed task order."),
  new Table({ rows }),
] }] });
Packer.toBuffer(doc).then(buffer => {
  const out = process.argv[3] || path.join(root, "report.docx");
  fs.writeFileSync(out, buffer); console.log(out);
}).catch(error => { console.error(error); process.exitCode=1; });
