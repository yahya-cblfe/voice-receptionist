// Retell: each "custom function" POSTs to a URL; call events go to the agent webhook.
// Docs: https://docs.retellai.com/build/single-multi-prompt/custom-function
//
// Tool call (confirmed): POST { name, args: {...}, call: { call_id, ... } }   -> reply any JSON (2xx)
// Caller number at call.from_number (confirmed). Keep "Payload: args only" OFF, or call.* is missing.
// Webhook events (confirmed): { event: "call_ended" | "call_analyzed", call: { call_id, from_number,
//   duration_ms, call_analysis: { call_summary } } }. We send the owner summary on "call_analyzed"
//   (it includes Retell's own summary) and only record the duration on "call_ended".
// Security: tools carry our x-receptionist-secret header; the agent webhook uses ?key= in its URL
// (query strings are supported) and/or X-Retell-Signature, verified in server.ts when RETELL_API_KEY is set.

import type { PlatformAdapter, NeutralTool } from './index.ts';
import { parseArgs } from './util.ts';
import { normalizePhone } from '../tools.ts';

export const retell: PlatformAdapter = {
  name: 'retell',

  parse(body, subpath) {
    const call = body?.call ?? {};
    const caller = normalizePhone(call.from_number);
    const callId = String(call.call_id ?? '');
    if (subpath.startsWith('tool')) {
      // "Payload: args only" mode sends the args at the top level and the name in the URL: /retell/tool/<name>
      const name = body?.name ?? subpath.split('/')[1];
      const args = body?.args !== undefined ? parseArgs(body.args) : body;
      return { kind: 'tools', ctx: { call_id: callId, caller_phone: caller, platform: 'retell' }, calls: [{ id: callId, name, args }] };
    }
    if (subpath.startsWith('events')) {
      if (body?.event === 'call_analyzed') {
        return { kind: 'end', end: { call_id: callId, platform: 'retell', caller_phone: caller, duration_seconds: call.duration_ms ? call.duration_ms / 1000 : undefined, summary: call.call_analysis?.call_summary } };
      }
    }
    return { kind: 'ignore' };
  },

  reply(_calls, results) {
    return results[0];
  },

  exportTools(tools: NeutralTool[], baseUrl, businessId) {
    return tools.map((t) => ({
      type: 'custom',
      name: t.name,
      description: t.description,
      url: `${baseUrl}/b/${businessId}/retell/tool/${t.name}`,
      method: 'POST',
      parameters: t.parameters,
      headers: { 'x-receptionist-secret': '<WEBHOOK_SECRET>' },
      speak_during_execution: t.name === 'check_availability',
      timeout_ms: 10000,
    }));
  },
};
