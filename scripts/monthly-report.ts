// Sends each owner last month's report (calls, bookings, ≈ value, messages, after-hours calls).
//   npm run monthly-report                       -> every business, previous month
//   npm run monthly-report -- my-business --month 2026-11
// Schedule on the server with cron, 09:00 on the 1st of each month:
//   0 9 1 * * cd /opt/ai-receptionist && node scripts/monthly-report.ts >> data/cron.log 2>&1

import { parseArgs } from 'node:util';
import { depsFor, loadEnv, mode } from '../src/app.ts';
import { listBusinesses } from '../src/config.ts';
import { buildMonthlyReport, previousMonth } from '../src/report.ts';

loadEnv();
const { positionals, values } = parseArgs({ allowPositionals: true, options: { month: { type: 'string' } } });
if (values.month && !/^\d{4}-\d{2}$/.test(values.month)) { console.error('--month must look like 2026-11'); process.exit(1); }
for (const id of positionals.length ? positionals : listBusinesses()) {
  const deps = depsFor(id);
  const month = values.month ?? previousMonth(new Date(), deps.cfg.business.timezone);
  const text = buildMonthlyReport(deps, month);
  const r = await deps.messenger.send({ to: deps.cfg.owner.notify_to, channel: deps.cfg.owner.notify_channel, text, kind: 'owner_message' });
  console.log(`${id}: report for ${month} ${r.ok ? 'sent' : `NOT sent (${r.error})`} [${mode()}]`);
}
