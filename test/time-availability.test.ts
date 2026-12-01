import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localToUtc, parseDate, parseTime, toLocal } from '../src/time.ts';
import { freeSlots, pickOffers } from '../src/availability.ts';
import { resolveServices } from '../src/config.ts';
import { at, demoConfig } from './helpers.ts';

const TZ = 'Europe/Madrid';

test('local <-> UTC across the October 2026 clock change', () => {
  // Summer time (UTC+2) until Sunday 25 Oct 2026, winter time (UTC+1) after.
  assert.equal(localToUtc('2026-10-24', '09:00', TZ).toISOString(), '2026-10-24T07:00:00.000Z');
  assert.equal(localToUtc('2026-10-26', '09:00', TZ).toISOString(), '2026-10-26T08:00:00.000Z');
  assert.equal(localToUtc('2026-03-30', '09:00', TZ).toISOString(), '2026-03-30T07:00:00.000Z');
  assert.deepEqual(toLocal(new Date('2026-10-26T08:00:00Z'), TZ), { date: '2026-10-26', time: '09:00', weekday: 'mon' });
});

test('dates callers say', () => {
  const today = '2026-11-14'; // a Saturday
  assert.equal(parseDate('mañana', today), '2026-11-15');
  assert.equal(parseDate('mañana por la mañana', today), '2026-11-15');
  assert.equal(parseDate('por la mañana', today), null);
  assert.equal(parseDate('el viernes', today), '2026-11-20');
  assert.equal(parseDate('el sábado', today), '2026-11-21'); // same weekday = next week
  assert.equal(parseDate('demà', today), '2026-11-15');
  assert.equal(parseDate('next tuesday', today), '2026-11-17');
  assert.equal(parseDate('el 20', today), '2026-11-20');
  assert.equal(parseDate('el 3', today), '2026-12-03');
  assert.equal(parseDate('20/11', today), '2026-11-20');
  assert.equal(parseDate('2 de enero', today), '2027-01-02');
  assert.equal(parseDate('2026-12-01', today), '2026-12-01');
});

test('times callers say', () => {
  assert.equal(parseTime('a las 5'), '17:00');
  assert.equal(parseTime('a las cinco y media de la tarde'), '17:30');
  assert.equal(parseTime('a las 10'), '10:00');
  assert.equal(parseTime('sobre las 10:15'), '10:15');
  assert.equal(parseTime('at 5pm'), '17:00');
  assert.equal(parseTime('a la una'), '13:00');
  assert.equal(parseTime('voy a ir a las 6'), '18:00');
  assert.equal(parseTime('voy a una boda'), null);
  assert.equal(parseTime('el martes'), null);
});

function slots(cfg = demoConfig(), date: string, ids: string[], now: Date, busy = new Map()) {
  const services = resolveServices(cfg, ids)!.services;
  return freeSlots({ cfg, date, services, busy, now });
}

test('split shift: no slot crosses the lunch break; last slot = close minus duration', () => {
  const s = slots(undefined, '2026-11-17', ['corte'], at('2026-11-14 10:00'));
  const times = s.map((x) => x.time);
  assert.equal(times[0], '10:00');
  assert.ok(times.includes('13:30'));
  assert.ok(!times.includes('13:45'));
  assert.ok(!times.includes('14:00'));
  assert.equal(times.at(-1), '19:30');
});

test('Saturday late: 30-min service can start 20:30, 50-min combo last at 20:00', () => {
  const now = at('2026-11-14 08:00');
  assert.equal(slots(undefined, '2026-11-21', ['corte'], now).at(-1)!.time, '20:30');
  assert.equal(slots(undefined, '2026-11-21', ['corte-barba'], now).at(-1)!.time, '20:00');
});

test('closed days, holidays, past days and minimum notice', () => {
  const now = at('2026-11-17 10:20'); // Tuesday
  assert.deepEqual(slots(undefined, '2026-11-22', ['corte'], now), []); // Sunday
  assert.deepEqual(slots(undefined, '2026-11-23', ['corte'], now), []); // Monday closed
  assert.deepEqual(slots(undefined, '2026-12-25', ['corte'], now), []); // holiday
  assert.deepEqual(slots(undefined, '2026-11-16', ['corte'], now), []); // past
  assert.equal(slots(undefined, '2026-11-17', ['corte'], now)[0].time, '11:30'); // 60 min notice, 15 min grid
});

test('a booking blocks one stylist; the second stylist is still free; capacity respects skills', () => {
  const now = at('2026-11-14 10:00');
  const block = { start: at('2026-11-17 17:00').toISOString(), end: at('2026-11-17 17:30').toISOString() };
  const oneBusy = new Map([['alex', [block]]]);
  const s = slots(undefined, '2026-11-17', ['corte'], now, oneBusy);
  assert.equal(s.find((x) => x.time === '17:00')!.staff_id, 'sam');
  // Sam cannot do "afeitado", so with Alex busy the 17:00 shave is gone.
  const shave = slots(undefined, '2026-11-17', ['afeitado'], now, oneBusy);
  assert.ok(!shave.some((x) => x.time === '17:00'));
  assert.ok(!shave.some((x) => x.time === '16:45')); // 16:45 + 25 min overlaps 17:00
});

test('offers: closest to preferred time, or spread over the day', () => {
  const s = slots(undefined, '2026-11-17', ['corte'], at('2026-11-14 10:00'));
  assert.deepEqual(pickOffers(s, 3, '17:10').map((x) => x.time), ['17:00', '17:15', '17:30']);
  const spread = pickOffers(s, 3).map((x) => x.time);
  assert.equal(spread[0], '10:00');
  assert.equal(spread.at(-1), '19:30');
  assert.ok(pickOffers(s, 3, undefined, 'morning').every((x) => x.time < '14:00'));
});
