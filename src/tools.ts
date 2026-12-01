// The six tools the voice agent can call. Each one is plain business logic:
// it does not know which voice platform (Vapi, Retell, ElevenLabs) called it.
// Platform adapters in src/platforms/ translate their payloads to `runTool`.

import type { BusinessConfig, Booking, CallContext, ToolResult, Service } from './types.ts';
import type { CalendarAdapter } from './calendar/types.ts';
import type { Messenger } from './messaging.ts';
import type { JsonStore } from './store.ts';
import { newId, recordError } from './store.ts';
import { bookingMode, formatPrice, matchServices, resolveServices, serviceName, t } from './config.ts';
import { freeSlots, pickOffers, inPartOfDay, dayIntervals, exceptionNote, eligibleStaff, totalDuration, type PartOfDay, type Slot } from './availability.ts';
import { checkToolCall, limitsFor, phoneAllowed } from './guard.ts';
import { addDays, localToUtc, parseDate, parsePartOfDay, parseTime, spokenDate, toLocal } from './time.ts';

export interface Deps {
  cfg: BusinessConfig;
  calendar: CalendarAdapter;
  messenger: Messenger;
  store: JsonStore;
  now: () => Date;
}

export const TOOL_NAMES = [
  'check_availability',
  'book_appointment',
  'cancel_or_move_appointment',
  'take_message',
  'transfer_to_human',
  'send_confirmation',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

// ---------- helpers ----------

/** "611 22 33 44", "0034611223344", "+34 611-223-344" -> "+34611223344". */
export function normalizePhone(raw: unknown, defaultCountryCode = '34'): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let s = raw.replace(/[^\d+]/g, '');
  if (!s || /^(anonymous|unknown|private)$/i.test(raw.trim())) return undefined;
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!s.startsWith('+')) {
    if (s.length === 9 && defaultCountryCode === '34') s = `+34${s}`; // 611223344
    else if (s.startsWith(defaultCountryCode) && s.length >= 9 + defaultCountryCode.length) s = `+${s}`; // 34611223344
    else s = `+${defaultCountryCode}${s.replace(/^0/, '')}`;
  }
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : undefined;
}

function lang(args: any, deps: Deps): string {
  const l = typeof args?.language === 'string' ? args.language.slice(0, 2).toLowerCase() : '';
  return deps.cfg.languages.supported.includes(l) ? l : deps.cfg.languages.default;
}

function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return v.split(/\s*,\s*/);
  return [];
}

/** Accepts service ids ("corte"), names or free text ("pelo y barba"). */
function servicesFromArgs(args: any, deps: Deps): { ids: string[]; services: Service[]; discount: number } | { error: ToolResult } {
  const raw = asList(args?.services ?? args?.service_ids ?? args?.service);
  const { cfg } = deps;
  const known = new Set([...cfg.services.map((s) => s.id), ...(cfg.combos ?? []).map((c) => c.id)]);
  let ids = raw.filter((r) => known.has(r));
  const unknown = raw.filter((r) => !known.has(r));
  if (unknown.length) ids = [...ids, ...matchServices(cfg, unknown.join(' , '))];
  ids = [...new Set(ids)];
  const resolved = ids.length ? resolveServices(cfg, ids) : null;
  if (!resolved || resolved.services.length === 0) {
    return { error: { ok: false, error: 'unknown_service', message: 'Ask which service they want.', available_services: serviceMenu(deps) } };
  }
  const notBookable = resolved.services.filter((s) => s.bookable === false);
  if (notBookable.length) return { error: { ok: false, error: 'not_bookable', services: notBookable.map((s) => s.name) } };
  if (resolved.services.every((s) => s.addon_only)) {
    return { error: { ok: false, error: 'addon_only', message: `${resolved.services.map((s) => s.name).join(', ')} is only booked together with another service. Ask what main service they want.` } };
  }
  return { ids, services: resolved.services, discount: resolved.discount };
}

