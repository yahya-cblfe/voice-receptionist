// Abuse and cost protection, on our side of the wire.
//
// The voice platform bills per minute, so the most important limits are set
// ON THE PLATFORM (max call length, silence timeout, concurrency, prepaid
// credit with auto-recharge OFF). scripts/export-agent.ts writes those
// settings into the agent config. This file adds what only our server can do:
//
//  - blocklist of numbers
//  - max calls per caller per day (prank / robocall loops)
//  - max tool calls per call (a confused or manipulated agent looping)
//  - monthly minute budget per business, with an owner alert at 80 % and 100 %
//
// When a limit trips, tools answer { ok:false, error:"limit_reached" } with an
// instruction to wrap up politely; the platform's own max-duration then ends it.

import type { BusinessConfig, CallContext, ToolResult } from './types.ts';
import type { JsonStore } from './store.ts';
import type { Messenger } from './messaging.ts';
import { toLocal } from './time.ts';

export const DEFAULT_LIMITS = {
  max_call_seconds: 300, // platform setting: hang up after 5 min
  silence_timeout_seconds: 20, // platform setting: hang up after 20 s of silence
  max_concurrent_calls: 2, // platform setting
  max_calls_per_caller_per_day: 5,
  max_tool_calls_per_call: 20,
  monthly_minutes_budget: 1500,
  max_bookings_per_call: 3, // e.g. a parent booking for two children
  max_messages_per_call: 3, // confirmations sent in one call (stops SMS pumping)
  // Confirmations only go to these country codes (premium/satellite ranges are a classic SMS fraud).
  allowed_country_codes: ['34', '33', '376', '351', '44', '49', '39', '41', '31', '32', '43', '353'] as string[],
  blocklist: [] as string[],
};

/** Is this E.164 number in an allowed country? */
export function phoneAllowed(cfg: BusinessConfig, phone: string): boolean {
  const codes = limitsFor(cfg).allowed_country_codes;
  return codes.some((c) => phone.startsWith(`+${c}`));
}

export type Limits = typeof DEFAULT_LIMITS;

export function limitsFor(cfg: BusinessConfig): Limits {
  return { ...DEFAULT_LIMITS, ...(cfg.limits ?? {}) };
}

/** Checked before every tool call. Returns a ToolResult to send instead, or null to go ahead. */
export function checkToolCall(cfg: BusinessConfig, store: JsonStore, ctx: CallContext, now: Date): ToolResult | null {
  const lim = limitsFor(cfg);
  const phone = ctx.caller_phone;
  if (phone && lim.blocklist.includes(phone)) {
    return { ok: false, error: 'blocked', instruction: 'Politely say you cannot help with this call and end it.' };
  }
  const log = store.data.calls[ctx.call_id];
  if (log && log.events.length >= lim.max_tool_calls_per_call) {
    return { ok: false, error: 'limit_reached', instruction: 'Too many actions in this call. Offer to take a message for the owner and end the call politely.' };
  }
  if (phone) {
    // Count this caller's OTHER calls today, on every tool call (not only the first one).
    const tz = cfg.business.timezone;
    const today = toLocal(now, tz).date;
    const callsToday = Object.values(store.data.calls).filter((c) => c.call_id !== ctx.call_id && c.caller_phone === phone && toLocal(new Date(c.started_at), tz).date === today).length;
    if (callsToday >= lim.max_calls_per_caller_per_day) {
      return { ok: false, error: 'limit_reached', instruction: 'This number has called many times today. Offer to take a short message and end the call.' };
    }
  }
  return null;
}

/** Minutes used this calendar month (from call logs that reported a duration). */
export function minutesThisMonth(store: JsonStore, now: Date, tz: string): number {
  const month = toLocal(now, tz).date.slice(0, 7);
  let seconds = 0;
  for (const c of Object.values(store.data.calls)) {
    if (c.duration_seconds && toLocal(new Date(c.started_at), tz).date.startsWith(month)) seconds += c.duration_seconds;
  }
  return Math.round(seconds / 60);
}

/** Called at the end of each call: alerts the owner once at 80 % and once at 100 % of budget. */
export async function checkBudget(cfg: BusinessConfig, store: JsonStore, messenger: Messenger, now: Date): Promise<{ used: number; budget: number; alert?: string }> {
  const lim = limitsFor(cfg);
  const used = minutesThisMonth(store, now, cfg.business.timezone);
  const month = toLocal(now, cfg.business.timezone).date.slice(0, 7);
  store.data.alerts ??= {};
  let alert: string | undefined;
  for (const level of [100, 80]) {
    const key = `${month}:${level}`;
    if (used >= (lim.monthly_minutes_budget * level) / 100 && !store.data.alerts[key]) {
      store.data.alerts[key] = now.toISOString();
      if (level === 100) store.data.alerts[`${month}:80`] ??= now.toISOString();
      alert = `⚠️ Asistente IA de ${cfg.business.name}: ${used} de ${lim.monthly_minutes_budget} minutos usados este mes (${level} %). Revisa si hay llamadas abusivas o sube el límite.`;
      await messenger.send({ to: cfg.owner.notify_to, channel: cfg.owner.notify_channel, text: alert, kind: 'owner_message' });
      store.save();
      break;
    }
  }
  return { used, budget: lim.monthly_minutes_budget, alert };
}
