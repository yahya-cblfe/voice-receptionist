import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkConfig, listBusinesses, loadBusiness, matchServices, resolveServices } from '../src/config.ts';
import { renderSystemPrompt, firstMessage, disclosureFor } from '../src/prompt.ts';
import { demoConfig } from './helpers.ts';

test('every business config in businesses/ is valid and renders a prompt', () => {
  const ids = listBusinesses();
  assert.ok(ids.includes('demo-salon'));
  for (const id of ids) {
    const cfg = loadBusiness(id);
    const prompt = renderSystemPrompt(cfg);
    assert.ok(!prompt.includes('{{'), `${id}: unfilled placeholder`);
    assert.ok(prompt.includes(cfg.business.name));
  }
});

test('the template in businesses/_template.json passes the schema', async () => {
  const { readFileSync } = await import('node:fs');
  const raw = JSON.parse(readFileSync(new URL('../businesses/_template.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkConfig(raw), []);
});

test('schema catches typos, missing fields and broken references', () => {
  const bad: any = demoConfig();
  delete bad.owner;
  bad.business.phon = '+34600000000';
  bad.combos[0].service_ids = ['corte', 'nope'];
  const problems = checkConfig(bad);
  assert.ok(problems.some((p) => p.includes('missing required field "owner"')));
  assert.ok(problems.some((p) => p.includes('unknown field "phon"')));

  const bad2: any = demoConfig();
  bad2.combos[0].service_ids = ['corte', 'nope'];
  bad2.hours.regular.tue = [['14:00', '10:00']];
  const p2 = checkConfig(bad2);
  assert.ok(p2.some((p) => p.includes('unknown service "nope"')));
  assert.ok(p2.some((p) => p.includes('must be before')));
});

test('free text maps to services; a combo beats its parts', () => {
  const cfg = demoConfig();
  assert.deepEqual(matchServices(cfg, 'quería corte y barba'), ['corte-barba']);
  assert.deepEqual(matchServices(cfg, 'Pelo y barba, por favor'), ['corte-barba']);
  assert.deepEqual(matchServices(cfg, 'un corte con diseño'), ['corte', 'diseno']);
  assert.deepEqual(matchServices(cfg, 'a haircut'), ['corte']);
  assert.deepEqual(matchServices(cfg, 'nada de esto'), []);
});

test('combo price = parts minus discount, also when parts are asked separately', () => {
  const cfg = demoConfig();
  const combo = resolveServices(cfg, ['corte-barba'])!;
  assert.equal(combo.services.reduce((a, s) => a + s.price, 0) - combo.discount, 22);
  const parts = resolveServices(cfg, ['corte', 'barba'])!;
  assert.equal(parts.discount, 3);
});

test('first message always contains the AI disclosure', () => {
  for (const id of listBusinesses()) {
    const cfg = loadBusiness(id);
    const active = disclosureFor(cfg); // owner-voice line only once the clone is live
    for (const lang of Object.keys(active)) {
      assert.ok(firstMessage(cfg, lang).includes(active[lang]), `${id} ${lang}`);
    }
  }
});

test('the owner-voice disclosure is only used once the clone is really live', async () => {
  const { firstMessage, cloneIsLive } = await import('../src/prompt.ts');
  const owner = structuredClone(loadBusiness('demo-salon'));
  owner.voice.clone_of_owner = true;
  owner.voice.owner_consent_signed = false;
  owner.voice.voice_id = '';
  owner.scripts.ai_disclosure = { es: 'Soy una inteligencia artificial que habla con la voz de Alex, con su permiso.' };
  owner.scripts.ai_disclosure_generic = { es: 'Te atiende el asistente virtual: soy una inteligencia artificial.' };
  assert.equal(cloneIsLive(owner), false); // consent not signed yet
  assert.doesNotMatch(firstMessage(owner), /voz de Alex/);
  assert.match(firstMessage(owner), /inteligencia artificial/);
  const live = structuredClone(owner);
  live.voice.owner_consent_signed = true;
  live.voice.voice_id = 'voice_123';
  assert.match(firstMessage(live), /voz de Alex, con su permiso/);
  const missing: any = structuredClone(owner);
  delete missing.scripts.ai_disclosure_generic;
  assert.ok(checkConfig(missing).some((p) => p.includes('ai_disclosure_generic')));
});
