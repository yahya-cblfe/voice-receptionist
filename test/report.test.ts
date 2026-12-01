import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../src/tools.ts';
import { finishCall } from '../src/calls.ts';
import { buildMonthlyReport, monthStats, previousMonth } from '../src/report.ts';
import { CALLER, at, demoConfig, makeDeps } from './helpers.ts';

test('monthly report counts what the AI actually did, with the value of bookings', async () => {
  const deps = makeDeps(demoConfig(), at('2026-11-17 18:10'));
  const a = { ...CALLER, call_id: 'c1' };
  await runTool('book_appointment', { services: ['corte-barba'], start: '2026-11-19T12:00', customer_name: 'Ana' }, a, deps);
  await runTool('book_appointment', { services: ['barba'], start: '2026-11-20T12:00', customer_name: 'Ana' }, a, deps);
  await finishCall({ call_id: 'c1', platform: 'test', duration_seconds: 150 }, deps);
  const b = { call_id: 'c2', caller_phone: '+34622000000', platform: 'test' };
  await runTool('take_message', { message: 'Llamadme' }, b, deps);
  await runTool('cancel_or_move_appointment', { action: 'cancel', customer_phone: '+34611223344', booking_id: deps.store.data.bookings[1].id }, b, deps);
  await finishCall({ call_id: 'c2', platform: 'test', duration_seconds: 90 }, deps);

  const st = monthStats(deps, '2026-11');
  assert.equal(st.calls, 2);
  assert.equal(st.minutes, 4);
  assert.equal(st.booked, 2);
  assert.equal(st.bookedValue, 32); // 22 (combo) + 10
  assert.equal(st.cancelled, 1);
  assert.equal(st.messages, 1);
  assert.equal(st.busiestHour, 18);
  const text = buildMonthlyReport(deps, '2026-11');
  assert.match(text, /resumen de noviembre 2026/);
  assert.match(text, /2 citas reservadas · ≈32 €/);
  assert.equal(monthStats(deps, '2026-10').calls, 0);
  assert.match(buildMonthlyReport(deps, '2026-10'), /no ha atendido llamadas/);
});

test('calls outside opening hours are counted (Monday is closed in the demo)', async () => {
  const deps = makeDeps(demoConfig(), at('2026-11-16 11:00'));
  await runTool('check_availability', { services: ['corte'] }, CALLER, deps);
  assert.equal(monthStats(deps, '2026-11').afterHours, 1);
});

test('previous month in the business time zone, across the new year', () => {
  assert.equal(previousMonth(new Date('2026-12-01T08:00:00Z'), 'Europe/Madrid'), '2026-11');
  assert.equal(previousMonth(new Date('2027-01-01T00:30:00Z'), 'Europe/Madrid'), '2026-12'); // 01:30 local on Jan 1
});
