import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool, normalizePhone } from '../src/tools.ts';
import { finishCall } from '../src/calls.ts';
import { checkBudget } from '../src/guard.ts';
import { CALLER, HIDDEN, demoConfig, makeDeps } from './helpers.ts';

test('phone numbers are normalised to E.164', () => {
  assert.equal(normalizePhone('611 22 33 44'), '+34611223344');
  assert.equal(normalizePhone('0034 611-223-344'), '+34611223344');
  assert.equal(normalizePhone('+33 6 12 34 56 78'), '+33612345678');
  assert.equal(normalizePhone('anonymous'), undefined);
  assert.equal(normalizePhone(''), undefined);
});

test('check -> book -> confirm: booking stored, WhatsApp sent to the caller', async () => {
  const deps = makeDeps();
  const avail = await runTool('check_availability', { services: ['corte y barba'], date: 'el martes', preferred_time: '17:00' }, CALLER, deps);
  assert.equal(avail.ok, true);
  assert.equal(avail.price, '22 €');
  const slot = (avail.slots as any[]).find((s) => s.time === '17:00');
  assert.equal(slot.start, '2026-11-17T17:00');

  const booked = await runTool('book_appointment', { services: avail.services, start: slot.start, customer_name: 'Jordi' }, CALLER, deps);
  assert.equal(booked.ok, true);
  assert.equal(deps.store.data.bookings.length, 1);
  assert.equal(deps.store.data.bookings[0].customer_phone, '+34611223344');
  assert.equal(deps.store.data.bookings[0].price, 22);

  const conf = await runTool('send_confirmation', { booking_id: booked.booking_id }, CALLER, deps);
  assert.equal(conf.ok, true);
  const msg = deps.store.data.outbox.at(-1)!;
  assert.equal(msg.to, '+34611223344');
  assert.equal(msg.channel, 'whatsapp');
  assert.match(msg.text, /Jordi.*17:00.*22 €/);
});

test('cannot double-book when every stylist is taken; alternatives are offered', async () => {
  const deps = makeDeps();
  const start = '2026-11-17T17:00';
  for (const name of ['A', 'B']) {
    const r = await runTool('book_appointment', { services: ['corte'], start, customer_name: name, customer_phone: `+3460000010${name === 'A' ? 1 : 2}` }, CALLER, deps);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const third = await runTool('book_appointment', { services: ['corte'], start, customer_name: 'C', customer_phone: '+34600000103' }, CALLER, deps);
  assert.equal(third.ok, false);
  assert.equal(third.error, 'slot_not_available');
  assert.ok((third.alternatives as any[]).length > 0);
});

test('closed day: tool says so and offers the next open day', async () => {
  const deps = makeDeps();
  const r = await runTool('check_availability', { services: ['corte'], date: 'el lunes' }, CALLER, deps);
  assert.equal(r.requested_date_status, 'closed');
  assert.equal((r.slots as any[])[0].start.slice(0, 10), '2026-11-17');
});

test('add-on only and unknown services are refused with a hint', async () => {
  const deps = makeDeps();
  assert.equal((await runTool('check_availability', { services: ['diseño'] }, CALLER, deps)).error, 'addon_only');
  const unknown = await runTool('check_availability', { services: ['manicura'] }, CALLER, deps);
  assert.equal(unknown.error, 'unknown_service');
  assert.ok(Array.isArray(unknown.available_services));
});

test('name is required; hidden caller can book but confirmation asks for a number', async () => {
  const deps = makeDeps();
  const noName = await runTool('book_appointment', { services: ['corte'], start: '2026-11-17T12:00' }, HIDDEN, deps);
  assert.equal(noName.error, 'missing_name');
  const b = await runTool('book_appointment', { services: ['corte'], start: '2026-11-17T12:00', customer_name: 'Ana' }, HIDDEN, deps);
  assert.equal(b.ok, true);
  assert.equal(b.has_phone_for_confirmation, false);
  const c = await runTool('send_confirmation', { booking_id: b.booking_id }, HIDDEN, deps);
  assert.equal(c.error, 'need_phone_number');
  const c2 = await runTool('send_confirmation', { booking_id: b.booking_id, phone: '622 33 44 55' }, HIDDEN, deps);
  assert.equal(c2.ok, true);
  assert.equal(deps.store.data.outbox.at(-1)!.to, '+34622334455');
});

test('cancel and move find the booking from the caller number', async () => {
  const deps = makeDeps();
  const b = await runTool('book_appointment', { services: ['corte'], start: '2026-11-18T11:00', customer_name: 'Marc' }, CALLER, deps);
  const moved = await runTool('cancel_or_move_appointment', { action: 'move', new_start: '2026-11-18T11:15' }, CALLER, deps);
  assert.equal(moved.ok, true, JSON.stringify(moved)); // overlaps its own old slot: allowed
  assert.equal(moved.time, '11:15');
  const cancelled = await runTool('cancel_or_move_appointment', { action: 'cancel' }, CALLER, deps);
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.booking_id, b.booking_id);
  assert.equal(deps.store.data.bookings[0].status, 'cancelled');
  const again = await runTool('cancel_or_move_appointment', { action: 'cancel' }, CALLER, deps);
  assert.equal(again.error, 'not_found');
  const hidden = await runTool('cancel_or_move_appointment', { action: 'cancel' }, HIDDEN, deps);
  assert.equal(hidden.error, 'need_identification');
});

