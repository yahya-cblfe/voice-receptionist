// Multi-vertical template (ARCHITECTURE.md): restaurant tables, requests-only hotels,
// the Claude defaults per platform, and the checks that stop retired models going live.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBusiness, checkConfig, goLiveProblems, listBusinesses } from '../src/config.ts';
import { runTool } from '../src/tools.ts';
import { buildAgentFiles, DEFAULT_LLM } from '../src/agent-config.ts';
import { renderSystemPrompt } from '../src/prompt.ts';
import { parsePartySize, tableWording } from '../src/sim/rules-brain.ts';
import { at, makeDeps, CALLER } from './helpers.ts';

const restaurant = () => structuredClone(loadBusiness('demo-restaurant'));
const BASE = 'https://ia.example.com';
// Tuesday 24 Nov 2026, 10:00 local: lunch service 13:00-16:30.
const NOW = at('2026-11-24 10:00');

test('all demo tenants load and are fictional drafts', () => {
  for (const id of ['demo-restaurant', 'demo-dental', 'demo-taller', 'demo-hotel']) {
    assert.ok(listBusinesses().includes(id), id);
    const cfg = loadBusiness(id);
    assert.equal(cfg.status.stage, 'draft');
    assert.equal(cfg.voice.clone_of_owner, false, `${id} must use a stock voice`);
    assert.match(cfg.status.to_confirm.join(' '), /FICTICIO/);
  }
});

test('tables: party_size is required and the smallest table that fits is used', async () => {
  const deps = makeDeps(restaurant(), NOW);
  const missing = await runTool('check_availability', { services: ['mesa'], date: '2026-11-24' }, CALLER, deps);
  assert.equal(missing.error, 'need_party_size');

  const r = await runTool('check_availability', { services: ['mesa'], date: '2026-11-24', preferred_time: '13:30', party_size: 2 }, CALLER, deps);
  assert.equal(r.ok, true);
  assert.equal(r.price, undefined, 'no price spoken for a table');
  const slot = (r.slots as any[]).find((s) => s.time === '13:30');
  assert.ok(slot);
  assert.equal(slot.staff, undefined, 'tables are never promised to the caller');

  const b = await runTool('book_appointment', { services: ['mesa'], start: slot.start, customer_name: 'Núria', party_size: 2 }, CALLER, deps);
  assert.equal(b.ok, true);
  assert.equal(b.party_size, 2);
  assert.equal(b.table, 'Mesa 1 (2)');
});

test('tables: a couple never takes the 6/8 tables; a group of 6 skips tables with min_party above it', async () => {
  const deps = makeDeps(restaurant(), NOW);
  // Fill the three 2-tops at 13:30.
  for (const name of ['A', 'B', 'C']) {
    const ok = await runTool('book_appointment', { services: ['mesa'], start: '2026-11-24T13:30', customer_name: name, party_size: 2, customer_phone: `+3461100000${name.charCodeAt(0) - 60}` }, { ...CALLER, call_id: `c-${name}` }, deps);
    assert.equal(ok.ok, true, name);
  }
  const fourth = await runTool('book_appointment', { services: ['mesa'], start: '2026-11-24T13:30', customer_name: 'D', party_size: 2 }, { ...CALLER, call_id: 'c-D' }, deps);
  assert.equal(fourth.table, 'Mesa 4 (4)', 'next smallest that fits');
  const six = await runTool('book_appointment', { services: ['mesa'], start: '2026-11-24T13:30', customer_name: 'E', party_size: 6 }, { ...CALLER, call_id: 'c-E' }, deps);
  assert.equal(six.table, 'Mesa 7 (6)');
  const bookings = deps.store.data.bookings;
  assert.ok(!bookings.some((b) => b.party_size === 2 && ['t7', 't8'].includes(b.staff_id)));
});

test('tables: groups above max_online become a message, never a booking', async () => {
  const deps = makeDeps(restaurant(), NOW);
  const r = await runTool('check_availability', { services: ['mesa'], date: '2026-11-27', party_size: 12 }, CALLER, deps);
  assert.equal(r.error, 'group_too_large');
  const b = await runTool('book_appointment', { services: ['mesa'], start: '2026-11-27T21:00', customer_name: 'X', party_size: 12 }, CALLER, deps);
  assert.equal(b.ok, false);
  assert.equal(deps.store.data.bookings.length, 0);
});

test('tables: moving a booking keeps the party size', async () => {
  const deps = makeDeps(restaurant(), NOW);
  const b = await runTool('book_appointment', { services: ['mesa'], start: '2026-11-24T13:30', customer_name: 'Pau', party_size: 5 }, CALLER, deps);
  assert.equal(b.ok, true);
  const m = await runTool('cancel_or_move_appointment', { action: 'move', booking_id: b.booking_id, new_start: '2026-11-26T21:00' }, CALLER, deps);
  assert.equal(m.ok, true);
  assert.equal(m.party_size, 5);
  assert.equal(m.table, 'Mesa 7 (6)');
});

test('requests mode: nothing is booked on the call', async () => {
  const deps = makeDeps(structuredClone(loadBusiness('demo-hotel')), NOW);
  const r = await runTool('check_availability', { services: ['doble'], date: '2026-12-12' }, CALLER, deps);
  assert.equal(r.error, 'requests_only');
  const b = await runTool('book_appointment', { services: ['doble'], start: '2026-12-12T15:00', customer_name: 'Anna' }, CALLER, deps);
  assert.equal(b.error, 'requests_only');
  assert.equal(deps.store.data.bookings.length, 0);
  assert.match(renderSystemPrompt(deps.cfg), /REQUESTS ONLY/);
});

