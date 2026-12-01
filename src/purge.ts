// Data retention, as promised in legal/03 (privacy notice):
//  - Call logs: after privacy.retention_days the personal parts are removed (caller number, what was
//    said in tool arguments, names in results). What remains is an anonymous count (time, duration,
//    "a booking was made, worth X €") kept only until the monthly report for that month has gone out,
//    then deleted. So a log is personal for at most retention_days, and exists for at most ~2 months.
//  - Sent messages (outbox): retention_days.  Taken messages: 6 months.  Bookings: 12 months after the appointment.
//  - Internal errors: 30 days.

import type { BusinessConfig } from './types.ts';
import type { JsonStore } from './store.ts';
import { localToUtc, toLocal } from './time.ts';

const DAY = 86_400_000;

/** Start (UTC) of the month before the current local month: logs older than this were already reported. */
function startOfPreviousMonth(now: Date, tz: string): number {
  const [y, m] = toLocal(now, tz).date.split('-').map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return localToUtc(`${py}-${String(pm).padStart(2, '0')}-01`, '00:00', tz).getTime();
}

export interface PurgeResult { deleted: number; anonymised: number; messages: number; outbox: number; bookings: number }

export function purgeStore(cfg: BusinessConfig, store: JsonStore, now = new Date()): PurgeResult {
  const t = now.getTime();
  const personalCutoff = t - cfg.privacy.retention_days * DAY;
  const reportedCutoff = Math.min(personalCutoff, startOfPreviousMonth(now, cfg.business.timezone));
  const res: PurgeResult = { deleted: 0, anonymised: 0, messages: 0, outbox: 0, bookings: 0 };
  for (const [k, c] of Object.entries(store.data.calls)) {
    const started = Date.parse(c.started_at);
    if (started < reportedCutoff) { delete store.data.calls[k]; res.deleted++; continue; }
    if (started < personalCutoff && (c.caller_phone || c.events.some((e) => e.args !== null))) {
      delete c.caller_phone;
      c.events = c.events.map((e) => {
        const r = (e.result ?? {}) as any;
        const keep: Record<string, unknown> = { ok: r.ok };
        for (const f of ['action', 'price_value', 'error']) if (r[f] !== undefined) keep[f] = r[f];
        return { at: e.at, tool: e.tool, args: null, result: keep };
      });
      res.anonymised++;
    }
  }
  const n = (a: unknown[]) => a.length;
  const before = { messages: n(store.data.messages), outbox: n(store.data.outbox), bookings: n(store.data.bookings) };
  store.data.messages = store.data.messages.filter((m) => Date.parse(m.at) >= t - 183 * DAY);
  store.data.outbox = store.data.outbox.filter((m) => Date.parse(m.at) >= personalCutoff);
  store.data.bookings = store.data.bookings.filter((b) => Date.parse(b.end) >= t - 365 * DAY);
  store.data.errors = (store.data.errors ?? []).filter((e) => Date.parse(e.at) >= t - 30 * DAY);
  res.messages = before.messages - n(store.data.messages);
  res.outbox = before.outbox - n(store.data.outbox);
  res.bookings = before.bookings - n(store.data.bookings);
  store.save();
  return res;
}