/** Tables mode: reads party_size ("4", 4, "cuatro" is left to the model). */
function partyFromArgs(args: any): number | undefined {
  const n = Number.parseInt(String(args?.party_size ?? args?.people ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Tables mode guard: missing party size or a group too big for the AI. Undefined = fine. */
function partyProblem(deps: Deps, party: number | undefined): ToolResult | undefined {
  if (bookingMode(deps.cfg) !== 'tables') return undefined;
  const rules = deps.cfg.booking_rules.party!;
  if (!party) return { ok: false, error: 'need_party_size', message: 'Ask how many people the table is for, then call again with party_size.' };
  if (party < (rules.min ?? 1)) return { ok: false, error: 'party_too_small', message: `Minimum ${rules.min} people per booking.` };
  if (party > rules.max_online) {
    return { ok: false, error: 'group_too_large', max_online: rules.max_online, message: `Groups of more than ${rules.max_online} are arranged by the manager (menu, deposit). Do not book. Take a message with name, day, time, number of people and callback number (call take_message).` };
  }
  return undefined;
}

/** Requests mode: nothing is booked on the call. */
function requestsOnly(deps: Deps): ToolResult | undefined {
  if (bookingMode(deps.cfg) !== 'requests') return undefined;
  return {
    ok: false,
    error: 'requests_only',
    message: `Bookings are confirmed by the staff of ${deps.cfg.business.name}, not on this call. Collect name, dates, number of people and what they need, then call take_message with all of it and a callback number. Say the team will confirm; never say it is booked.`,
  };
}

function serviceMenu(deps: Deps) {
  const { cfg } = deps;
  return [
    ...cfg.services.filter((s) => s.bookable !== false).map((s) => ({ id: s.id, name: s.name, duration_min: s.duration_min, price: s.price })),
    ...(cfg.combos ?? []).map((c) => ({ id: c.id, name: c.name, combo_of: c.service_ids, discount: c.discount })),
  ];
}

function priceOf(services: Service[], discount: number): number {
  return Math.max(0, services.reduce((s, x) => s + x.price, 0) - discount);
}

function staffName(deps: Deps, id: string): string {
  return deps.cfg.staff.find((s) => s.id === id)?.name ?? id;
}

/** Removes [from, to) from a list of busy blocks, splitting blocks that straddle it. */
export function subtractInterval(blocks: { start: string; end: string }[], from: number, to: number): { start: string; end: string }[] {
  const out: { start: string; end: string }[] = [];
  for (const b of blocks) {
    const s = Date.parse(b.start);
    const e = Date.parse(b.end);
    if (e <= from || s >= to) { out.push(b); continue; }
    if (s < from) out.push({ start: b.start, end: new Date(from).toISOString() });
    if (e > to) out.push({ start: new Date(to).toISOString(), end: b.end });
  }
  return out;
}

async function busyMap(deps: Deps, date: string, services: Service[], staffId?: string, ignore?: Booking, partySize?: number) {
  const tz = deps.cfg.business.timezone;
  const from = localToUtc(date, '00:00', tz);
  const to = localToUtc(addDays(date, 1), '00:00', tz);
  const map = new Map<string, { start: string; end: string }[]>();
  for (const s of eligibleStaff(deps.cfg, services, staffId, partySize)) {
    let blocks = await deps.calendar.busy(s.id, from, to);
    // When moving a booking, its own old time should not block the new one. Cut it out of the busy
    // blocks (Google merges touching busy periods, so an exact-match filter is not enough).
    if (ignore && ignore.staff_id === s.id) blocks = subtractInterval(blocks, Date.parse(ignore.start), Date.parse(ignore.end));
    map.set(s.id, blocks);
  }
  return map;
}

function slotView(slot: Slot, l: string, deps: Deps) {
  return {
    start: `${slot.date}T${slot.time}`,
    time: slot.time,
    spoken: `${spokenDate(slot.date, l)}, ${slot.time}`,
    staff: deps.cfg.staff.length > 1 && bookingMode(deps.cfg) !== 'tables' ? staffName(deps, slot.staff_id) : undefined,
  };
}

function bookingView(b: Booking, deps: Deps, l: string) {
  const local = toLocal(new Date(b.start), deps.cfg.business.timezone);
  const resolved = resolveServices(deps.cfg, b.service_ids);
  return {
    booking_id: b.id,
    status: b.status,
    customer_name: b.customer_name,
    services: (resolved?.services ?? []).map((s) => serviceName(s, l, deps.cfg)).join(' + '),
    date: local.date,
    time: local.time,
    spoken: `${spokenDate(local.date, l)}, ${local.time}`,
    price: bookingMode(deps.cfg) === 'tables' && b.price === 0 ? undefined : formatPrice(b.price, deps.cfg),
    price_value: b.price, // number, for reports
    price_from: (resolved?.services ?? []).some((x) => x.price_from) || undefined, // say "from"
    party_size: b.party_size,
    staff: deps.cfg.staff.length > 1 && bookingMode(deps.cfg) !== 'tables' ? staffName(deps, b.staff_id) : undefined,
    table: bookingMode(deps.cfg) === 'tables' ? staffName(deps, b.staff_id) : undefined,
  };
}

/** Checks the requested local start ("2026-11-16T17:00") is still free. */
async function findExactSlot(deps: Deps, start: string, services: Service[], staffId?: string, ignore?: Booking, partySize?: number): Promise<Slot | { error: ToolResult }> {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(String(start ?? ''));
  if (!m) return { error: { ok: false, error: 'bad_start', message: 'start must be "YYYY-MM-DDTHH:MM" taken from check_availability.' } };
  const [, date, time] = m;
  const busy = await busyMap(deps, date, services, staffId, ignore, partySize);
  const slots = freeSlots({ cfg: deps.cfg, date, services, busy, now: deps.now(), staffId, partySize });
  const slot = slots.find((s) => s.time === time);
  if (!slot) {
    const l = deps.cfg.languages.default;
    return {
      error: {
        ok: false,
        error: 'slot_not_available',
        message: 'That time is not free (taken, closed or too soon). Offer these instead.',
        alternatives: pickOffers(slots, deps.cfg.booking_rules.max_slots_offered, time).map((s) => slotView(s, l, deps)),
      },
    };
  }
  return slot;
}

// ---------- the tools ----------

async function check_availability(args: any, _ctx: CallContext, deps: Deps): Promise<ToolResult> {
  const { cfg } = deps;
  const l = lang(args, deps);
  const ro = requestsOnly(deps);
  if (ro) return ro;
  const svc = servicesFromArgs(args, deps);
  if ('error' in svc) return svc.error;
  const party = partyFromArgs(args);
  const pp = partyProblem(deps, party);
  if (pp) return pp;
  const now = deps.now();
  const today = toLocal(now, cfg.business.timezone).date;
  const requested = args?.date ? parseDate(String(args.date), today) : today;
  if (!requested) return { ok: false, error: 'bad_date', message: 'Could not understand the date. Ask the caller for a day (e.g. "mañana", "el viernes", "el 20").' };
  const preferred = args?.preferred_time ? (/^\d{2}:\d{2}$/.test(args.preferred_time) ? args.preferred_time : parseTime(String(args.preferred_time))) : undefined;
  const part: PartOfDay | undefined = ['morning', 'afternoon', 'evening'].includes(args?.part_of_day) ? args.part_of_day : (args?.preferred_time ? parsePartOfDay(String(args.preferred_time)) : undefined);
  const staffId = typeof args?.staff_id === 'string' && cfg.staff.some((s) => s.id === args.staff_id) ? args.staff_id : undefined;
  const lastDay = addDays(today, cfg.booking_rules.max_days_ahead);

  let status: 'available' | 'closed' | 'full' | 'past' | 'too_far' = 'available';
  if (requested < today) status = 'past';
  else if (requested > lastDay) status = 'too_far';
  else if (dayIntervals(cfg, requested).length === 0) status = 'closed';

  let date = requested < today ? today : requested;
  let offers: Slot[] = [];
  for (let i = 0; i < 14 && date <= lastDay; i++, date = addDays(date, 1)) {
    if (dayIntervals(cfg, date).length === 0) continue;
    const busy = await busyMap(deps, date, svc.services, staffId, undefined, party);
    const slots = freeSlots({ cfg, date, services: svc.services, busy, now, staffId, partySize: party });
    const inPart = part ? slots.filter((s) => inPartOfDay(s.time, part)) : slots;
    if (date === requested && status === 'available' && inPart.length === 0) status = 'full';
    if (slots.length) {
      offers = pickOffers(slots, cfg.booking_rules.max_slots_offered, preferred ?? undefined, part);
      break;
    }
  }
  const price = priceOf(svc.services, svc.discount);
  const tables = bookingMode(cfg) === 'tables';
  return {
    ok: true,
    party_size: tables ? party : undefined,
    requested_date: requested,
    requested_date_spoken: spokenDate(requested, l),
    requested_date_status: status,
    closed_note: status === 'closed' ? exceptionNote(cfg, requested) : undefined,
    services: svc.ids,
    services_spoken: svc.services.map((s) => serviceName(s, l, cfg)).join(' + '),
    duration_min: totalDuration(svc.services),
    price: tables && price === 0 ? undefined : formatPrice(price, cfg),
    discount: svc.discount ? formatPrice(svc.discount, cfg) : undefined,
    price_from: svc.services.some((x) => x.price_from) || undefined,
    slots: offers.map((s) => slotView(s, l, deps)),
    instruction: offers.length
      ? status === 'available'
        ? 'Offer these times (max 3). When the caller picks one, call book_appointment with its exact "start".'
        : `Requested day is ${status}. Say so briefly, then offer these alternatives.`
      : 'No free times in the next two weeks. Offer to take a message for the owner.',
  };
}

async function book_appointment(args: any, ctx: CallContext, deps: Deps): Promise<ToolResult> {
  const { cfg } = deps;
  const l = lang(args, deps);
  const ro = requestsOnly(deps);
  if (ro) return ro;
  const svc = servicesFromArgs(args, deps);
  if ('error' in svc) return svc.error;
  const party = partyFromArgs(args);
  const pp = partyProblem(deps, party);
  if (pp) return pp;
  const name = typeof args?.customer_name === 'string' ? args.customer_name.trim() : '';
  if (cfg.booking_rules.require_customer_name !== false && !name) {
    return { ok: false, error: 'missing_name', message: 'Ask for the customer name first.' };
  }
  const given = normalizePhone(args?.customer_phone);
  if (given && !phoneAllowed(cfg, given)) return { ok: false, error: 'invalid_phone', message: 'That number cannot be used. Ask for a Spanish or European mobile, or book without one.' };
  const phone = given ?? ctx.caller_phone;
  const staffId = typeof args?.staff_id === 'string' && cfg.staff.some((s) => s.id === args.staff_id) ? args.staff_id : undefined;
  const now = deps.now();
  const madeThisCall = (deps.store.data.calls[ctx.call_id]?.events ?? []).filter((e) => e.tool === 'book_appointment' && (e.result as any)?.ok).length;
  if (madeThisCall >= limitsFor(cfg).max_bookings_per_call) {
    return { ok: false, error: 'too_many_bookings', message: 'Maximum bookings for one call reached. Offer to take a message for the owner.' };
  }
  if (phone && cfg.booking_rules.max_active_bookings_per_phone) {
    const existing = await deps.calendar.findByPhone(phone, now);
    if (existing.length >= cfg.booking_rules.max_active_bookings_per_phone) {
      return { ok: false, error: 'too_many_bookings', message: 'This phone already has the maximum number of upcoming bookings. Offer to move one instead.', existing: existing.map((b) => bookingView(b, deps, l)) };
    }
  }
  const slot = await findExactSlot(deps, args?.start, svc.services, staffId, undefined, party);
  if ('error' in slot) return slot.error;
  let id = newId('B');
  for (let i = 0; i < 5 && (await deps.calendar.get(id)); i++) id = newId('B'); // never reuse an id
  const booking: Booking = {
    id,
    business_id: cfg.id,
    staff_id: slot.staff_id,
    service_ids: svc.ids,
    start: slot.start_utc,
    end: slot.end_utc,
    customer_name: name || '(sin nombre)',
    customer_phone: phone,
    language: l,
    price: priceOf(svc.services, svc.discount),
    party_size: bookingMode(cfg) === 'tables' ? party : undefined,
    notes: typeof args?.notes === 'string' ? args.notes.slice(0, 500) : undefined,
    status: 'confirmed',
    created_at: now.toISOString(),
    call_id: ctx.call_id,
  };
  await deps.calendar.create(booking);
  return {
    ok: true,
    ...bookingView(booking, deps, l),
    has_phone_for_confirmation: Boolean(phone),
    instruction: phone
      ? 'Booked. Read back day, time and service, then call send_confirmation with this booking_id.'
      : 'Booked, but the caller number is hidden. Ask for a mobile number if they want a WhatsApp/SMS confirmation, then call send_confirmation with it.',
  };
}

async function cancel_or_move_appointment(args: any, ctx: CallContext, deps: Deps): Promise<ToolResult> {
  const { cfg } = deps;
  const l = lang(args, deps);
  const action = args?.action;
  if (!['cancel', 'move', 'find'].includes(action)) return { ok: false, error: 'bad_action', message: 'action must be cancel, move or find.' };
  const now = deps.now();
  let booking: Booking | undefined;
  if (args?.booking_id) {
    booking = await deps.calendar.get(String(args.booking_id));
    if (booking && booking.status !== 'confirmed') booking = undefined;
  } else {
    const phone = normalizePhone(args?.customer_phone) ?? ctx.caller_phone;
    if (!phone) return { ok: false, error: 'need_identification', message: 'Caller number is hidden. Ask for the phone number used for the booking, or the booking reference.' };
    const found = await deps.calendar.findByPhone(phone, now);
    if (found.length > 1 && action !== 'find') {
      return { ok: false, error: 'multiple_bookings', message: 'Ask which one, then call again with its booking_id.', bookings: found.map((b) => bookingView(b, deps, l)) };
    }
    if (action === 'find') return { ok: true, bookings: found.map((b) => bookingView(b, deps, l)) };
    booking = found[0];
  }
  if (!booking) return { ok: false, error: 'not_found', message: 'No upcoming booking found. Ask for the reference or the number used to book; offer to take a message.' };
  if (action === 'find') return { ok: true, bookings: [bookingView(booking, deps, l)] };

  const hoursLeft = (Date.parse(booking.start) - now.getTime()) / 3_600_000;
  const late = hoursLeft < cfg.booking_rules.cancel_min_notice_hours;

  if (action === 'cancel') {
    const cancelled = await deps.calendar.cancel(booking.id);
    rememberCancelled(cfg.id, { ...(cancelled ?? booking), status: 'cancelled' });
    return { ok: true, action: 'cancelled', late_notice: late, ...bookingView(cancelled ?? booking, deps, l), instruction: 'Confirm the cancellation, then call send_confirmation with this booking_id to send the cancellation notice.' };
  }

  // move
  if (!args?.new_start) {
    return { ok: false, error: 'need_new_time', message: 'Call check_availability for the new day first, then call again with new_start.', current: bookingView(booking, deps, l) };
  }
  const resolved = resolveServices(cfg, booking.service_ids);
  const slot = await findExactSlot(deps, args.new_start, resolved?.services ?? [], undefined, booking, booking.party_size);
  if ('error' in slot) return slot.error;
  const before = bookingView(booking, deps, l);
  const moved = await deps.calendar.move(booking.id, slot.start_utc, slot.end_utc, slot.staff_id);
  return { ok: true, action: 'moved', late_notice: late, previous: before.spoken, ...bookingView(moved!, deps, l), instruction: 'Confirm the new time, then call send_confirmation with this booking_id.' };
}

async function take_message(args: any, ctx: CallContext, deps: Deps): Promise<ToolResult> {
  const { cfg } = deps;
  const text = typeof args?.message === 'string' ? args.message.trim() : '';
  if (!text) return { ok: false, error: 'empty_message', message: 'Ask what message they want to leave.' };
  const callback = normalizePhone(args?.callback_number) ?? ctx.caller_phone;
  const declined = typeof args?.callback_number === 'string' && /^(none|no|ninguno)$/i.test(args.callback_number.trim());
  if (!callback && !declined) {
    // Ask first, so the owner gets ONE complete message instead of two.
    return { ok: false, error: 'need_callback_number', message: 'Caller number is hidden. Ask for a callback number, then call take_message again with callback_number (or "none" if they will not give one).' };
  }
  const msg = {
    id: newId('R'),
    at: deps.now().toISOString(),
    call_id: ctx.call_id,
    caller_name: typeof args?.caller_name === 'string' ? args.caller_name : undefined,
    callback_number: callback,
    message: text.slice(0, 1000),
    urgent: Boolean(args?.urgent),
  };
  deps.store.data.messages.push(msg);
  deps.store.save();
  const es = cfg.owner.language !== 'en';
  const owner = [
    `${msg.urgent ? '🔴 ' : ''}${es ? 'Recado de' : 'Message from'} ${msg.caller_name ?? (es ? 'cliente' : 'caller')} (${callback ?? (es ? 'número oculto' : 'hidden number')}):`,
    `"${msg.message}"`,
  ].join('\n');
  const sent = await deps.messenger.send({ to: cfg.owner.notify_to, channel: cfg.owner.notify_channel, text: owner, kind: 'owner_message' });
  return {
    ok: true,
    message_id: msg.id,
    owner_notified: sent.ok,
    has_callback_number: Boolean(callback),
    instruction: `Tell the caller the message will reach ${cfg.owner.name}. Do not promise a callback time.`,
  };
}

function withinHours(intervals: [string, string][], time: string): boolean {
  return intervals.some(([a, b]) => time >= a && time < b);
}

async function transfer_to_human(args: any, _ctx: CallContext, deps: Deps): Promise<ToolResult> {
  const { cfg } = deps;
  const h = cfg.human_handoff;
  const reason = typeof args?.reason === 'string' ? args.reason : 'caller asked for a person';
  if (h.mode === 'message_only' || !h.transfer_number) {
    return { ok: true, transfer: false, reason, fallback: 'take_message', instruction: `Live transfer is off for this business. Say ${cfg.owner.name} is busy right now and offer to take a message (call take_message).` };
  }
  const local = toLocal(deps.now(), cfg.business.timezone);
  const hours = h.transfer_hours?.[local.weekday] ?? (cfg.hours.exceptions?.find((e) => e.date === local.date)?.intervals ?? cfg.hours.regular[local.weekday]);
  if (!withinHours(hours, local.time)) {
    return { ok: true, transfer: false, reason, fallback: 'take_message', instruction: 'Outside the hours when someone can pick up. Offer to take a message.' };
  }
  return { ok: true, transfer: true, reason, transfer_number: h.transfer_number, instruction: 'Tell the caller you are putting them through, then use the platform transfer action to this number. If nobody answers, take a message.' };
}

async function send_confirmation(args: any, ctx: CallContext, deps: Deps): Promise<ToolResult> {
  const { cfg } = deps;
  const id = args?.booking_id ? String(args.booking_id) : '';
  const booking = id ? ((await deps.calendar.get(id)) ?? recentlyCancelled(cfg.id, id)) : undefined;
  // Only bookings this call made or touched, or that belong to the caller's own number:
  // nobody can trigger messages (or read details) about other customers' bookings.
  if (!booking || !belongsToCall(deps, ctx, booking)) return { ok: false, error: 'not_found', message: 'Unknown booking_id. Use the id returned by book_appointment.' };
  const sentThisCall = (deps.store.data.calls[ctx.call_id]?.events ?? []).filter((e) => e.tool === 'send_confirmation' && (e.result as any)?.ok).length;
  if (sentThisCall >= limitsFor(cfg).max_messages_per_call) return { ok: false, error: 'limit_reached', instruction: 'No more messages can be sent in this call.' };
  const given = normalizePhone(args?.phone);
  if (given && !phoneAllowed(cfg, given)) return { ok: false, error: 'invalid_phone', message: 'Confirmations can only go to a Spanish or European mobile.' };
  const to = given ?? booking.customer_phone ?? ctx.caller_phone;
  if (!to) return { ok: false, error: 'need_phone_number', message: 'Caller number is hidden. Ask for a mobile number for the confirmation, then call send_confirmation again with phone.' };
  const requested = args?.channel === 'sms' || args?.channel === 'whatsapp' ? args.channel : undefined;
  const channel = requested ?? cfg.telephony.confirmation_channel ?? 'sms';
  if (channel === 'none') return { ok: false, error: 'confirmations_disabled' };
  const l = booking.language ?? lang(args, deps);
  const v = bookingView(booking, deps, l);
  const a = cfg.business.address;
  const fields: Record<string, string> = {
    name: booking.customer_name, services: v.services, date: spokenDate(v.date, l), time: v.time, price: v.price ?? '',
    business: cfg.business.name, address: `${a.street}, ${a.postal_code} ${a.city}`, booking_id: booking.id,
    party: booking.party_size ? String(booking.party_size) : '',
  };
  const cancelled = booking.status === 'cancelled';
  const template = cancelled ? (cfg.scripts.cancellation_message ?? cfg.scripts.confirmation_message) : cfg.scripts.confirmation_message;
  const text = t(template, l, cfg.languages.default).replace(/\{(\w+)\}/g, (_, k) => fields[k] ?? `{${k}}`);
  const sent = await deps.messenger.send({
    to, channel, text, kind: cancelled ? 'cancellation' : 'confirmation',
    templateVars: [fields.name, fields.services, fields.date, fields.time, fields.price ?? ''],
  });
  return sent.ok
    ? { ok: true, channel, to_last_digits: to.slice(-3), instruction: `Tell the caller a ${channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} is on its way to the number ending in ${to.slice(-3)}.` }
    : { ok: false, error: 'send_failed', detail: sent.error, instruction: 'Say the booking is saved but the message could not be sent.' };
}

// Cancelled bookings may disappear from the calendar (Google deletes the event), but the
// cancellation notice is sent right after: keep them here for an hour.
const cancelledCache = new Map<string, { booking: Booking; until: number }>();
function rememberCancelled(businessId: string, b: Booking): void {
  const now = Date.now();
  for (const [k, v] of cancelledCache) if (v.until < now) cancelledCache.delete(k);
  cancelledCache.set(`${businessId}:${b.id.toUpperCase()}`, { booking: b, until: now + 3_600_000 });
}
function recentlyCancelled(businessId: string, id: string): Booking | undefined {
  const hit = cancelledCache.get(`${businessId}:${id.toUpperCase()}`);
  return hit && hit.until > Date.now() ? hit.booking : undefined;
}

function belongsToCall(deps: Deps, ctx: CallContext, b: Booking): boolean {
  if (b.call_id && b.call_id === ctx.call_id) return true;
  if (ctx.caller_phone && b.customer_phone === ctx.caller_phone) return true;
  const events = deps.store.data.calls[ctx.call_id]?.events ?? [];
  return events.some((e) => {
    const r = e.result as any;
    return r?.booking_id?.toUpperCase?.() === b.id.toUpperCase() || r?.bookings?.some?.((x: any) => x.booking_id === b.id);
  });
}

// book and move change the calendar: run them one at a time per business, so two calls
// can never grab the same slot between "is it free?" and "create".
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  locks.set(key, run.catch(() => undefined));
  return run;
}

const HANDLERS: Record<ToolName, (args: any, ctx: CallContext, deps: Deps) => Promise<ToolResult>> = {
  check_availability,
  book_appointment,
  cancel_or_move_appointment,
  take_message,
  transfer_to_human,
  send_confirmation,
};

/**
 * With call forwarding, some operators pass the SHOP's number (not the customer's) as the
 * caller ID. Treat the business's own numbers as "hidden", so the agent asks for the
 * customer's mobile instead of filing every booking under the owner's phone.
 */
export function realCaller(cfg: BusinessConfig, phone: string | undefined): string | undefined {
  if (!phone) return undefined;
  const own = [cfg.business.phone, cfg.business.whatsapp, cfg.owner.notify_to, cfg.telephony.ai_number, cfg.human_handoff.transfer_number];
  return own.includes(phone) ? undefined : phone;
}

/** Runs a tool, never throws (errors become { ok:false }), and logs it on the call. */
export async function runTool(name: string, args: unknown, rawCtx: CallContext, deps: Deps): Promise<ToolResult> {
  const ctx: CallContext = { ...rawCtx, caller_phone: realCaller(deps.cfg, rawCtx.caller_phone) };
  const handler = HANDLERS[name as ToolName];
  let result: ToolResult;
  const blocked = checkToolCall(deps.cfg, deps.store, ctx, deps.now());
  if (blocked) result = blocked;
  else if (!handler) result = { ok: false, error: 'unknown_tool', message: `No tool named ${name}` };
  else {
    try {
      const writes = name === 'book_appointment' || name === 'cancel_or_move_appointment';
      result = writes ? await withLock(deps.cfg.id, () => handler(args ?? {}, ctx, deps)) : await handler(args ?? {}, ctx, deps);
    } catch (e) {
      console.error(`[tool ${name}]`, e);
      recordError(deps.store, `tool ${name}`, e, deps.now());
      result = { ok: false, error: 'internal_error', message: 'Something went wrong. Apologise and offer to take a message.' };
    }
  }
  const log = deps.store.callLog(ctx.call_id, ctx.platform, ctx.caller_phone, deps.now());
  log.events.push({ at: deps.now().toISOString(), tool: name, args, result });
  deps.store.save();
  return JSON.parse(JSON.stringify(result)); // drops undefined fields
}
