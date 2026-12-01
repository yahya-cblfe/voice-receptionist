// End-to-end over HTTP: each platform's payload shape -> our server -> tools.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createReceptionistServer, signatureOk } from '../src/server.ts';
import { createHmac } from 'node:crypto';
import { ToolClient } from '../src/sim/client.ts';
import { PLATFORMS, neutralTools } from '../src/platforms/index.ts';
import { ROOT } from '../src/config.ts';
import { JsonStore } from '../src/store.ts';
import { makeDeps, tempDir } from './helpers.ts';
import type { Deps } from '../src/tools.ts';

const SECRET = 'test-secret-0123456789abcdef';
const depsById = new Map<string, Deps>();
const server = createReceptionistServer({
  secret: SECRET,
  depsFor: (id) => {
    if (id !== 'demo-salon') throw new Error('No config for ' + id);
    if (!depsById.has(id)) depsById.set(id, makeDeps());
    return depsById.get(id)!;
  },
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

test('rejects requests without the shared secret', async () => {
  const res = await fetch(`${base}/b/demo-salon/generic/tool/check_availability`, { method: 'POST', body: '{}' });
  assert.equal(res.status, 401);
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
});

test('end-of-call webhooks can authenticate with ?key= instead of a header', async () => {
  const body = JSON.stringify({ type: 'post_call_transcription', data: { conversation_id: 'qp-call', metadata: { call_duration_secs: 60 } } });
  const bad = await fetch(`${base}/b/demo-salon/elevenlabs/post-call?key=wrong`, { method: 'POST', body });
  assert.equal(bad.status, 401);
  const ok = await fetch(`${base}/b/demo-salon/elevenlabs/post-call?key=${SECRET}`, { method: 'POST', body });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).summary_sent, true);
});

test('unknown business -> 404', async () => {
  const c = new ToolClient({ baseUrl: base, businessId: 'nope', platform: 'generic', callId: 'x', secret: SECRET });
  await assert.rejects(c.callTool('check_availability', { services: ['corte'] }), /404/);
});

for (const platform of ['vapi', 'retell', 'elevenlabs', 'generic'] as const) {
  test(`${platform}: book over HTTP, then end-of-call sends the owner summary`, async () => {
    const phone = { vapi: '+34600000201', retell: '+34600000202', elevenlabs: '+34600000203', generic: '+34600000204' }[platform];
    const c = new ToolClient({ baseUrl: base, businessId: 'demo-salon', platform, callId: `call-${platform}`, callerPhone: phone, secret: SECRET });
    const avail = await c.callTool('check_availability', { services: ['corte'], date: '2026-11-19' });
    assert.equal(avail.ok, true);
    const slot = avail.slots[0];
    const booked = await c.callTool('book_appointment', { services: ['corte'], start: slot.start, customer_name: platform });
    assert.equal(booked.ok, true, JSON.stringify(booked));
    const end = await c.endCall(95);
    assert.equal(end.summary_sent, true);
    const deps = depsById.get('demo-salon')!;
    assert.equal(deps.store.data.calls[`call-${platform}`].caller_phone, phone);
    const summary = deps.store.data.outbox.filter((m) => m.kind === 'owner_summary').at(-1)!;
    assert.match(summary.text, new RegExp(`Cita reservada: ${platform}`));
    assert.match(summary.text, /Duración: 2 min/);
  });
}

test('every platform exporter produces one definition per tool', () => {
  const tools = neutralTools();
  assert.equal(tools.length, 6);
  for (const [name, adapter] of Object.entries(PLATFORMS)) {
    const out = adapter.exportTools(tools, 'https://example.com', 'demo-salon') as any[];
    assert.equal(out.length, 6, name);
    assert.ok(JSON.stringify(out).includes('https://example.com/b/demo-salon/'), name);
  }
});

test('simulator: a typed call books a slot in mock mode', () => {
  const dataDir = tempDir();
  const script = ['Hola, quería pedir cita para corte y barba', 'el martes por la tarde', 'la segunda', 'me llamo Jordi', 'no, eso es todo'].join('\n') + '\n';
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'simulate.ts'), 'demo-salon', '--now', '2026-11-14T10:00'], {
    input: script,
    env: { ...process.env, DATA_DIR: dataDir, MOCK_QUIET: '1', RECEPTIONIST_MODE: 'mock', WEBHOOK_SECRET: '' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Perfecto, reservado: Corte \+ Barba el martes, 17 de noviembre/);
  assert.match(r.stdout, /Owner summary sent/);
  const store = new JsonStore('demo-salon', dataDir);
  assert.equal(store.data.bookings.length, 1);
  assert.equal(store.data.bookings[0].customer_name, 'Jordi');
});

test('platform signatures: Retell (documented format) and ElevenLabs are accepted only when valid and fresh', () => {
  const raw = '{"event":"call_analyzed"}';
  const now = 1_800_000_000_000;
  const env = { RETELL_API_KEY: 'key_retell', ELEVENLABS_WEBHOOK_SECRET: 'wsec_el' } as any;
  const d = createHmac('sha256', 'key_retell').update(raw + String(now)).digest('hex');
  assert.equal(signatureOk({ 'x-retell-signature': `v=${now},d=${d}` }, raw, env, now), true);
  assert.equal(signatureOk({ 'x-retell-signature': `v=${now},d=${d}` }, raw + ' ', env, now), false); // body changed
  assert.equal(signatureOk({ 'x-retell-signature': `v=${now},d=${d}` }, raw, env, now + 10 * 60_000), false); // too old
  const t = String(Math.floor(now / 1000));
  const v0 = createHmac('sha256', 'wsec_el').update(`${t}.${raw}`).digest('hex');
  assert.equal(signatureOk({ 'elevenlabs-signature': `t=${t},v0=${v0}` }, raw, env, now), true);
  assert.equal(signatureOk({ 'elevenlabs-signature': `t=${t},v0=${v0}` }, raw, {} as any, now), false); // no secret configured
});

test('dashboard route: per-business key, other businesses\' keys refused, safe headers', async () => {
  const { dashboardKey } = await import('../src/dashboard-auth.ts');
  process.env.DASHBOARD_SECRET = 'dash-secret-for-tests';
  try {
    const noKey = await fetch(`${base}/b/demo-salon/dashboard`);
    assert.equal(noKey.status, 401);
    const wrong = await fetch(`${base}/b/demo-salon/dashboard?key=${dashboardKey('my-business')}`);
    assert.equal(wrong.status, 401); // a key for another business does not work
    const ok = await fetch(`${base}/b/demo-salon/dashboard?key=${dashboardKey('demo-salon')}`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const html = await ok.text();
    assert.match(html, /Salón Demo/);
    assert.doesNotMatch(html, /<script/i);
  } finally {
    delete process.env.DASHBOARD_SECRET;
  }
});
