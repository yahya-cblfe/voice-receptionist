// Fills prompts/system-prompt.md with one business's config.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, bookingMode, formatPrice, resolveServices, t } from './config.ts';
import type { BusinessConfig, WeekdayKey } from './types.ts';

const LANG_NAMES: Record<string, string> = { es: 'Spanish', ca: 'Catalan', fr: 'French', en: 'English', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', eu: 'Basque', gl: 'Galician', ar: 'Arabic' };
const DAY_NAMES: Record<WeekdayKey, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

function bullets(items: string[], empty = '- (none)'): string {
  return items.length ? items.map((i) => `- ${i}`).join('\n') : empty;
}

export function renderSystemPrompt(cfg: BusinessConfig, template = readFileSync(join(ROOT, 'prompts', 'system-prompt.md'), 'utf8')): string {
  const d = cfg.languages.default;
  const a = cfg.business.address;
  const hours = (Object.keys(DAY_NAMES) as WeekdayKey[]).map((k) => {
    const iv = cfg.hours.regular[k];
    return `  - ${DAY_NAMES[k]}: ${iv.length ? iv.map(([o, c]) => `${o}-${c}`).join(' and ') : 'closed'}`;
  });
  for (const e of cfg.hours.exceptions ?? []) {
    hours.push(`  - ${e.date}${e.note ? ` (${e.note.replace(/\s*\(to confirm\)/i, '')})` : ''}: ${e.intervals.length ? e.intervals.map(([o, c]) => `${o}-${c}`).join(' and ') : 'closed'}`);
  }
  const mode = bookingMode(cfg);
  const services = cfg.services.filter((s) => s.bookable !== false).map((s) => {
    const extra = [s.addon_only ? 'only together with another service' : '', s.notes ?? ''].filter(Boolean).join('; ');
    const price = mode === 'tables' && s.price === 0 ? 'no price to quote' : `${s.price_from ? 'from ' : ''}${formatPrice(s.price, cfg)}`;
    return `id \`${s.id}\`: ${s.name}: ${price}, ${mode === 'tables' ? `table kept ${s.duration_min} min` : `${s.duration_min} min`}${extra ? ` (${extra})` : ''}`;
  });
  const combos = (cfg.combos ?? []).map((c) => {
    const r = resolveServices(cfg, [c.id])!;
    const total = r.services.reduce((x, s) => x + s.price, 0) - c.discount;
    return `id \`${c.id}\`: ${c.name}: ${formatPrice(total, cfg)} (${formatPrice(c.discount, cfg)} off), ${r.services.reduce((x, s) => x + s.duration_min, 0)} min`;
  });
  const br = cfg.booking_rules;
  const rules = [
    `Bookings from ${br.min_notice_min} minutes from now up to ${br.max_days_ahead} days ahead.`,
    br.require_customer_name !== false ? 'Always get the customer name before booking.' : '',
    br.max_active_bookings_per_phone ? `At most ${br.max_active_bookings_per_phone} upcoming bookings per phone number.` : '',
    `Cancellations with less than ${br.cancel_min_notice_hours} h notice are still accepted, but ${cfg.owner.name} is told.`,
    mode === 'appointments' && cfg.staff.length > 1 ? `Staff: ${cfg.staff.map((s) => `${s.name} (id \`${s.id}\`)`).join(', ')}. Only pass staff_id if the caller asks for someone.` : '',
    mode === 'tables' ? `RESTAURANT TABLES: always ask how many people before checking, and pass party_size to check_availability and book_appointment. The server picks the table; never promise a specific table, terrace or window seat. Groups of more than ${cfg.booking_rules.party?.max_online} people are not booked by you: take a message for the manager (name, day, time, people, callback number).` : '',
    mode === 'requests' ? 'REQUESTS ONLY: you cannot confirm bookings on this call. Collect name, dates, number of people and needs, then call take_message with all of it and a callback number. Say the team will confirm by phone or message. Never say it is booked, never quote availability.' : '',
    ...(br.extra_rules ?? []),
  ].filter(Boolean);
  const h = cfg.human_handoff;
  const handoff = h.mode === 'transfer'
    ? `Call \`transfer_to_human\`. If it says transfer is possible, tell the caller you are putting them through and transfer the call. If not, take a message with \`take_message\`.`
    : `Live transfer is not available. Explain that ${cfg.owner.name} is busy with a client and take a message with \`take_message\` (include name, reason, and callback number if different).`;
  const vars: Record<string, string> = {
    business_name: cfg.business.name,
    business_type: cfg.business.type.replace(/_/g, ' '),
    city: a.city,
    description: cfg.business.description ?? '',
    owner_name: cfg.owner.name,
    default_language: LANG_NAMES[d] ?? d,
    other_languages: cfg.languages.supported.filter((l) => l !== d).map((l) => LANG_NAMES[l] ?? l).join(', ') || 'another language',
    languages: cfg.languages.supported.map((l) => LANG_NAMES[l] ?? l).join(', '),
    language_codes: cfg.languages.supported.map((l) => `"${l}"`).join(', '),
    style_notes: cfg.voice.style_notes ?? 'Warm, brief and professional.',
    ai_disclosure: t(disclosureFor(cfg), d, d),
    privacy_short: t(cfg.scripts.privacy_short, d, d),
    address: `${a.street}, ${a.postal_code} ${a.city} (${a.province})${a.directions ? `. ${a.directions}` : ''}`,
    phone: cfg.business.phone,
    timezone: cfg.business.timezone,
    hours: hours.join('\n'),
    payment_methods: cfg.business.payment_methods?.join(', ') || 'unknown (offer to take a message)',
    walk_ins: br.walk_ins ?? 'not specified',
    services: bullets(services),
    combos: combos.length ? `Combos:\n${bullets(combos)}` : '',
    faqs: bullets(cfg.faqs.map((f) => `Q: ${f.q} A: ${f.a}`)),
    max_slots: String(br.max_slots_offered),
    booking_rules: bullets(rules),
    handoff,
    transfer_when: bullets(h.transfer_when),
    never_promise: h.never_promise?.length ? h.never_promise.join('; ') : 'anything not written here',
    closing: t(cfg.scripts.closing, d, d),
  };
  const out = template.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`system-prompt.md uses {{${k}}} but prompt.ts does not fill it`);
    return vars[k];
  });
  return out.replace(/\n{3,}/g, '\n\n');
}

/** What the agent says first: greeting + AI disclosure + recording notice. */
/** The owner's cloned voice is only "live" once consent is signed and the voice exists. */
export function cloneIsLive(cfg: BusinessConfig): boolean {
  return cfg.voice.clone_of_owner && cfg.voice.owner_consent_signed && Boolean(cfg.voice.voice_id);
}

/** Never tell callers it is the owner's voice unless it really is (consent signed, clone set up). */
export function disclosureFor(cfg: BusinessConfig): Record<string, string> {
  if (cfg.voice.clone_of_owner && !cloneIsLive(cfg)) return cfg.scripts.ai_disclosure_generic ?? cfg.scripts.ai_disclosure;
  return cfg.scripts.ai_disclosure;
}

export function firstMessage(cfg: BusinessConfig, lang = cfg.languages.default): string {
  const d = cfg.languages.default;
  return [t(cfg.scripts.greeting, lang, d), t(disclosureFor(cfg), lang, d), t(cfg.scripts.privacy_short, lang, d)].join(' ');
}
