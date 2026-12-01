import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../src/tools.ts';
import { finishCall } from '../src/calls.ts';
import { renderDashboard } from '../src/dashboard.ts';
import { CALLER, at, demoConfig, makeDeps } from './helpers.ts';

const OTHER = { call_id: 'test-call-2', caller_phone: '+34622334455', platform: 'test' };
const THIRD = { call_id: 'test-call-3', caller_phone: '+34633445566', platform: 'test' };

async function seeded(cfg = demoConfig()) {
  const deps = makeDeps(cfg, at('2026-11-17 09:00')); // Tuesday
  const b1 = await runTool('book_appointment', { services: ['corte'], start: '2026-11-17T12:00', customer_name: 'Jordi' }, CALLER, deps);
  const b2 = await runTool('book_appointment', { services: ['corte-barba'], start: '2026-11-17T17:00', customer_name: 'Marta' }, OTHER, deps);
  const b3 = await runTool('book_appointment', { services: ['barba'], start: '2026-11-20T12:00', customer_name: 'Pere' }, THIRD, deps);
  assert.equal(b1.ok, true);
  assert.equal(b2.ok, true);
  assert.equal(b3.ok, true);
  const msg = await runTool('take_message', { caller_name: 'Laura', message: 'Hola <script>alert(1)</script> llamadme', urgent: true }, CALLER, deps);
  assert.equal(msg.ok, true);
  await finishCall({ call_id: CALLER.call_id, platform: 'test', duration_seconds: 120 }, deps);
  return deps;
}

test('dashboard shows bookings, messages and usage for the owner', async () => {
  const deps = await seeded();
  const html = await renderDashboard(deps);

  assert.match(html, /^<!doctype html>/);
  assert.ok(html.includes('Salón Demo'));
  assert.ok(html.includes('<meta name="robots" content="noindex">'));
  assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
  for (const name of ['Jordi', 'Marta', 'Pere', 'Laura']) assert.ok(html.includes(name), `missing ${name}`);

  // 2 bookings today, 1 in the next 7 days (Friday 20th).
  assert.match(html, /<section id="today" data-count="2">/);
  const todaySection = html.slice(html.indexOf('id="today"'), html.indexOf('id="next7"'));
  assert.equal(todaySection.match(/class="booking"/g)?.length, 2);
  assert.match(html, /<section id="next7" data-count="1">/);
  assert.match(html, /data-date="2026-11-20" data-count="1"/);

  // Staff names appear because the demo shop has two stylists.
  assert.match(todaySection, /con (Alex|Sam)/);

  // This month: 1 call with duration (2 min of the 600 budget), 3 AI bookings.
  assert.ok(html.includes('2 de 600'));
  assert.match(html, /<div class="n">3<\/div><div class="k">Citas hechas por el asistente/);
  assert.ok(html.includes('Datos por confirmar: 1'));
  assert.ok(html.includes('URGENTE'));
});

test('dashboard escapes caller input (no XSS)', async () => {
  const html = await renderDashboard(await seeded());
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!/<script/i.test(html), 'the page must not contain any script tag');
});

test('bookings show only the end of the number; messages give a tap-to-call link', async () => {
  const deps = await seeded();
  const html = await renderDashboard(deps);
  assert.ok(html.includes('•••344'));
  assert.match(html, /href="tel:\+34\d{9}"/);
  for (const p of [deps.cfg.business.phone, deps.cfg.owner.notify_to]) assert.ok(!html.includes(p.slice(3)), `${p} leaked`);
  // Only the callback links may contain a full number.
  const withoutLinks = html.replace(/<a href="tel:[^"]+">[^<]+<\/a>/g, '');
  assert.ok(!/\d{7,}/.test(withoutLinks), 'no long digit runs outside callback links');
});

test('dashboard is in English when the owner language is en', async () => {
  const html = await renderDashboard(await seeded(demoConfig((c) => { c.owner.language = 'en'; })));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes('Next 7 days'));
  assert.ok(html.includes('Haircut + beard'));
});
