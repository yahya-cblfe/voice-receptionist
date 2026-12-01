// Checks business config files.
//   npm run check                 -> every business in businesses/
//   npm run check -- my-business  -> one business, plus its go-live checklist
import { loadBusiness, listBusinesses, goLiveProblems, ConfigError } from '../src/config.ts';
import { renderSystemPrompt } from '../src/prompt.ts';

const ids = process.argv.slice(2).filter((a) => !a.startsWith('-'));
let failed = false;
for (const id of ids.length ? ids : listBusinesses()) {
  try {
    const cfg = loadBusiness(id);
    renderSystemPrompt(cfg); // also proves the prompt template can be filled
    const todo = goLiveProblems(cfg);
    console.log(`✅ ${id}: config is valid (stage: ${cfg.status.stage})`);
    if (todo.length) {
      console.log(`   ⏳ ${todo.length} thing(s) to sort out before going live:`);
      for (const t of todo) console.log(`      - ${t}`);
    } else console.log('   🚀 nothing blocking go-live in the config (still do the legal/ checklist)');
  } catch (e) {
    failed = true;
    console.log(`❌ ${id}: ${e instanceof ConfigError ? e.message : (e as Error).message}`);
  }
}
process.exit(failed ? 1 : 0);
