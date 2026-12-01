// Deletes or anonymises old personal data in data/<business>.json, as promised in the
// privacy notice (rules in src/purge.ts). Recordings/transcripts live on the voice platform:
// set the same retention there.
//
//   npm run purge                 -> every business
//   npm run purge -- my-business  -> one business
//
// Run it daily with cron (see deploy/README.md step 6):
//   15 3 * * * cd /opt/ai-receptionist && node scripts/purge.ts >> data/cron.log 2>&1

import { listBusinesses, loadBusiness } from '../src/config.ts';
import { JsonStore } from '../src/store.ts';
import { purgeStore } from '../src/purge.ts';
import { loadEnv } from '../src/app.ts';

loadEnv(); // so DATA_DIR from .env is respected
const ids = process.argv.slice(2).filter((a) => !a.startsWith('-'));
for (const id of ids.length ? ids : listBusinesses()) {
  try {
    const r = purgeStore(loadBusiness(id), new JsonStore(id));
    console.log(`${id}: calls deleted ${r.deleted}, anonymised ${r.anonymised} · messages ${r.messages} · sent ${r.outbox} · bookings ${r.bookings} removed`);
  } catch (e) {
    process.exitCode = 1; // keep going with the other businesses, but let cron see the failure
    console.error(`${id}: purge FAILED: ${(e as Error).message.split('\n')[0]}`);
  }
}
