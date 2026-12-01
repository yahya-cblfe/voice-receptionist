// Catalan, French and English (plus Spanish): parsing, detection, and a full
// simulated booking per language, checking the customer's confirmation goes
// out in the caller's language while the owner summary stays in the owner's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { parseDate, parsePartOfDay, parseTime } from '../src/time.ts';
import { ROOT, normalize } from '../src/config.ts';
import { JsonStore } from '../src/store.ts';
import { RulesBrain } from '../src/sim/rules-brain.ts';
import { renderSystemPrompt } from '../src/prompt.ts';
import { demoConfig, tempDir } from './helpers.ts';

test('Catalan and French dates and times', () => {
  const today = '2026-11-14'; // Saturday
  assert.equal(parseDate('demà', today), '2026-11-15');
  assert.equal(parseDate('demà passat', today), '2026-11-16');
  assert.equal(parseDate('dimarts', today), '2026-11-17');
  assert.equal(parseDate('el dia 20', today), '2026-11-20');
  assert.equal(parseDate('demain', today), '2026-11-15');
  assert.equal(parseDate('mardi prochain', today), '2026-11-17');
  assert.equal(parseDate('le 3 décembre', today), '2026-12-03');
  assert.equal(parseTime('a les cinc i mitja de la tarda'), '17:30');
  assert.equal(parseTime('cap a les sis'), '18:00');
  assert.equal(parseTime('a les deu del matí'), '10:00');
  assert.equal(parseTime('vers cinq heures et demie'), '17:30');
  assert.equal(parseTime('à 17h'), '17:00');
  assert.equal(parseTime('17h30'), '17:30');
  assert.equal(parseTime('à midi'), '12:00');
  assert.equal(parsePartOfDay('a la tarda'), 'afternoon');
  assert.equal(parsePartOfDay('le matin'), 'morning');
});

test('language detection picks the caller language and follows a switch', () => {
  const brain = new RulesBrain(demoConfig(), {} as any, () => new Date());
  assert.equal(brain.detectLang(normalize('Bon dia, voldria demanar hora per dimarts')), 'ca');
  assert.equal(brain.detectLang(normalize('Bonjour, je voudrais un rendez-vous demain')), 'fr');
  assert.equal(brain.detectLang(normalize("Hi, I'd like to book a haircut tomorrow")), 'en');
  assert.equal(brain.detectLang(normalize('Hola, quería una cita para mañana')), 'es');
  assert.equal(brain.detectLang(normalize('17:30')), 'es'); // no clue -> keep current
});

test('a language the business does not support is never chosen', () => {
  const brain = new RulesBrain(demoConfig((c) => { c.languages.supported = ['es', 'en']; }), {} as any, () => new Date());
  assert.notEqual(brain.detectLang(normalize('Bon dia, voldria demanar hora per dimarts')), 'ca');
});

test('system prompt tells the model to auto-detect and pass the language to tools', () => {
  const p = renderSystemPrompt(demoConfig());
  assert.match(p, /LANGUAGE SWITCHING IS MANDATORY/);
  assert.match(p, /call it FIRST, before answering/);
  assert.match(p, /never ask the caller which date/);
  assert.match(p, /"es", "ca", "fr", "en"/);
});

const CALLS: Record<string, { lines: string[]; confirmWord: RegExp }> = {
  es: { lines: ['Hola, quería pedir cita para un corte el martes a las 5', 'me llamo Lucía', 'adiós'], confirmWord: /confirmada en/ },
  ca: { lines: ['Bon dia, voldria hora per tallar-me els cabells dimarts a les cinc', 'em dic Jordi', 'adéu'], confirmWord: /a les 17:00/ },
  fr: { lines: ['Bonjour, je voudrais un rendez-vous pour une coupe mardi à 17h', "je m'appelle Pierre", 'au revoir'], confirmWord: /confirmé/ },
  en: { lines: ["Hi, I'd like to book a haircut on Tuesday at 5pm", 'my name is John', 'bye'], confirmWord: /confirmed/ },
};

for (const [lang, call] of Object.entries(CALLS)) {
  test(`full simulated booking in ${lang}`, () => {
    const dataDir = tempDir();
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'simulate.ts'), 'demo-salon', '--now', '2026-11-14T10:00'], {
      input: call.lines.join('\n') + '\n',
      env: { ...process.env, DATA_DIR: dataDir, MOCK_QUIET: '1', RECEPTIONIST_MODE: 'mock', WEBHOOK_SECRET: '' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const store = new JsonStore('demo-salon', dataDir);
    assert.equal(store.data.bookings.length, 1, r.stdout);
    const b = store.data.bookings[0];
    assert.equal(b.language, lang);
    assert.equal(b.start, '2026-11-17T16:00:00.000Z'); // Tuesday 17:00 Madrid
    const confirmation = store.data.outbox.find((m) => m.kind === 'confirmation')!;
    assert.match(confirmation.text, call.confirmWord);
    const owner = store.data.outbox.find((m) => m.kind === 'owner_summary')!;
    assert.match(owner.text, /Cita reservada/); // owner always gets it in the owner's language (es)
  });
}

test('polite goodbyes end the call in every language', async () => {
  const brain = new RulesBrain(demoConfig(), {} as any, () => new Date());
  for (const bye of ['no, gracias', 'no, gràcies', 'res més, gràcies', 'non, merci', 'au revoir', 'no thanks', 'adéu', 'adiós']) {
    const r = await brain.respond(bye);
    assert.equal(r.end, true, bye);
  }
});

test('names are understood with or without lead-in words and apostrophes', async () => {
  const brain: any = new RulesBrain(demoConfig(), {} as any, () => new Date());
  assert.equal(brain.extractName('je m appelle Pierre'), 'Pierre');
  assert.equal(brain.extractName("je m'appelle Pierre"), 'Pierre');
  assert.equal(brain.extractName('em dic Jordi'), 'Jordi');
  assert.equal(brain.nameFromAnswer('Soy Marta.'), 'Marta');
  assert.equal(brain.nameFromAnswer("C'est Pierre"), 'Pierre');
  assert.equal(brain.nameFromAnswer('Sóc la Núria'), 'Núria');
  assert.equal(brain.nameFromAnswer("l'Anna"), 'Anna');
  assert.equal(brain.nameFromAnswer('John Smith'), 'John Smith');
});

test('ElevenLabs language_detection tool tells the model to switch immediately', async () => {
  const { buildAgentFiles } = await import('../src/agent-config.ts');
  const agent: any = buildAgentFiles(demoConfig(), 'elevenlabs', 'https://x.example.com').files['elevenlabs-agent.json'];
  const ld = agent.conversation_config.agent.prompt.built_in_tools.language_detection;
  assert.match(ld.description, /IMMEDIATELY/);
  assert.match(ld.description, /es, ca, fr, en/);
});
