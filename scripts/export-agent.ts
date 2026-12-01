// Writes everything you paste into the voice platform's dashboard, into out/<id>/<platform>/.
// It does NOT call any API or create anything.
//
//   npm run export -- my-business
//   npm run export -- my-business --platform retell --base-url https://my-server.example.com

import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadBusiness, ROOT } from '../src/config.ts';
import { buildAgentFiles, type Platform } from '../src/agent-config.ts';
import { limitsFor } from '../src/guard.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { platform: { type: 'string' }, 'base-url': { type: 'string', default: 'https://YOUR-SERVER.example.com' } },
});
const id = positionals[0];
if (!id) {
  console.error('Usage: npm run export -- <business-id> [--platform vapi|retell|elevenlabs|generic] [--base-url https://...]');
  process.exit(1);
}
const cfg = loadBusiness(id);
const platform = (values.platform ?? cfg.voice.platform) as Platform;
if (!['vapi', 'retell', 'elevenlabs', 'generic'].includes(platform)) throw new Error(`Unknown platform ${platform}`);
const { files, steps } = buildAgentFiles(cfg, platform, values['base-url']!);

const dir = join(ROOT, 'out', id, platform);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
for (const [name, content] of Object.entries(files)) {
  writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}
writeFileSync(join(dir, 'STEPS.txt'), steps.map((s) => `- ${s}`).join('\n') + '\n');
const lim = limitsFor(cfg);
console.log(`Wrote ${dir}/`);
for (const name of [...Object.keys(files), 'STEPS.txt']) console.log(`  ${name}`);
console.log('\nNext steps:');
for (const s of steps) console.log(`  - ${s}`);
console.log(`\nLimits written: max call ${lim.max_call_seconds}s · hang up after ${lim.silence_timeout_seconds}s silence`);
