// Sends each owner a short morning WhatsApp: today's appointments, whether the
// shop is closed today, and how many messages callers left yesterday.
//
//   node scripts/daily-digest.ts                     -> every business in businesses/
//   node scripts/daily-digest.ts my-business         -> one business (or several ids)
//   node scripts/daily-digest.ts --now 2026-11-17T08:00   -> pretend it is that local time (testing)
//
// Mode comes from .env like the server: RECEPTIONIST_MODE=mock (default) only
// prints the message on screen; RECEPTIONIST_MODE=live really sends it (Twilio).
//
// ---- Running it every morning with cron (Linux's built-in task scheduler) ----
// 1. Find the full path of node (cron does not load nvm, so plain "node" is not found there):
//        source ~/.nvm/nvm.sh && which node
//    It prints something like /home/you/.nvm/versions/node/v26.0.0/bin/node
// 2. Check the server's time zone. cron uses the SERVER's clock, not the shop's:
//        timedatectl
//    Look at the "Time zone" line. If it is not Europe/Madrid, either convert the hours
//    (on a UTC server, 08:00 Madrid is 07:00 in winter and 06:00 in summer), or change the
//    server's zone with:  sudo timedatectl set-timezone Europe/Madrid
//    (sudo = run as administrator; it is needed because this changes a system setting).
// 3. Open your scheduled tasks:  crontab -e   (pick "nano" if asked; save with Ctrl+O, exit with Ctrl+X)
//    and add one line (minute hour * * * = every day at that time):
//        0 8 * * * cd /path/to/ai-receptionist && /path/to/node scripts/daily-digest.ts >> data/digest.log 2>&1
//    ">> data/digest.log 2>&1" appends everything it prints (and errors) to a log file.
// 4. Check it is saved:  crontab -l

import { loadEnv, depsFor, mode } from '../src/app.ts';
import { listBusinesses, loadBusiness } from '../src/config.ts';
import { buildDailyDigest } from '../src/digest.ts';
import { localToUtc } from '../src/time.ts';

loadEnv();
const args = process.argv.slice(2);
const nowArg = args.includes('--now') ? args[args.indexOf('--now') + 1] : undefined;
const ids = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '--now');

for (const id of ids.length ? ids : listBusinesses()) {
  try {
    const cfg = loadBusiness(id);
    const now = nowArg ? localToUtc(nowArg.slice(0, 10), nowArg.slice(11, 16) || '08:00', cfg.business.timezone) : new Date();
    const deps = depsFor(id, { now: () => now });
    const text = await buildDailyDigest(deps, now);
    const sent = await deps.messenger.send({ to: cfg.owner.notify_to, channel: cfg.owner.notify_channel, text, kind: 'owner_message' });
    console.log(`${new Date().toISOString()} ${id}: digest ${sent.ok ? `sent to ${cfg.owner.notify_channel} …${cfg.owner.notify_to.slice(-3)}` : `FAILED (${sent.error})`} [${mode()}]`);
    if (!sent.ok) process.exitCode = 1;
  } catch (e) {
    console.error(`${new Date().toISOString()} ${id}: ERROR ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
