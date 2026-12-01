import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../src/tools.ts';
import { finishCall } from '../src/calls.ts';
import { purgeStore } from '../src/purge.ts';
import { monthStats } from '../src/report.ts';
import { CALLER, at, makeDeps } from './helpers.ts';

test('after 30 days call logs lose personal data but still count for the monthly report; then they go', async () => {
  const deps = makeDeps(undefined, at('2026-10-01 10:00'));
  await runTool('book_appointment', { services: ['corte'], start: '2026-10-02T12:00', customer_name: 'Ana Personal' }, CALLER, deps);
  await finishCall({ call_id: CALLER.call_id, platform: 'test', duration_seconds: 120 }, deps);

  // 1 Nov 03:15 (purge runs before the 09:00 report): 31 days old -> anonymised, NOT deleted yet.
  let r = purgeStore(deps.cfg, deps.store, at('2026-11-01 03:15'));
  assert.equal(r.deleted, 0);
  assert.equal(r.anonymised, 1);
  const log = deps.store.data.calls[CALLER.call_id];
  assert.equal(log.caller_phone, undefined);
  assert.doesNotMatch(JSON.stringify(log), /Ana Personal|611223344/);
  const st = monthStats(deps, '2026-10');
  assert.equal(st.booked, 1);
  assert.equal(st.bookedValue, 15); // report still correct

  // 1 Dec: October was reported on 1 Nov -> deleted.
  r = purgeStore(deps.cfg, deps.store, at('2026-12-01 03:15'));
  assert.equal(r.deleted, 1);
  assert.equal(Object.keys(deps.store.data.calls).length, 0);
});

test('recent calls are untouched', async () => {
  const deps = makeDeps(undefined, at('2026-11-10 10:00'));
  await runTool('take_message', { message: 'hola' }, CALLER, deps);
  const r = purgeStore(deps.cfg, deps.store, at('2026-11-14 03:15'));
  assert.equal(r.anonymised + r.deleted, 0);
  assert.equal(deps.store.data.calls[CALLER.call_id].caller_phone, '+34611223344');
});
