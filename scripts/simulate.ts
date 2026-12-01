// "Call" the receptionist by typing. Runs fully in MOCK mode by default.
//
//   npm run sim                          -> demo-restaurant, rule-based brain, caller +34 611 22 33 44
//   npm run sim -- my-business           -> another business
//   npm run sim -- my-business --hidden  -> caller ID withheld
//   npm run sim -- my-business --brain llm          (local Ollama model, see src/sim/llm-brain.ts)
//   npm run sim -- my-business --now 2026-11-16T09:00   (pretend it is that local time)
//
// Type what the caller says. Commands: /colgar or /hangup to end the call,
// /agenda to print the mock calendar. The owner summary is printed at the end.

import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createReceptionistServer } from '../src/server.ts';
import { depsFor, loadEnv } from '../src/app.ts';
import { loadBusiness } from '../src/config.ts';
import { dataDir } from '../src/store.ts';
import { localToUtc, toLocal } from '../src/time.ts';
import { ToolClient } from '../src/sim/client.ts';
import { RulesBrain, type Brain } from '../src/sim/rules-brain.ts';
import { LlmBrain } from '../src/sim/llm-brain.ts';

loadEnv();
if (process.env.RECEPTIONIST_MODE === 'live' && !process.argv.includes('--url')) {
  console.error('The simulator runs in mock mode only (it would otherwise write to the real calendar). Unset RECEPTIONIST_MODE=live.');
  process.exit(1);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string', default: '+34611223344' },
    hidden: { type: 'boolean', default: false },
    brain: { type: 'string', default: 'rules' },
    model: { type: 'string' },
    platform: { type: 'string' },
    now: { type: 'string' },
    url: { type: 'string' },
    quiet: { type: 'boolean', default: false },
  },
});
const businessId = positionals[0] ?? 'demo-restaurant';
const cfg = loadBusiness(businessId);
const tz = cfg.business.timezone;
const fixedNow = values.now ? localToUtc(values.now.slice(0, 10), values.now.slice(11, 16) || '09:00', tz) : undefined;
const startReal = Date.now();
const now = () => (fixedNow ? new Date(fixedNow.getTime() + (Date.now() - startReal)) : new Date());
const platform = (values.platform ?? cfg.voice.platform) as 'vapi' | 'retell' | 'elevenlabs' | 'generic';

let baseUrl = values.url;
let server: ReturnType<typeof createReceptionistServer> | undefined;
if (!baseUrl) {
  // Start our own webhook server on a free port, in this process.
  server = createReceptionistServer({ depsFor: (id) => depsFor(id, { now }) });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const client = new ToolClient({ baseUrl, businessId, platform, callId: `sim-${randomUUID().slice(0, 8)}`, callerPhone: values.hidden ? undefined : values.from, secret: process.env.WEBHOOK_SECRET || undefined });
const observe = (name: string, args: unknown, result: any) => {
  if (values.quiet) return;
  const short = result.ok ? 'ok' : `✗ ${result.error}`;
  console.log(`   🔧 ${name} ${JSON.stringify(args)} → ${short}`);
};
const brain: Brain = values.brain === 'llm' || values.brain === 'ollama'
  ? new LlmBrain(cfg, client, now, observe, { model: values.model })
  : new RulesBrain(cfg, client, now, observe);

const local = toLocal(now(), tz);
console.log(`\n☎️  Simulated call to ${cfg.business.name} (${businessId}) · ${platform} adapter · ${values.brain} brain`);
console.log(`   Caller: ${values.hidden ? 'hidden number' : values.from} · local time ${local.date} ${local.time} · ${server ? `MOCK data in ${dataDir()}` : baseUrl}`);
console.log('   Type what the caller says. /colgar ends the call, /agenda shows the mock calendar.\n');
console.log(`🤖 ${brain.greet()}`);

const rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY });
if (process.stdin.isTTY) { rl.setPrompt('🧑 '); rl.prompt(); }
let ended = false;
const queue: string[] = [];
let busy = false;

async function hangUp() {
  if (ended) return;
  ended = true;
  const seconds = Math.max(30, Math.round((Date.now() - startReal) / 1000));
  const r = await client.endCall(seconds);
  console.log(`\n📴 Call ended (${seconds}s billed in the simulation). Owner summary ${r.summary_sent ? 'sent' : 'not sent'}.`);
  rl.close();
  server?.close();
}

async function handle(line: string) {
  const text = line.trim();
  if (!text) return;
  if (!process.stdin.isTTY) console.log(`🧑 ${text}`);
  if (text === '/colgar' || text === '/hangup') return hangUp();
  if (text === '/agenda') {
    const deps = depsFor(businessId, { now });
    const upcoming = await deps.calendar.list(new Date(now().getTime() - 86_400_000), new Date(now().getTime() + 60 * 86_400_000));
    if (!upcoming.length) console.log('   📅 (no bookings)');
    for (const b of upcoming) {
      const l = toLocal(new Date(b.start), tz);
      console.log(`   📅 ${l.date} ${l.time} · ${b.customer_name} · ${b.service_ids.join('+')} · ${b.id}`);
    }
    return;
  }
  try {
    const { say, end } = await brain.respond(text);
    console.log(`🤖 ${say}`);
    if (end) return hangUp();
  } catch (e) {
    console.log(`⚠️  ${(e as Error).message}`);
    if (values.brain !== 'rules') console.log('   Is Ollama running? Try: ollama list');
  }
}

rl.on('line', (line) => {
  queue.push(line);
  void drain();
});
async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length && !ended) {
    await handle(queue.shift()!);
    if (process.stdin.isTTY && !ended) rl.prompt();
  }
  busy = false;
  if (inputClosed && !ended) await hangUp();
}
let inputClosed = false;
rl.on('close', () => {
  inputClosed = true;
  if (!busy && !ended) void hangUp();
});
