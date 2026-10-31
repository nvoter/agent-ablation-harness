"use strict";
const fs = require("fs");
const settings = require("./settings");

class ChatClient {
  constructor({ model = settings.model, baseUrl = settings.endpoint, apiKey = settings.apiKey, tracePath } = {}) {
    Object.assign(this, { model, baseUrl, apiKey, tracePath });
    this.stats = { requests: 0, toolCalls: 0, promptTokens: 0, completionTokens: 0, truncatedResponses: 0 };
  }
  async createChatCompletion({ messages, tools, toolChoice = "auto" }) {
    const isOpenAI = /^https:\/\/api\.openai\.com\/v1\/chat\/completions\/?$/.test(this.baseUrl);
    const payload = { model: this.model, messages, temperature: settings.temperature,
      ...(isOpenAI
        ? { max_completion_tokens: settings.maxTokens }
        : { max_tokens: settings.maxTokens }),
      stream: false };
    if (tools?.length) Object.assign(payload, { tools, tool_choice: toolChoice });
    const headers = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    this.stats.requests++;
    const started = Date.now();
    const response = await fetch(this.baseUrl, { method: "POST", headers,
      body: JSON.stringify(payload), signal: AbortSignal.timeout(settings.timeoutMs) });
    const raw = await response.text();
    if (!response.ok) throw new Error(`Model API HTTP ${response.status}: ${raw.slice(0, 2000)}`);
    let result;
    try { result = JSON.parse(raw); } catch { throw new Error("Model API returned invalid JSON"); }
    const choice = result.choices?.[0];
    if (!choice?.message) throw new Error("Model API returned no choices[0].message");
    const calls = choice.message.tool_calls || [];
    this.stats.toolCalls += calls.length;
    this.stats.promptTokens += Number(result.usage?.prompt_tokens || 0);
    this.stats.completionTokens += Number(result.usage?.completion_tokens || 0);
    if (choice.finish_reason === "length") this.stats.truncatedResponses++;
    if (this.tracePath) fs.appendFileSync(this.tracePath, JSON.stringify({
      at: new Date().toISOString(), elapsedMs: Date.now() - started, request: payload, response: result,
    }) + "\n");
    return result;
  }
}
module.exports = { ChatClient };