test('config checks: tables mode needs seats and a party rule', () => {
  const c = restaurant() as any;
  delete c.staff[0].seats;
  delete c.booking_rules.party;
  const problems = checkConfig(c);
  assert.ok(problems.some((p) => p.includes('"seats" is required')));
  assert.ok(problems.some((p) => p.includes('booking_rules.party is required')));
  const tooBig = restaurant();
  tooBig.booking_rules.party = { max_online: 20 };
  assert.ok(checkConfig(tooBig).some((p) => p.includes('bigger than the biggest table')));
});

test('defaults: Claude Haiku 4.5 on every platform, never Gemini 2.5 Flash', () => {
  const cfg = loadBusiness('demo-restaurant');
  const el = buildAgentFiles(cfg, 'elevenlabs', BASE).files['elevenlabs-agent.json'] as any;
  assert.equal(el.conversation_config.agent.prompt.llm, 'claude-haiku-4-5');
  assert.equal(el.conversation_config.tts.model_id, 'eleven_v3_conversational', 'Catalan needs a TTS model that lists it');
  const vapi = buildAgentFiles(cfg, 'vapi', BASE).files['vapi-assistant.json'] as any;
  assert.deepEqual([vapi.model.provider, vapi.model.model], ['anthropic', 'claude-haiku-4-5-20251001']);
  const retell = buildAgentFiles(cfg, 'retell', BASE).files['retell-llm.json'] as any;
  assert.equal(retell.model, 'claude-4.5-haiku');
  assert.equal(DEFAULT_LLM.elevenlabs, 'claude-haiku-4-5');
  for (const id of listBusinesses()) {
    const files = buildAgentFiles(loadBusiness(id), 'elevenlabs', BASE).files;
    assert.ok(!JSON.stringify(files['elevenlabs-agent.json']).includes('gemini-2.5'), id);
  }
});

test('ElevenLabs: Catalan TTS is only auto-pinned for tenants that speak Catalan', () => {
  const cfg = loadBusiness('demo-restaurant');
  const noCa = structuredClone(cfg);
  noCa.languages.supported = ['es', 'en'];
  delete noCa.voice.tts_model;
  const agent = buildAgentFiles(noCa, 'elevenlabs', BASE).files['elevenlabs-agent.json'] as any;
  assert.equal(agent.conversation_config.tts.model_id, undefined);
});

test('go-live check flags retired models and non-Catalan TTS for Catalan tenants', () => {
  const cfg = restaurant();
  cfg.voice.llm_model = 'gemini-2.5-flash';
  cfg.voice.tts_model = 'eleven_flash_v2_5';
  const p = goLiveProblems(cfg).join('\n');
  assert.match(p, /gemini-2\.5-flash" is retired/);
  assert.match(p, /does not list Catalan/);
  cfg.voice.llm_model = 'claude-sonnet-4-5';
  assert.match(goLiveProblems(cfg).join('\n'), /claude-sonnet-5-5/);
});

test('party size from what callers say', () => {
  assert.equal(parsePartySize('mesa para 4 el sábado a las 21:00'), 4);
  assert.equal(parsePartySize('una taula per a dos'), 2);
  assert.equal(parsePartySize('a table for twelve'), 12);
  assert.equal(parsePartySize('nous sommes six'), 6);
  assert.equal(parsePartySize('somos 7'), 7);
  assert.equal(parsePartySize('seis'), 6);
  assert.equal(parsePartySize('5 personas'), 5);
  assert.equal(parsePartySize('para las 9'), undefined);
  assert.equal(parsePartySize('el viernes a las 21:00'), undefined);
});

test('restaurant wording: reserva, not cita', () => {
  assert.equal(tableWording('Tienes cita el viernes. Hecho, he anulado tu cita.'), 'Tienes reserva el viernes. Hecho, he anulado tu reserva.');
  assert.equal(tableWording('Tens diverses cites: x. Quina?'), 'Tens diverses reserves: x. Quina?');
  assert.equal(tableWording("Done, I've cancelled your appointment on Friday."), "Done, I've cancelled your booking on Friday.");
  assert.equal(tableWording('Vous avez rendez-vous le vendredi.'), 'Vous avez une réservation le vendredi.');
});

test('Catalan owners get the dashboard and the WhatsApp summary in Catalan', async () => {
  const { renderDashboard } = await import('../src/dashboard.ts');
  const { buildOwnerSummary } = await import('../src/summary.ts');
  const cfg = restaurant();
  cfg.owner.language = 'ca';
  const deps = makeDeps(cfg, NOW);
  await runTool('book_appointment', { services: ['mesa'], start: '2026-11-24T13:30', customer_name: 'Pere', party_size: 4 }, CALLER, deps);
  const html = await renderDashboard(deps);
  assert.match(html, /Avui/);
  assert.match(html, /4 pers\./);
  const log = deps.store.data.calls[CALLER.call_id];
  assert.match(buildOwnerSummary(cfg, log), /Taula reservada: Pere · 4 pers\./);
});
