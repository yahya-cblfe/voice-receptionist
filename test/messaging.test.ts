// Twilio messenger against a FAKE fetch: never calls Twilio.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TwilioMessenger } from '../src/messaging.ts';

const ENV = {
  TWILIO_ACCOUNT_SID: 'AC_test', TWILIO_AUTH_TOKEN: 'tok', TWILIO_SMS_FROM: 'MyBusiness', TWILIO_WHATSAPP_FROM: '+34900000000',
  TWILIO_WHATSAPP_CONTENT_SID: 'HX_confirm', TWILIO_WHATSAPP_REMINDER_SID: 'HX_remind', TWILIO_WHATSAPP_OWNER_SID: 'HX_owner',
} as any;

function fake() {
  const sent: URLSearchParams[] = [];
  const f = (async (_url: string, init: any) => {
    sent.push(new URLSearchParams(String(init.body)));
    return new Response(JSON.stringify({ sid: 'SM1' }), { status: 201 });
  }) as typeof fetch;
  return { f, sent };
}

test('missing Twilio settings fail clearly', () => {
  assert.throws(() => new TwilioMessenger({} as any), /TWILIO_ACCOUNT_SID/);
});

test('each WhatsApp message type uses its own approved template', async () => {
  const { f, sent } = fake();
  const m = new TwilioMessenger(ENV, f);
  const vars = ['Jordi', 'Corte', 'martes, 17 de noviembre', '17:00', '15 €'];
  await m.send({ to: '+34611223344', channel: 'whatsapp', text: 'x', kind: 'confirmation', templateVars: vars });
  await m.send({ to: '+34611223344', channel: 'whatsapp', text: 'x', kind: 'reminder', templateVars: vars });
  await m.send({ to: '+34611223344', channel: 'whatsapp', text: 'x', kind: 'cancellation', templateVars: vars });
  assert.equal(sent[0].get('ContentSid'), 'HX_confirm');
  assert.equal(JSON.parse(sent[0].get('ContentVariables')!)['1'], 'Jordi');
  assert.equal(sent[1].get('ContentSid'), 'HX_remind');
  assert.equal(sent[2].get('ContentSid'), null); // no cancellation template configured -> free text
  assert.equal(sent[2].get('Body'), 'x');
  assert.equal(sent[0].get('To'), 'whatsapp:+34611223344');
});

test('owner summaries go out as one template variable without new lines', async () => {
  const { f, sent } = fake();
  await new TwilioMessenger(ENV, f).send({ to: '+34611223344', channel: 'whatsapp', text: '📞 Llamada\nDe: +34611\n✅ Cita reservada', kind: 'owner_summary' });
  assert.equal(sent[0].get('ContentSid'), 'HX_owner');
  const v = JSON.parse(sent[0].get('ContentVariables')!)['1'];
  assert.equal(v, '📞 Llamada · De: +34611 · ✅ Cita reservada');
});

test('SMS sends plain text from the sender ID', async () => {
  const { f, sent } = fake();
  const r = await new TwilioMessenger(ENV, f).send({ to: '+34611223344', channel: 'sms', text: 'Hola', kind: 'confirmation' });
  assert.equal(r.ok, true);
  assert.equal(sent[0].get('From'), 'MyBusiness');
  assert.equal(sent[0].get('Body'), 'Hola');
});
