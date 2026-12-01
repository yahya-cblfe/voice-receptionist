// Regression tests for the issues found in the 2026-11-14 code review.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { JsonStore, newId } from '../src/store.ts';
import { runTool, normalizePhone, subtractInterval } from '../src/tools.ts';
import { parseDate } from '../src/time.ts';
import { adminAllowed, renderAdmin } from '../src/admin.ts';
import { createReceptionistServer, clientIp } from '../src/server.ts';
import type { CalendarAdapter } from '../src/calendar/types.ts';
import { CALLER, HIDDEN, demoConfig, makeDeps, tempDir } from './helpers.ts';

test('#1 the server picks up changes another process (cron) wrote, instead of overwriting them', () => {
  const dir = tempDir();
  const server = new JsonStore('x', dir);
  server.data.messages.push({ id: 'R-1', at: new Date().toISOString(), message: 'old', urgent: false });
  server.save();
  const cron = new JsonStore('x', dir);
  cron.data.messages = []; // e.g. purge
  cron.save();
  assert.equal(server.data.messages.length, 0, 'server sees the purge');
  server.data.outbox.push({ id: 'M-1', at: new Date().toISOString(), channel: 'sms', to: '+34600000000', text: 't', kind: 'confirmation' });
  server.save();
  assert.equal(new JsonStore('x', dir).data.messages.length, 0, 'purged data is not written back');
});

function slowCalendar(inner: CalendarAdapter): CalendarAdapter {
  const wait = () => new Promise((r) => setTimeout(r, 15));
  return {
    ...inner,
    name: inner.name,
    busy: async (...a) => { await wait(); return inner.busy(...a); },
    create: async (b) => { await wait(); return inner.create(b); },
    get: (id) => inner.get(id),
    list: (f, t) => inner.list(f, t),
    findByPhone: (p, f) => inner.findByPhone(p, f),
    cancel: (id) => inner.cancel(id),
    move: (...a) => inner.move(...a),
  };
}

