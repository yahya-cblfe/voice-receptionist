// ElevenLabs Agents: each "webhook" (server) tool calls its own URL with the
// parameters the LLM filled in as the JSON body.
// Docs: https://elevenlabs.io/docs/eleven-agents/customization/tools/server-tools
//
// Tool call: POST /b/<id>/elevenlabs/tool/<name>  body = { ...LLM params, caller_phone, call_id }
//   We add two extra body params filled from system dynamic variables system__caller_id
//   (null on browser test calls) and system__conversation_id (confirmed in the dynamic-variables docs).
// Reply: any JSON.
// Post-call webhook (confirmed): { type: "post_call_transcription", data: { conversation_id,
//   metadata: { call_duration_secs, phone_call: { external_number } }, analysis: { transcript_summary } } }
//   Auth: our x-receptionist-secret header (set via API on the workspace webhook) or the ElevenLabs-Signature HMAC.

import type { PlatformAdapter, NeutralTool } from './index.ts';
import { normalizePhone } from '../tools.ts';

export const elevenlabs: PlatformAdapter = {
  name: 'elevenlabs',

  parse(body, subpath) {
    if (subpath.startsWith('tool/')) {
      const name = subpath.split('/')[1];
      const { caller_phone, call_id, ...args } = body ?? {};
      return {
        kind: 'tools',
        ctx: { call_id: String(call_id ?? ''), caller_phone: normalizePhone(caller_phone), platform: 'elevenlabs' },
        calls: [{ id: String(call_id || name), name, args }],
      };
    }
    if (subpath.startsWith('post-call') && body?.type === 'post_call_transcription') {
      const d = body.data ?? {};
      return {
        kind: 'end',
        end: {
          call_id: String(d.conversation_id ?? ''),
          platform: 'elevenlabs',
          caller_phone: normalizePhone(d.metadata?.phone_call?.external_number),
          duration_seconds: d.metadata?.call_duration_secs,
          summary: d.analysis?.transcript_summary,
        },
      };
    }
    return { kind: 'ignore' };
  },

  reply(_calls, results) {
    return results[0];
  },

  exportTools(tools: NeutralTool[], baseUrl, businessId) {
    return tools.map((t) => ({
      type: 'webhook',
      name: t.name,
      description: t.description,
      api_schema: {
        url: `${baseUrl}/b/${businessId}/elevenlabs/tool/${t.name}`,
        method: 'POST',
        request_headers: { 'x-receptionist-secret': '<WEBHOOK_SECRET>' },
        request_body_schema: {
          type: 'object',
          properties: {
            ...t.parameters.properties,
            // Filled by ElevenLabs, not the LLM. A dynamic_variable property must not have a description.
            caller_phone: { type: 'string', dynamic_variable: 'system__caller_id' },
            call_id: { type: 'string', dynamic_variable: 'system__conversation_id' },
          },
          required: t.parameters.required ?? [],
        },
      },
    }));
  },
};
