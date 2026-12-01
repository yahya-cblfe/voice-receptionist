// Sending WhatsApp / SMS. MOCK just records the message; Twilio sends it.
//
// WhatsApp rule to know: a business may only start a WhatsApp conversation
// with a pre-approved *template* (Meta "utility" category). Free text only works
// within 24 h after the other person last wrote to you. So in live mode create
// one approved template per message type in Twilio (Content Template Builder) and
// put their Content SIDs in .env:
//   TWILIO_WHATSAPP_CONTENT_SID    booking confirmation   vars: {{1}} name {{2}} services {{3}} date {{4}} time {{5}} price
//   TWILIO_WHATSAPP_CANCEL_SID     cancellation           same vars
//   TWILIO_WHATSAPP_REMINDER_SID   reminder day before    same vars
//   TWILIO_WHATSAPP_OWNER_SID      anything to the owner  vars: {{1}} the whole text on one line
// Without a template SID for a message type, the free text is sent (works only inside the 24 h window),
// so SMS is the safer channel until templates are approved.

import type { JsonStore, OutboxMessage } from './store.ts';
import { newId } from './store.ts';

export interface OutgoingMessage {
  to: string; // E.164
  channel: 'whatsapp' | 'sms' | 'email';
  text: string;
  kind: OutboxMessage['kind'];
  /** Values for a WhatsApp template, in order ({{1}}, {{2}}, ...). */
  templateVars?: string[];
}

export interface Messenger {
  name: string;
  send(msg: OutgoingMessage): Promise<{ ok: boolean; id?: string; error?: string }>;
}

export class MockMessenger implements Messenger {
  name = 'mock';
  store: JsonStore;
  quiet: boolean;
  constructor(store: JsonStore, quiet = process.env.MOCK_QUIET === '1') {
    this.store = store;
    this.quiet = quiet;
  }
  async send(msg: OutgoingMessage) {
    const entry: OutboxMessage = { id: newId('M'), at: new Date().toISOString(), channel: msg.channel, to: msg.to, text: msg.text, kind: msg.kind };
    this.store.data.outbox.push(entry);
    this.store.save();
    if (!this.quiet) console.log(`\n📤 [MOCK ${msg.channel.toUpperCase()} -> ${msg.to}] (${msg.kind})\n${msg.text}\n`);
    return { ok: true, id: entry.id };
  }
}

/** Twilio Programmable Messaging (SMS + WhatsApp). Not exercised in tests against the real API. */
export class TwilioMessenger implements Messenger {
  name = 'twilio';
  private sid: string;
  private token: string;
  private smsFrom: string;
  private waFrom?: string;
  private templates: Record<string, string | undefined>;
  private fetch: typeof fetch;

  constructor(env = process.env, f: typeof fetch = fetch) {
    const need = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_SMS_FROM'];
    const missing = need.filter((k) => !env[k]);
    if (missing.length) throw new Error(`TwilioMessenger needs ${missing.join(', ')} in .env`);
    this.sid = env.TWILIO_ACCOUNT_SID!;
    this.token = env.TWILIO_AUTH_TOKEN!;
    this.smsFrom = env.TWILIO_SMS_FROM!; // a number, or an alphanumeric sender ID where allowed
    this.waFrom = env.TWILIO_WHATSAPP_FROM; // e.g. +34...
    this.templates = {
      confirmation: env.TWILIO_WHATSAPP_CONTENT_SID,
      cancellation: env.TWILIO_WHATSAPP_CANCEL_SID,
      reminder: env.TWILIO_WHATSAPP_REMINDER_SID,
      owner_summary: env.TWILIO_WHATSAPP_OWNER_SID,
      owner_message: env.TWILIO_WHATSAPP_OWNER_SID,
    };
    this.fetch = f;
  }

  /** The approved WhatsApp template for this kind of message, if any. */
  templateFor(kind: OutgoingMessage['kind']): string | undefined {
    return this.templates[kind];
  }

  async send(msg: OutgoingMessage) {
    const form = new URLSearchParams();
    if (msg.channel === 'whatsapp') {
      if (!this.waFrom) return { ok: false, error: 'TWILIO_WHATSAPP_FROM not set' };
      form.set('From', `whatsapp:${this.waFrom}`);
      form.set('To', `whatsapp:${msg.to}`);
      const sid = this.templateFor(msg.kind);
      const owner = msg.kind === 'owner_summary' || msg.kind === 'owner_message';
      // Meta rejects template variables with new lines, tabs or more than 4 spaces in a row.
      const vars = owner ? [msg.text.replace(/\s*\n\s*/g, ' · ').replace(/\s{4,}/g, ' ')] : msg.templateVars;
      if (sid && vars) {
        form.set('ContentSid', sid);
        form.set('ContentVariables', JSON.stringify(Object.fromEntries(vars.map((v, i) => [String(i + 1), v.slice(0, 1000)]))));
      } else {
        form.set('Body', msg.text);
      }
    } else {
      form.set('From', this.smsFrom);
      form.set('To', msg.to);
      form.set('Body', msg.text);
    }
    const res = await this.fetch(`https://api.twilio.com/2010-04-01/Accounts/${this.sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${this.sid}:${this.token}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    return res.ok ? { ok: true, id: json.sid } : { ok: false, error: json.message ?? `HTTP ${res.status}` };
  }
}