test('#2 two simultaneous calls cannot book the same slot (one stylist)', async () => {
  const deps = makeDeps(demoConfig((c) => { c.staff = [c.staff[0]]; }));
  deps.calendar = slowCalendar(deps.calendar);
  const args = (n: string) => ({ services: ['corte'], start: '2026-11-18T11:00', customer_name: n });
  const [a, b] = await Promise.all([
    runTool('book_appointment', args('A'), { ...CALLER, call_id: 'p1' }, deps),
    runTool('book_appointment', args('B'), { call_id: 'p2', caller_phone: '+34622000001', platform: 'test' }, deps),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal(deps.store.data.bookings.length, 1);
});

test('#4 booking ids are long and never reused', async () => {
  assert.match(newId('B'), /^B-[A-Z2-9]{6}$/);
  const deps = makeDeps();
  const taken = new Set<string>();
  const inner = deps.calendar;
  let asked = 0;
  // Pretend the first two ids we try already exist.
  deps.calendar = { ...inner, name: inner.name, busy: inner.busy.bind(inner), create: inner.create.bind(inner), list: inner.list.bind(inner), findByPhone: inner.findByPhone.bind(inner), cancel: inner.cancel.bind(inner), move: inner.move.bind(inner),
    get: async (id: string) => { if (asked++ < 2) { taken.add(id); return { id } as any; } return inner.get(id); } };
  const r = await runTool('book_appointment', { services: ['corte'], start: '2026-11-18T11:00', customer_name: 'Ana' }, CALLER, deps);
  assert.equal(r.ok, true);
  assert.ok(!taken.has(r.booking_id as string));
});

test('#5 the admin page is not a way around DASHBOARD_SECRET', () => {
  assert.equal(adminAllowed(null, { secret: '', mock: true, dashboardSecret: 'set' }), false);
  const html = renderAdmin([{ id: 'demo-salon', deps: makeDeps() }], new Date(), { includeKeys: false });
  assert.doesNotMatch(html, /\?key=/);
});

test('#6 cancellation notice still goes out when the calendar deletes the event (Google)', async () => {
  const deps = makeDeps();
  const b = await runTool('book_appointment', { services: ['corte'], start: '2026-11-18T11:00', customer_name: 'Ana' }, CALLER, deps);
  const inner = deps.calendar;
  // Behave like Google: once cancelled, get() finds nothing.
  deps.calendar = { ...inner, name: 'google-like', busy: inner.busy.bind(inner), create: inner.create.bind(inner), list: inner.list.bind(inner), findByPhone: inner.findByPhone.bind(inner), move: inner.move.bind(inner),
    cancel: inner.cancel.bind(inner), get: async (id: string) => { const x = await inner.get(id); return x?.status === 'cancelled' ? undefined : x; } };
  await runTool('cancel_or_move_appointment', { action: 'cancel' }, CALLER, deps);
  const r = await runTool('send_confirmation', { booking_id: b.booking_id }, CALLER, deps);
  assert.equal(r.ok, true);
  assert.equal(deps.store.data.outbox.at(-1)!.kind, 'cancellation');
});

test('#7 the daily per-number call limit holds for every tool call, not only the first', async () => {
  const deps = makeDeps(demoConfig((c) => { c.limits = { max_calls_per_caller_per_day: 2 }; }));
  for (const id of ['d1', 'd2']) await runTool('check_availability', { services: ['corte'] }, { ...CALLER, call_id: id }, deps);
  const third = { ...CALLER, call_id: 'd3' };
  assert.equal((await runTool('check_availability', { services: ['corte'] }, third, deps)).error, 'limit_reached');
  assert.equal((await runTool('book_appointment', { services: ['corte'], start: '2026-11-18T11:00', customer_name: 'X' }, third, deps)).error, 'limit_reached');
});

test('#8 hidden callers are capped per call; confirmations only to allowed countries and own bookings', async () => {
  const deps = makeDeps(demoConfig((c) => { c.limits = { max_bookings_per_call: 2 }; }));
  const starts = ['2026-11-18T11:00', '2026-11-18T12:00', '2026-11-18T13:00'];
  const results = [];
  for (const start of starts) results.push(await runTool('book_appointment', { services: ['corte'], start, customer_name: 'H' }, HIDDEN, deps));
  assert.deepEqual(results.map((r) => r.ok), [true, true, false]);
  assert.equal((await runTool('send_confirmation', { booking_id: results[0].booking_id, phone: '+881234567890' }, HIDDEN, deps)).error, 'invalid_phone');
  assert.equal((await runTool('book_appointment', { services: ['corte'], start: '2026-11-19T11:00', customer_name: 'Y', customer_phone: '+881234567890' }, CALLER, deps)).error, 'invalid_phone');
  // Another caller cannot trigger messages about (or read) this booking.
  const stranger = { call_id: 'stranger', caller_phone: '+34699999999', platform: 'test' };
  assert.equal((await runTool('send_confirmation', { booking_id: results[0].booking_id }, stranger, deps)).error, 'not_found');
  // At most max_messages_per_call confirmations per call (default 3).
  for (let i = 0; i < 3; i++) assert.equal((await runTool('send_confirmation', { booking_id: results[0].booking_id, phone: '622000000' }, HIDDEN, deps)).ok, true);
  assert.equal((await runTool('send_confirmation', { booking_id: results[0].booking_id, phone: '622000000' }, HIDDEN, deps)).error, 'limit_reached');
});

test('#10 "34611223344" does not get the country code twice', () => {
  assert.equal(normalizePhone('34611223344'), '+34611223344');
  assert.equal(normalizePhone('34 611 22 33 44'), '+34611223344');
  assert.equal(normalizePhone('611223344'), '+34611223344');
});

test('#11 impossible or year-crossing dates', () => {
  assert.equal(parseDate('el 5', '2026-12-20'), '2027-01-05');
  assert.equal(parseDate('el 31', '2026-11-14'), null); // there is no 31 November
  assert.equal(parseDate('31 de noviembre', '2026-11-14'), null);
  assert.equal(parseDate('el 30', '2026-11-14'), '2026-11-30');
});

test('#13 tool calls without a call id never share a log', async () => {
  const deps = makeDeps();
  const server = createReceptionistServer({ depsFor: () => deps });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (let i = 0; i < 2; i++) {
    await fetch(`${base}/b/demo-salon/retell/tool/check_availability`, { method: 'POST', body: JSON.stringify({ services: ['corte'] }) });
  }
  const ids = Object.keys(deps.store.data.calls);
  assert.equal(ids.length, 2);
  assert.ok(ids.every((id) => id.startsWith('retell-nocallid-')));
  assert.ok((deps.store.data.errors ?? []).some((e) => e.message.includes('without a call id')));
});

test('#9 behind the proxy the real client IP is used, and junk from one IP does not block others', async () => {
  const req = (remote: string, xff?: string) => ({ socket: { remoteAddress: remote }, headers: xff ? { 'x-forwarded-for': xff } : {} }) as any;
  assert.equal(clientIp(req('127.0.0.1', '1.2.3.4, 5.6.7.8')), '5.6.7.8');
  assert.equal(clientIp(req('9.9.9.9', '1.2.3.4')), '9.9.9.9'); // not from the proxy: header ignored
  const server = createReceptionistServer({ secret: 'test-secret-0123456789abcdef', depsFor: () => makeDeps(), failuresPerMinute: 5 });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (ip: string, secret?: string) => fetch(`${base}/b/demo-salon/generic/tool/check_availability`, {
    method: 'POST', headers: { 'x-forwarded-for': ip, ...(secret ? { 'x-receptionist-secret': secret } : {}) },
    body: JSON.stringify({ call_id: `c-${ip}`, args: { services: ['corte'] } }),
  });
  for (let i = 0; i < 6; i++) await post('6.6.6.6'); // attacker without the secret
  assert.equal((await post('6.6.6.6', 'test-secret-0123456789abcdef')).status, 429); // attacker now blocked
  assert.equal((await post('7.7.7.7', 'test-secret-0123456789abcdef')).status, 200); // the platform is not
});

test('#15 moving a booking is not blocked by its own old time inside a merged busy block', () => {
  const t = (h: string) => Date.parse(`2026-11-17T${h}:00Z`);
  const merged = [{ start: '2026-11-17T16:00:00Z', end: '2026-11-17T17:00:00Z' }]; // two back-to-back bookings
  const out = subtractInterval(merged, t('16:30'), t('17:00')); // remove the one being moved
  assert.deepEqual(out, [{ start: '2026-11-17T16:00:00Z', end: '2026-11-17T16:30:00.000Z' }]);
  assert.deepEqual(subtractInterval(merged, t('16:15'), t('16:30')).length, 2); // split in the middle
});
