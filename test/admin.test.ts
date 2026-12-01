import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderAdmin, adminAllowed } from '../src/admin.ts';
import { runTool } from '../src/tools.ts';
import { finishCall } from '../src/calls.ts';
import { recordError } from '../src/store.ts';
import { CALLER, at, demoConfig, makeDeps } from './helpers.ts';

test('admin key: required when ADMIN_SECRET is set, open only in mock without one', () => {
  assert.equal(adminAllowed(null, { secret: 's3cret', mock: true }), false);
  assert.equal(adminAllowed('s3cret', { secret: 's3cret', mock: false }), true);
  assert.equal(adminAllowed('nope', { secret: 's3cret', mock: false }), false);
  assert.equal(adminAllowed(null, { secret: '', mock: false }), false);
  assert.equal(adminAllowed(null, { secret: '', mock: true }), true);
});

test('admin page: per-client stats, errors, broken configs, and no customer data', async () => {
  const now = at('2026-11-17 09:00');
  const deps = makeDeps(demoConfig((c) => { c.business.name = 'Salón <Demo>'; }), now);
  await runTool('book_appointment', { services: ['corte'], start: '2026-11-17T12:00', customer_name: 'Jordi Secret' }, CALLER, deps);
  await finishCall({ call_id: CALLER.call_id, platform: 'test', duration_seconds: 180 }, deps);
  recordError(deps.store, 'tool book_appointment', new Error('Google said 500'), now);
  const html = renderAdmin([{ id: 'demo-salon', deps }, { id: 'broken', error: 'bad JSON' }], now, { baseUrl: 'https://ia.example.com' });
  assert.match(html, /Salón &lt;Demo&gt;/); // escaped
  assert.match(html, /3 \/ 600/); // minutes / budget
  assert.match(html, /Google said 500/);
  assert.match(html, /Config error: bad JSON/);
  assert.match(html, /https:\/\/ia\.example\.com\/b\/demo-salon\/dashboard/);
  assert.doesNotMatch(html, /Jordi Secret/);
  assert.doesNotMatch(html, /611223344/);
});
