// Vapi: one "Server URL" receives every event for the assistant.
// Docs: https://docs.vapi.ai/tools/custom-tools , https://docs.vapi.ai/server-url/events
//
// Tool call (confirmed in docs):
//   { message: { type: "tool-calls", call: {...}, toolCallList: [ { id, type:"function", function: { name, arguments: {...} } } ] } }
// Reply (confirmed): { results: [ { toolCallId, result: "<string>" } ] }   (result must be a string)
// End of call (confirmed 2026-11-14): message.type "end-of-call-report", message.analysis.summary,
//   caller at message.call.customer.number (or message.customer.number), duration from
//   message.startedAt/endedAt (there is no durationSeconds field; we still read it if it ever appears).

import type { PlatformAdapter, NeutralTool, ToolCall } from './index.ts';
import { parseArgs } from './util.ts';
import { normalizePhone } from '../tools.ts';

export const vapi: PlatformAdapter = {
  name: 'vapi',

  parse(body) {
    const m = body?.message ?? {};
    const call = m.call ?? {};
    const caller = normalizePhone(call.customer?.number ?? m.customer?.number);  // confirmed path
    const callId = String(call.id ?? '');
    if (m.type === 'tool-calls') {
      const list: any[] = m.toolCallList ?? m.toolWithToolCallList?.map((x: any) => x.toolCall) ?? [];
      const calls: ToolCall[] = list.map((tc) => ({
        id: String(tc.id),
        name: tc.function?.name ?? tc.name,
        args: parseArgs(tc.function?.arguments ?? tc.arguments),
      }));
      return { kind: 'tools', ctx: { call_id: callId, caller_phone: caller, platform: 'vapi' }, calls };
    }
    if (m.type === 'end-of-call-report') {
      let duration = m.durationSeconds ?? call.durationSeconds;
      if (!duration && (m.startedAt ?? call.startedAt) && (m.endedAt ?? call.endedAt)) {
        duration = (Date.parse(m.endedAt ?? call.endedAt) - Date.parse(m.startedAt ?? call.startedAt)) / 1000;
      }
      return { kind: 'end', end: { call_id: callId, platform: 'vapi', caller_phone: caller, duration_seconds: duration, summary: m.analysis?.summary } };
    }
    return { kind: 'ignore' }; // status-update, transcript, etc.
  },

  reply(calls, results) {
    return { results: calls.map((c, i) => ({ toolCallId: c.id, result: JSON.stringify(results[i]) })) };
  },

  exportTools(tools: NeutralTool[], baseUrl, businessId) {
    return tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
      // Tool calls go to the tool's own server, so it needs the secret header too.
      server: { url: `${baseUrl}/b/${businessId}/vapi`, headers: { 'x-vapi-secret': '<WEBHOOK_SECRET>' } },
    }));
  },
};
