// Our own simple format, for tests, the simulator, n8n/Make, or any other platform.
//   POST /b/<id>/generic/tool/<name>  { call_id, caller_phone, args: {...} }  -> result JSON
//   POST /b/<id>/generic/end          { call_id, caller_phone, duration_seconds, summary }

import type { PlatformAdapter, NeutralTool } from './index.ts';
import { parseArgs } from './util.ts';
import { normalizePhone } from '../tools.ts';

export const generic: PlatformAdapter = {
  name: 'generic',

  parse(body, subpath) {
    const callId = String(body?.call_id ?? '');
    const caller = normalizePhone(body?.caller_phone);
    if (subpath.startsWith('tool/')) {
      const name = subpath.split('/')[1];
      return { kind: 'tools', ctx: { call_id: callId, caller_phone: caller, platform: 'generic' }, calls: [{ id: callId, name, args: parseArgs(body?.args) }] };
    }
    if (subpath === 'end') {
      return { kind: 'end', end: { call_id: callId, platform: 'generic', caller_phone: caller, duration_seconds: body?.duration_seconds, summary: body?.summary } };
    }
    return { kind: 'ignore' };
  },

  reply(_calls, results) {
    return results[0];
  },

  exportTools(tools: NeutralTool[], baseUrl, businessId) {
    return tools.map((t) => ({ ...t, url: `${baseUrl}/b/${businessId}/generic/tool/${t.name}` }));
  },
};
