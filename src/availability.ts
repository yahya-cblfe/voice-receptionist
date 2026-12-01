// Pure slot math: given opening hours, existing bookings and "now",
// which start times are free? No I/O here, so it is easy to test.

import type { BusinessConfig, BusyBlock, Interval, Service, Staff } from './types.ts';
import { addDays, hhmm, localToUtc, minutes, toLocal, weekdayOf } from './time.ts';

export interface Slot {
  date: string; // local YYYY-MM-DD
  time: string; // local HH:MM
  start_utc: string;
  end_utc: string; // includes buffer
  staff_id: string;
}

export function dayIntervals(cfg: BusinessConfig, date: string): Interval[] {
  const exception = cfg.hours.exceptions?.find((e) => e.date === date);
  if (exception) return exception.intervals;
  return cfg.hours.regular[weekdayOf(date)] ?? [];
}

export function exceptionNote(cfg: BusinessConfig, date: string): string | undefined {
  return cfg.hours.exceptions?.find((e) => e.date === date)?.note;
}

/**
 * Who/what can take this booking. In tables mode, only tables that fit the party, smallest first,
 * so a couple never takes the table for eight while a smaller one is free.
 */
export function eligibleStaff(cfg: BusinessConfig, services: Service[], staffId?: string, partySize?: number): Staff[] {
  const list = cfg.staff.filter(
    (s) => (!staffId || s.id === staffId) && (!s.service_ids || services.every((sv) => s.service_ids!.includes(sv.id))),
  );
  if ((cfg.booking_rules.mode ?? 'appointments') !== 'tables') return list;
  const n = partySize ?? 1;
  return list
    .filter((s) => (s.seats ?? 0) >= n && (s.min_party ?? 1) <= n)
    .sort((a, b) => (a.seats ?? 0) - (b.seats ?? 0));
}

export function totalDuration(services: Service[]): number {
  return services.reduce((sum, s) => sum + s.duration_min, 0);
}

function overlaps(aStart: number, aEnd: number, blocks: BusyBlock[]): boolean {
  return blocks.some((b) => aStart < Date.parse(b.end) && Date.parse(b.start) < aEnd);
}

export interface SlotQuery {
  cfg: BusinessConfig;
  date: string;
  services: Service[];
  busy: Map<string, BusyBlock[]>; // staff id -> busy blocks
  now: Date;
  staffId?: string;
  /** Tables mode: number of people. */
  partySize?: number;
}

/** Every free start time on `date`, earliest first. */
export function freeSlots(q: SlotQuery): Slot[] {
  const { cfg, date, services, busy, now } = q;
  const tz = cfg.business.timezone;
  const rules = cfg.booking_rules;
  const today = toLocal(now, tz).date;
  if (date < today || date > addDays(today, rules.max_days_ahead)) return [];
  const duration = totalDuration(services);
  const occupied = duration + rules.buffer_min;
  const earliest = now.getTime() + rules.min_notice_min * 60000;
  const staff = eligibleStaff(cfg, services, q.staffId, q.partySize);
  const slots: Slot[] = [];
  for (const [open, close] of dayIntervals(cfg, date)) {
    // The last start time is closing time minus the service duration.
    for (let t = minutes(open); t + duration <= minutes(close); t += rules.slot_step_min) {
      const start = localToUtc(date, hhmm(t), tz).getTime();
      if (start < earliest) continue;
      const end = start + occupied * 60000;
      const free = staff.find((s) => !overlaps(start, end, busy.get(s.id) ?? []));
      if (free) {
        slots.push({ date, time: hhmm(t), start_utc: new Date(start).toISOString(), end_utc: new Date(end).toISOString(), staff_id: free.id });
      }
    }
  }
  return slots;
}

export type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'any';

export function inPartOfDay(time: string, part: PartOfDay | undefined): boolean {
  const m = minutes(time);
  if (part === 'morning') return m < 14 * 60;
  if (part === 'afternoon') return m >= 14 * 60 && m < 20 * 60;
  if (part === 'evening') return m >= 18 * 60;
  return true;
}

/**
 * Picks the few slots to offer: closest to the preferred time if there is one,
 * otherwise spread over the day (so the caller hears morning AND afternoon options).
 */
export function pickOffers(slots: Slot[], max: number, preferredTime?: string, part?: PartOfDay): Slot[] {
  let pool = slots.filter((s) => inPartOfDay(s.time, part));
  if (pool.length === 0) pool = slots;
  if (preferredTime) {
    const p = minutes(preferredTime);
    return [...pool]
      .sort((a, b) => Math.abs(minutes(a.time) - p) - Math.abs(minutes(b.time) - p) || a.time.localeCompare(b.time))
      .slice(0, max)
      .sort((a, b) => a.time.localeCompare(b.time));
  }
  if (pool.length <= max) return pool;
  const picked: Slot[] = [];
  for (let i = 0; i < max; i++) picked.push(pool[Math.round((i * (pool.length - 1)) / (max - 1 || 1))]);
  return [...new Set(picked)];
}
