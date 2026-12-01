import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../src/tools.ts';
import { buildDailyDigest, sendReminders } from '../src/digest.ts';
import type { Deps } from '../src/tools.ts';
import { makeDeps, demoConfig, at, CALLER, HIDDEN } from './helpers.ts';

// Mon 2026-11-16 18:00 (demo shop is closed on Mondays, but bookings can be made for later days).
const MONDAY_EVENING = at('2026-11-16 18:00');

async function book(deps: Deps, args: Record<string, unknown>, ctx = CALLER) {
  const r = await runTool('book_appointment', { services: ['corte'], customer_name: 'Jordi', ...args }, ctx, deps);
  assert.equal(r.ok, true, `setup booking failed: ${JSON.stringify(r)}`);
  return r.booking_id as string;
}

const reminders = (deps: Deps) => deps.store.data.outbox.filter((m) => m.kind === 'reminder');

test('digest lists today\'s bookings and counts yesterday\'s messages', async () => {
  const deps = makeDeps(demoConfig(), MONDAY_EVENING);
  await book(deps, { start: '2026-11-17T11:00', customer_name: 'Jordi', services: ['corte-barba'] });
  await book(deps, { start: '2026-11-17T17:30', customer_name: 'Marta', customer_phone: '+34622000001' });
  await book(deps, { start: '2026-11-18T10:00', customer_name: 'Pau', customer_phone: '+34622000002' }); // not today
  const msg = await runTool('take_message', { message: 'Llamadme para el viernes', caller_name: 'Laia' }, CALLER, deps);
  assert.equal(msg.ok, true);
  // Older and newer messages must not be counted as "yesterday".
  deps.store.data.messages.push({ id: 'R-OLD1', at: at('2026-11-15 12:00').toISOString(), message: 'old', urgent: false });
  deps.store.data.messages.push({ id: 'R-NEW1', at: at('2026-11-17 07:30').toISOString(), message: 'today', urgent: false });

  const text = await buildDailyDigest(deps, at('2026-11-17 08:00'));
  const lines = text.split('\n');
  assert.match(lines[0], /^☀️ Buenos días, Alex\. Hoy martes, 17 de noviembre: 2 citas$/);
  assert.match(text, /11:00 · Jordi · Corte \+ Barba · (Alex|Sam)/);
  assert.match(text, /17:30 · Marta · Corte · (Alex|Sam)/);
  assert.ok(!text.includes('Pau'));
  assert.ok(!text.includes('cerrado'));
  assert.equal(lines.at(-1), 'Recados pendientes de ayer: 1');
  assert.ok(lines.indexOf(lines.find((l) => l.includes('11:00'))!) < lines.indexOf(lines.find((l) => l.includes('17:30'))!));
});

test('digest says when the shop is closed today, in English for an English-speaking owner', async () => {
  const es = await buildDailyDigest(makeDeps(), at('2026-12-25 08:00'));
  assert.match(es, /0 citas/);
  assert.match(es, /🔒 Hoy está cerrado \(Navidad\)\./);
  const en = await buildDailyDigest(makeDeps(demoConfig((c) => { c.owner.language = 'en'; })), at('2026-11-16 08:00'));
  assert.match(en, /^☀️ Good morning, Alex\. Today Monday 16 November: 0 appointments/);
  assert.match(en, /Closed today\./);
  assert.match(en, /Messages from yesterday: 0/);
});

test('reminders: French booking tomorrow gets one French reminder across two runs; hidden and later bookings are skipped', async () => {
  const deps = makeDeps(demoConfig(), MONDAY_EVENING);
  const fr = await book(deps, { start: '2026-11-17T11:00', customer_name: 'Julien', language: 'fr' });
  const hidden = await book(deps, { start: '2026-11-17T12:00', customer_name: 'Anon' }, HIDDEN);
  const later = await book(deps, { start: '2026-11-18T11:00', customer_name: 'Pau', customer_phone: '+34622000002' });
  assert.equal((await deps.calendar.get(hidden))?.customer_phone, undefined);

  const first = await sendReminders(deps, MONDAY_EVENING);
  assert.equal(first.sent, 1);
  assert.equal(first.skipped, 1); // the hidden-number booking
  assert.ok(first.notes.some((n) => n.startsWith(hidden)));
  const sent = reminders(deps);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, CALLER.caller_phone);
  assert.equal(sent[0].channel, 'whatsapp');
  assert.match(sent[0].text, /^Bonjour Julien, nous vous rappelons votre rendez-vous de demain chez Salón Demo : Coupe, le mardi 17 novembre à 11:00\./);
  assert.ok(sent[0].text.includes(fr));
  assert.ok(Object.keys(deps.store.data.reminders ?? {}).some((k) => k.startsWith(`${fr}@`)));

  const second = await sendReminders(deps, at('2026-11-16 18:30'));
  assert.equal(second.sent, 0);
  assert.equal(reminders(deps).length, 1, 'running twice must send once');
  assert.ok(!reminders(deps).some((m) => m.text.includes(later)), 'the day after tomorrow is not reminded yet');

  // The next evening, the Wednesday booking is "tomorrow" and gets its (Spanish) reminder.
  const next = await sendReminders(deps, at('2026-11-17 18:00'));
  assert.equal(next.sent, 1);
  assert.match(reminders(deps)[1].text, /^Hola Pau, te recordamos tu cita de mañana/);
});

test('reminders: nothing is sent when send_reminders is off, the text is missing or the channel is none', async () => {
  for (const patch of [
    (c: any) => { c.booking_rules.send_reminders = false; },
    (c: any) => { delete c.booking_rules.send_reminders; },
    (c: any) => { delete c.scripts.reminder_message; },
    (c: any) => { c.telephony.confirmation_channel = 'none'; },
  ]) {
    const deps = makeDeps(demoConfig(patch), MONDAY_EVENING);
    await book(deps, { start: '2026-11-17T11:00' });
    const r = await sendReminders(deps, MONDAY_EVENING);
    assert.equal(r.sent, 0);
    assert.equal(r.notes.length, 1);
    assert.equal(reminders(deps).length, 0);
    assert.equal(deps.store.data.reminders, undefined);
  }
});

test('reminders: a booking moved to another day after its reminder gets a new one', async () => {
  const deps = makeDeps(demoConfig(), MONDAY_EVENING);
  const id = await book(deps, { start: '2026-11-17T11:00', customer_name: 'Julien', language: 'fr' });
  assert.equal((await sendReminders(deps, MONDAY_EVENING)).sent, 1);
  // Tuesday morning the customer moves it to Thursday.
  const b = (await deps.calendar.get(id))!;
  await deps.calendar.move(id, '2026-11-19T10:00:00.000Z', '2026-11-19T10:30:00.000Z', b.staff_id);
  assert.equal((await sendReminders(deps, at('2026-11-18 18:00'))).sent, 1);
  assert.equal(reminders(deps).length, 2);
});
