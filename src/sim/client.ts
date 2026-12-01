// Talks to the webhook server exactly like a voice platform would, so the
// simulator and the tests exercise the same HTTP path as a real call.

export interface ToolClientOptions {
  baseUrl: string; // e.g. http://localhost:8787
  businessId: string;
  platform: 'vapi' | 'retell' | 'elevenlabs' | 'generic';
  callId: string;
  callerPhone?: string; // undefined = hidden caller ID
  secret?: string;
}

export class ToolClient {
  o: ToolClientOptions;
  private n = 0;
  constructor(o: ToolClientOptions) {
    this.o = o;
  }

  private async post(path: string, body: unknown): Promise<any> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.o.secret) headers['x-receptionist-secret'] = this.o.secret;
    const res = await fetch(`${this.o.baseUrl}/b/${this.o.businessId}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(`${path} -> HTTP ${res.status} ${JSON.stringify(json)}`);
    return json;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    const { platform, callId, callerPhone } = this.o;
    switch (platform) {
      case 'vapi': {
        const id = `tc-${++this.n}`;
        const r = await this.post('vapi', {
          message: { type: 'tool-calls', call: { id: callId, customer: { number: callerPhone } }, toolCallList: [{ id, type: 'function', function: { name, arguments: args } }] },
        });
        const hit = r.results.find((x: any) => x.toolCallId === id);
        return JSON.parse(hit.result);
      }
      case 'retell':
        return this.post(`retell/tool/${name}`, { name, args, call: { call_id: callId, from_number: callerPhone } });
      case 'elevenlabs':
        return this.post(`elevenlabs/tool/${name}`, { ...args, caller_phone: callerPhone ?? '', call_id: callId });
      default:
        return this.post(`generic/tool/${name}`, { call_id: callId, caller_phone: callerPhone, args });
    }
  }

  async endCall(durationSeconds: number, summary?: string): Promise<any> {
    const { platform, callId, callerPhone } = this.o;
    switch (platform) {
      case 'vapi':
        return this.post('vapi', { message: { type: 'end-of-call-report', endedReason: 'customer-ended-call', durationSeconds, call: { id: callId, customer: { number: callerPhone } }, analysis: { summary } } });
      case 'retell':
        return this.post('retell/events', { event: 'call_analyzed', call: { call_id: callId, from_number: callerPhone, duration_ms: durationSeconds * 1000, call_analysis: { call_summary: summary } } });
      case 'elevenlabs':
        return this.post('elevenlabs/post-call', { type: 'post_call_transcription', data: { conversation_id: callId, metadata: { call_duration_secs: durationSeconds, phone_call: { external_number: callerPhone } }, analysis: { transcript_summary: summary } } });
      default:
        return this.post('generic/end', { call_id: callId, caller_phone: callerPhone, duration_seconds: durationSeconds, summary });
    }
  }
}