test('several bookings: tool asks which one', async () => {
  const deps = makeDeps();
  await runTool('book_appointment', { services: ['corte'], start: '2026-11-18T11:00', customer_name: 'Marc' }, CALLER, deps);
  await runTool('book_appointment', { services: ['barba'], start: '2026-11-19T11:00', customer_name: 'Marc' }, CALLER, deps);
  const r = await runTool('cancel_or_move_appointment', { action: 'cancel' }, CALLER, deps);
  assert.equal(r.error, 'multiple_bookings');
  assert.equal((r.bookings as any[]).length, 2);
  const third = await runTool('book_appointment', { services: ['corte'], start: '2026-11-20T11:00', customer_name: 'Marc' }, CALLER, deps);
  assert.equal(third.error, 'too_many_bookings'); // max 2 per phone
});

test('late cancellation is flagged for the owner', async () => {
  const deps = makeDeps(undefined, new Date('2026-11-17T09:00:00Z')); // Tue 10:00 local
  await runTool('book_appointment', { services: ['corte'], start: '2026-11-17T11:00', customer_name: 'Late' }, CALLER, deps);
  const r = await runTool('cancel_or_move_appointment', { action: 'cancel' }, CALLER, deps);
  assert.equal(r.late_notice, true);
});

test('take_message notifies the owner immediately', async () => {
  const deps = makeDeps();
  const r = await runTool('take_message', { caller_name: 'Proveedor', message: 'Llamar por el pedido de cera' }, CALLER, deps);
  assert.equal(r.ok, true);
  const msg = deps.store.data.outbox.at(-1)!;
  assert.equal(msg.to, deps.cfg.owner.notify_to);
  assert.match(msg.text, /cera/);
});

test('forwarded call showing the shop/owner number is treated as hidden', async () => {
  const deps = makeDeps();
  const owner = { call_id: 'fwd', caller_phone: deps.cfg.owner.notify_to, platform: 'test' };
  const b = await runTool('book_appointment', { services: ['corte'], start: '2026-11-17T12:00', customer_name: 'Ana' }, owner, deps);
  assert.equal(b.ok, true);
  assert.equal(b.has_phone_for_confirmation, false);
  assert.equal(deps.store.data.bookings[0].customer_phone, undefined);
  assert.equal((await runTool('send_confirmation', { booking_id: b.booking_id }, owner, deps)).error, 'need_phone_number');
});

test('hidden caller: take_message asks for a callback number before notifying the owner (one message only)', async () => {
  const deps = makeDeps();
  const first = await runTool('take_message', { message: 'Llamadme por una boda' }, HIDDEN, deps);
  assert.equal(first.error, 'need_callback_number');
  assert.equal(deps.store.data.outbox.length, 0);
  const second = await runTool('take_message', { message: 'Llamadme por una boda', callback_number: '622 33 44 55' }, HIDDEN, deps);
  assert.equal(second.ok, true);
  assert.equal(deps.store.data.outbox.length, 1);
  assert.match(deps.store.data.outbox[0].text, /\+34622334455/);
  const declined = await runTool('take_message', { message: 'Sin número', callback_number: 'none' }, HIDDEN, deps);
  assert.equal(declined.ok, true);
});

test('transfer_to_human: transfers in opening hours, falls back to a message otherwise', async () => {
  const open = await runTool('transfer_to_human', { reason: 'queja' }, CALLER, makeDeps(undefined, new Date('2026-11-17T10:00:00Z')));
  assert.equal(open.transfer, true);
  const closed = await runTool('transfer_to_human', { reason: 'queja' }, CALLER, makeDeps(undefined, new Date('2026-11-16T10:00:00Z'))); // Monday
  assert.equal(closed.transfer, false);
  const off = await runTool('transfer_to_human', { reason: 'x' }, CALLER, makeDeps(demoConfig((c) => { c.human_handoff.mode = 'message_only'; })));
  assert.equal(off.transfer, false);
  assert.equal(off.fallback, 'take_message');
});

test('abuse limits: blocklist, tool calls per call, calls per caller per day', async () => {
  const blocked = makeDeps(demoConfig((c) => { c.limits = { blocklist: ['+34611223344'] }; }));
  assert.equal((await runTool('check_availability', { services: ['corte'] }, CALLER, blocked)).error, 'blocked');

  const deps = makeDeps(demoConfig((c) => { c.limits = { max_tool_calls_per_call: 3, max_calls_per_caller_per_day: 2 }; }));
  for (let i = 0; i < 3; i++) assert.equal((await runTool('check_availability', { services: ['corte'] }, CALLER, deps)).ok, true);
  assert.equal((await runTool('check_availability', { services: ['corte'] }, CALLER, deps)).error, 'limit_reached');

  await runTool('check_availability', { services: ['corte'] }, { ...CALLER, call_id: 'second' }, deps);
  const third = await runTool('check_availability', { services: ['corte'] }, { ...CALLER, call_id: 'third' }, deps);
  assert.equal(third.error, 'limit_reached');
});

test('end of call: owner summary lists what happened; budget alert fires once at 80 %', async () => {
  const deps = makeDeps(demoConfig((c) => { c.limits = { monthly_minutes_budget: 10 }; }));
  await runTool('book_appointment', { services: ['corte'], start: '2026-11-18T11:00', customer_name: 'Marc' }, CALLER, deps);
  const out = await finishCall({ call_id: CALLER.call_id, platform: 'test', caller_phone: CALLER.caller_phone, duration_seconds: 480 }, deps);
  assert.match(out.summary, /Cita reservada: Marc/);
  assert.equal(out.sent, true);
  const alerts = deps.store.data.outbox.filter((m) => m.text.includes('minutos usados'));
  assert.equal(alerts.length, 1);
  await checkBudget(deps.cfg, deps.store, deps.messenger, deps.now());
  assert.equal(deps.store.data.outbox.filter((m) => m.text.includes('minutos usados')).length, 1);
  // A second end event for the same call does not send a second summary.
  const again = await finishCall({ call_id: CALLER.call_id, platform: 'test' }, deps);
  assert.equal(again.sent, false);
});
