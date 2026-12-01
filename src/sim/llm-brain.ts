// Optional: a real language model drives the simulated call, using the SAME
// system prompt and tool definitions the voice platform will get.
// Default target is Ollama on this computer (free, private, no keys):
//   OLLAMA_URL=http://localhost:11434   OLLAMA_MODEL=qwen2.5-coder:14b-32k
// Any OpenAI-compatible endpoint works (LLM_URL + LLM_MODEL + LLM_API_KEY),
// but do not point it at a cloud service with real customer data.

import type { BusinessConfig } from '../types.ts';
import { renderSystemPrompt, firstMessage } from '../prompt.ts';
import { openAiTools } from '../platforms/index.ts';
import type { ToolClient } from './client.ts';
import type { Brain, ToolObserver } from './rules-brain.ts';
import { toLocal, spokenDate } from '../time.ts';

export class LlmBrain implements Brain {
  cfg: BusinessConfig;
  client: ToolClient;
  observe: ToolObserver;
  url: string;
  model: string;
  apiKey?: string;
  messages: any[];

  constructor(cfg: BusinessConfig, client: ToolClient, now: () => Date, observe: ToolObserver = () => {}, opts: { url?: string; model?: string } = {}) {
    this.cfg = cfg;
    this.client = client;
    this.observe = observe;
    this.url = (opts.url ?? process.env.LLM_URL ?? `${process.env.OLLAMA_URL ?? 'http://localhost:11434'}/v1`).replace(/\/$/, '');
    this.model = opts.model ?? process.env.LLM_MODEL ?? process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:14b-32k';
    this.apiKey = process.env.LLM_API_KEY;
    const today = toLocal(now(), cfg.business.timezone).date;
    this.messages = [
      { role: 'system', content: `${renderSystemPrompt(cfg)}\n\n(Simulation note: today is ${spokenDate(today, 'en')} ${today}. The caller is typing instead of speaking.)` },
      { role: 'assistant', content: firstMessage(cfg) },
    ];
  }

  greet(): string {
    return this.messages[1].content;
  }

  async respond(text: string): Promise<{ say: string; end?: boolean }> {
    this.messages.push({ role: 'user', content: text });
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${this.url}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
        body: JSON.stringify({ model: this.model, messages: this.messages, tools: openAiTools(), temperature: 0.2 }),
      });
      if (!res.ok) throw new Error(`LLM error ${res.status}: ${await res.text()}`);
      const msg = (await res.json()).choices[0].message;
      // Some small local models write the tool call as plain JSON text instead
      // of a proper tool_call. Accept that too, so the simulation keeps going.
      if (!msg.tool_calls?.length && typeof msg.content === 'string') {
        const m = msg.content.match(/\{\s*"name"\s*:\s*"(\w+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*\})\s*\}/);
        if (m) {
          msg.tool_calls = [{ id: `text-${i}`, type: 'function', function: { name: m[1], arguments: m[2] } }];
          msg.content = '';
        }
      }
      this.messages.push(msg);
      if (!msg.tool_calls?.length) {
        const say = String(msg.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        return { say };
      }
      for (const tc of msg.tool_calls) {
        let args: any = {};
        try { args = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments) : tc.function.arguments; } catch { /* keep {} */ }
        const result = await this.client.callTool(tc.function.name, args);
        this.observe(tc.function.name, args, result);
        this.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) });
      }
    }
    return { say: '(the model kept calling tools; stopping this turn)' };
  }
}
