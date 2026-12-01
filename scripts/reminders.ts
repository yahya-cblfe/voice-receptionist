// Sends customers a WhatsApp/SMS reminder about their appointment TOMORROW.
// Each booking gets one reminder, even if this runs several times (it remembers
// what it sent in data/<business>.json). Bookings with a hidden number are skipped.
//
//   node scripts/reminders.ts                     -> every business in businesses/
//   node scripts/reminders.ts my-business         -> one business (or several ids)
//   node scripts/reminders.ts --now 2026-11-16T18:00   -> pretend it is that local time (testing)
//
// A business only sends reminders when its config has booking_rules.send_reminders: true
// and a scripts.reminder_message text. The channel is telephony.confirmation_channel.
// Mode comes from .env: RECEPTIONIST_MODE=mock (default) only prints the messages;
// RECEPTIONIST_MODE=live really sends them (Twilio).
//
// WhatsApp rule: a business can only START a WhatsApp chat with a template Meta has
// approved ("utility" category). Set TWILIO_WHATSAPP_CONTENT_SID in .env to that template;
// without it a live WhatsApp reminder will usually be rejected. Note: reminders currently
// use the SAME template as booking confirmations (variables: name, services, date, time,
// price), so word that template so it reads well for both, e.g. "Your appointment: ...".
// Or set telephony.confirmation_channel to "sms", which needs no template.
//
// ---- Running it every evening with cron (Linux's built-in task scheduler) ----
// 1. Find the full path of node (cron does not load nvm, so plain "node" is not found there):
//        source ~/.nvm/nvm.sh && which node
// 2. Check the server's time zone. cron uses the SERVER's clock, not the shop's:
//        timedatectl
//    If the "Time zone" line is not Europe/Madrid, either convert the hours (on a UTC
//    server, 18:00 Madrid is 17:00 in winter and 16:00 in summer), or change the server's
//    zone with:  sudo timedatectl set-timezone Europe/Madrid
//    (sudo = run as administrator; it is needed because this changes a system setting).
// 3. Open your scheduled tasks:  crontab -e   and add one line (every day at 18:00):
//        0 18 * * * cd /path/to/ai-receptionist && /path/to/node scripts/reminders.ts >> data/reminders.log 2>&1
//    Together with the morning digest it looks like:
//        0 8 * * *  cd /path/to/ai-receptionist && /path/to/node scripts/daily-digest.ts >> data/digest.log 2>&1
//        0 18 * * * cd /path/to/ai-receptionist && /path/to/node scripts/reminders.ts >> data/reminders.log 2>&1
// 4. Check it is saved:  crontab -l

import { loadEnv, depsFor, mode } from '../src/app.ts';
import { listBusinesses, loadBusiness } from '../src/config.ts';
import { sendReminders } from '../src/digest.ts';
import { localToUtc } from '../src/time.ts';

loadEnv();
const args = process.argv.slice(2);
const nowArg = args.includes('--now') ? args[args.indexOf('--now') + 1] : undefined;
const ids = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '--now');

for (const id of ids.length ? ids : listBusinesses()) {
  try {
    const cfg = loadBusiness(id);
    const now = nowArg ? localToUtc(nowArg.slice(0, 10), nowArg.slice(11, 16) || '18:00', cfg.business.timezone) : new Date();
    const deps = depsFor(id, { now: () => now });
    const r = await sendReminders(deps, now);
    const notes = r.notes.length ? ` (${r.notes.join('; ')})` : '';
    console.log(`${new Date().toISOString()} ${id}: reminders sent ${r.sent}, skipped ${r.skipped}${notes} [${mode()}]`);
    if (r.notes.some((n) => n.includes('send failed'))) process.exitCode = 1;
  } catch (e) {
    console.error(`${new Date().toISOString()} ${id}: ERROR ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
