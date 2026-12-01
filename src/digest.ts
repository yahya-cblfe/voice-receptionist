// Two daily jobs, run by cron through scripts/daily-digest.ts and scripts/reminders.ts:
//  - buildDailyDigest: the owner's morning WhatsApp ("today: 5 appointments ...").
//  - sendReminders: a WhatsApp/SMS to each customer booked for tomorrow, sent once.
// Both work out "today" and "tomorrow" in the business's own time zone.

import type { Booking } from './types.ts';
import type { Deps } from './tools.ts';
import { formatPrice, resolveServices, serviceName, t } from './config.ts';
import { dayIntervals, exceptionNote } from './availability.ts';
import { addDays, localToUtc, spokenDate, toLocal } from './time.ts';

const L = {
  es: { hello: '☀️ Buenos días', today: 'Hoy', one: 'cita', many: 'citas', closed: '🔒 Hoy está cerrado', messages: 'Recados pendientes de ayer' },
  en: { hello: '☀️ Good morning', today: 'Today', one: 'appointment', many: 'appointments', closed: '🔒 Closed today', messages: 'Messages from yesterday' },
};

/** Confirmed bookings that START on a local day (list() also returns ones that only overlap it). */
async function bookingsOn(deps: Deps, date: string): Promise<Booking[]> {
  const tz = deps.cfg.business.timezone;
  const from = localToUtc(date, '00:00', tz).getTime();
  const to = localToUtc(addDays(date, 1), '00:00', tz).getTime();
  const list = await deps.calendar.list(new Date(from), new Date(to));
  return list
    .filter((b) => b.status === 'confirmed' && Date.parse(b.start) >= from && Date.parse(b.start) < to)
    .sort((a, b) => a.start.localeCompare(b.start));
}

function servicesText(deps: Deps, b: Booking, lang: string): string {
  const resolved = resolveServices(deps.cfg, b.service_ids);
  return (resolved?.services ?? []).map((s) => serviceName(s, lang, deps.cfg)).join(' + ') || b.service_ids.join(' + ');
}

/** The owner's morning message, in the owner's language (Spanish unless it is English). */
export async function buildDailyDigest(deps: Deps, now: Date): Promise<string> {
  const { cfg } = deps;
  const lang = cfg.owner.language === 'en' ? 'en' : 'es';
  const s = L[lang];
  const tz = cfg.business.timezone;
  const today = toLocal(now, tz).date;
  const bookings = await bookingsOn(deps, today);

  const lines = [`${s.hello}, ${cfg.owner.name}. ${s.today} ${spokenDate(today, lang)}: ${bookings.length} ${bookings.length === 1 ? s.one : s.many}`];
  if (dayIntervals(cfg, today).length === 0) {
    const note = exceptionNote(cfg, today);
    lines.push(`${s.closed}${note ? ` (${note})` : ''}.`);
  }
  for (const b of bookings) {
    const parts = [toLocal(new Date(b.start), tz).time, b.customer_name, servicesText(deps, b, lang)];
    if (cfg.staff.length > 1) parts.push(cfg.staff.find((x) => x.id === b.staff_id)?.name ?? b.staff_id);
    lines.push(parts.join(' · '));
  }
  const yesterday = addDays(today, -1);
  const messages = deps.store.data.messages.filter((m) => toLocal(new Date(m.at), tz).date === yesterday).length;
  lines.push(`${s.messages}: ${messages}`);
  return lines.join('\n');
}

export interface ReminderResult {
  sent: number;
  skipped: number;
  /** Why nothing (or not everything) went out, for the cron log. */
  notes: string[];
}

const KEEP_REMINDER_RECORDS_DAYS = 30;

/**
 * Sends one reminder per booking that starts tomorrow (local time) and has a phone number.
 * Idempotent: each sent reminder is recorded in store.data.reminders[booking_id], so running
 * it twice sends once. A failed send is not recorded, so the next run tries again.
 */
export async function sendReminders(deps: Deps, now: Date): Promise<ReminderResult> {
  const { cfg, store } = deps;
  const result: ReminderResult = { sent: 0, skipped: 0, notes: [] };
  if (cfg.booking_rules.send_reminders !== true) {
    result.notes.push('reminders off (booking_rules.send_reminders is not true)');
    return result;
  }
  if (!cfg.scripts.reminder_message) {
    result.notes.push('no scripts.reminder_message in the config');
    return result;
  }
  const channel = cfg.telephony.confirmation_channel ?? 'sms';
  if (channel === 'none') {
    result.notes.push('telephony.confirmation_channel is "none"');
    return result;
  }

  store.data.reminders ??= {};
  const reminders = store.data.reminders;
  // Forget old records so the file does not grow forever (bookings are long past by then).
  const cutoff = now.getTime() - KEEP_REMINDER_RECORDS_DAYS * 86_400_000;
  for (const [id, sentAt] of Object.entries(reminders)) if (Date.parse(sentAt) < cutoff) delete reminders[id];

  const tz = cfg.business.timezone;
  const tomorrow = addDays(toLocal(now, tz).date, 1);
  const a = cfg.business.address;
  for (const b of await bookingsOn(deps, tomorrow)) {
    // Keyed on id AND start time: a booking moved to another day gets a new reminder.
    const key = `${b.id}@${b.start}`;
    if (reminders[key]) { result.skipped++; continue; }
    if (!b.customer_phone) { result.skipped++; result.notes.push(`${b.id}: no phone number`); continue; }
    const l = b.language ?? cfg.languages.default;
    const local = toLocal(new Date(b.start), tz);
    const fields: Record<string, string> = {
      name: b.customer_name, services: servicesText(deps, b, l), date: spokenDate(local.date, l), time: local.time,
      price: formatPrice(b.price, cfg), business: cfg.business.name, address: `${a.street}, ${a.postal_code} ${a.city}`, booking_id: b.id,
    };
    const text = t(cfg.scripts.reminder_message, l, cfg.languages.default).replace(/\{(\w+)\}/g, (_, k) => fields[k] ?? `{${k}}`);
    const sent = await deps.messenger.send({
      to: b.customer_phone, channel, text, kind: 'reminder',
      // Same order as confirmations: TwilioMessenger has ONE WhatsApp template (TWILIO_WHATSAPP_CONTENT_SID).
      templateVars: [fields.name, fields.services, fields.date, fields.time, fields.price],
    });
    if (!sent.ok) { result.skipped++; result.notes.push(`${b.id}: send failed (${sent.error ?? 'unknown error'}), will retry next run`); continue; }
    reminders[key] = now.toISOString();
    store.save(); // after each send, so a crash halfway never sends the same reminder twice
    result.sent++;
  }
  return result;
}
