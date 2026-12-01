// Loads and checks business config files from businesses/<id>.json.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { validate } from './validate.ts';
import type { BusinessConfig, Combo, Service } from './types.ts';

export const ROOT = join(import.meta.dirname, '..');
export const BUSINESSES_DIR = process.env.BUSINESSES_DIR ?? join(ROOT, 'businesses');
const SCHEMA = JSON.parse(readFileSync(join(ROOT, 'config', 'business.schema.json'), 'utf8'));

export class ConfigError extends Error {
  problems: string[];
  constructor(file: string, problems: string[]) {
    super(`${file} has ${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
    this.problems = problems;
  }
}

/** Schema check + the cross-field checks a JSON Schema cannot express. */
export function checkConfig(cfg: any): string[] {
  const problems = validate(SCHEMA, cfg);
  if (problems.length) return problems;
  const c = cfg as BusinessConfig;
  const serviceIds = new Set(c.services.map((s) => s.id));
  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const d of dupes(c.services.map((s) => s.id))) problems.push(`services: duplicate id "${d}"`);
  for (const d of dupes(c.staff.map((s) => s.id))) problems.push(`staff: duplicate id "${d}"`);
  for (const combo of c.combos ?? []) {
    if (serviceIds.has(combo.id)) problems.push(`combos.${combo.id}: id clashes with a service id`);
    for (const id of combo.service_ids) if (!serviceIds.has(id)) problems.push(`combos.${combo.id}: unknown service "${id}"`);
  }
  for (const st of c.staff) for (const id of st.service_ids ?? []) if (!serviceIds.has(id)) problems.push(`staff.${st.id}: unknown service "${id}"`);
  if (!c.languages.supported.includes(c.languages.default)) problems.push('languages.default must be in languages.supported');
  for (const [key, text] of Object.entries(c.scripts)) {
    if (text && !text[c.languages.default]) problems.push(`scripts.${key}: missing text for default language "${c.languages.default}"`);
  }
  const allDays = [...Object.entries(c.hours.regular), ...(c.hours.exceptions ?? []).map((e) => [e.date, e.intervals] as const)];
  for (const [day, intervals] of allDays) {
    for (const [a, b] of intervals) if (a >= b) problems.push(`hours ${day}: "${a}" must be before "${b}"`);
  }
  if (c.voice.clone_of_owner && !c.scripts.ai_disclosure_generic?.[c.languages.default]) {
    problems.push('scripts.ai_disclosure_generic is required when voice.clone_of_owner is true (used until the clone is live, so callers are never told it is the owner\'s voice when it is not)');
  }
  const mode = bookingMode(c);
  if (mode === 'tables') {
    for (const st of c.staff) if (!st.seats) problems.push(`staff.${st.id}: "seats" is required in tables mode (each staff entry is a table)`);
    if (!c.booking_rules.party) problems.push('booking_rules.party is required in tables mode (at least { "max_online": N })');
    const biggest = Math.max(0, ...c.staff.map((s) => s.seats ?? 0));
    if (c.booking_rules.party && c.booking_rules.party.max_online > biggest) problems.push(`booking_rules.party.max_online (${c.booking_rules.party.max_online}) is bigger than the biggest table (${biggest} seats)`);
    for (const st of c.staff) if (st.min_party && st.seats && st.min_party > st.seats) problems.push(`staff.${st.id}: min_party is bigger than seats`);
  } else if (c.booking_rules.party) {
    problems.push('booking_rules.party only applies to tables mode');
  }
  if (c.human_handoff.mode === 'transfer' && !c.human_handoff.transfer_number) {
    problems.push('human_handoff.transfer_number is required when mode is "transfer"');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: c.business.timezone });
  } catch {
    problems.push(`business.timezone "${c.business.timezone}" is not a valid IANA time zone`);
  }
  return problems;
}

/** Things that are fine for a demo but must be fixed before real callers hear it. */
export function goLiveProblems(c: BusinessConfig): string[] {
  const p: string[] = [];
  for (const item of c.status.to_confirm) p.push(`To confirm: ${item}`);
  if (c.voice.clone_of_owner && !c.voice.owner_consent_signed) p.push('Voice clone: owner consent not signed (legal/01-consentimiento-clonacion-voz.md)');
  if (!c.telephony.ai_number) p.push('telephony.ai_number is empty (no number bought yet)');
  if (c.voice.clone_of_owner && !c.voice.voice_id) p.push('voice.voice_id is empty (clone not created yet)');
  const json = JSON.stringify(c);
  if (json.includes('TODO')) p.push('Some fields still contain "TODO"');
  for (const f of c.faqs) if (f.confirmed === false) p.push(`FAQ not confirmed: "${f.q}"`);
  if (!c.privacy.privacy_url.startsWith('https://')) p.push('privacy.privacy_url must be a real https:// page');
  const llm = c.voice.llm_model;
  if (llm && RETIRED_LLMS[llm]) p.push(`voice.llm_model "${llm}" is retired or being retired (${RETIRED_LLMS[llm]}). Remove it to use the default, or pick a current model.`);
  if (c.languages.supported.includes('ca') && c.voice.platform === 'elevenlabs' && c.voice.tts_model && !CATALAN_TTS_MODELS.includes(c.voice.tts_model)) {
    p.push(`Catalan is supported but voice.tts_model "${c.voice.tts_model}" does not list Catalan in the ElevenLabs docs (use ${CATALAN_TTS_MODELS.join(' or ')}, or remove it: the export pins one)`);
  }
  return p;
}

/**
 * LLM ids we must not pin any more. Checked against public docs on 2026-11-25
 * (docs/providers-and-pricing.md). `npm run check` lists them as go-live problems.
 */
export const RETIRED_LLMS: Record<string, string> = {
  'gemini-2.5-flash': 'ElevenLabs removes it 30 Nov 2026; Google retires it 1 Dec 2026',
  'gemini-2.5-flash-lite': 'ElevenLabs removes it 30 Nov 2026',
  'claude-sonnet-4-5': 'Anthropic retires it 30 Nov 2026; use claude-sonnet-5-5',
  'claude-sonnet-4-5@20250929': 'Anthropic retires it 30 Nov 2026; use claude-sonnet-5-5',
  'claude-sonnet-4-5-20250929': 'Anthropic retires it 30 Nov 2026; use claude-sonnet-5-5',
  'gemini-2.0-flash': 'retired by Google',
  'gemini-2.0-flash-lite': 'retired by Google',
  'gemini-1.5-flash': 'retired by Google',
};

/** ElevenLabs TTS models whose docs list Catalan and that Agents accept (2026-11-25). */
export const CATALAN_TTS_MODELS = ['eleven_v3_conversational'];

export function bookingMode(c: BusinessConfig): 'appointments' | 'tables' | 'requests' {
  return c.booking_rules.mode ?? 'appointments';
}

export function loadBusiness(id: string): BusinessConfig {
  const file = join(BUSINESSES_DIR, `${id}.json`);
  if (!existsSync(file)) throw new Error(`No config for "${id}". Expected ${file}. Available: ${listBusinesses().join(', ') || '(none)'}`);
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ConfigError(file, [`not valid JSON: ${(e as Error).message}`]);
  }
  const problems = checkConfig(raw);
  if (problems.length) throw new ConfigError(file, problems);
  if (raw.id !== id) throw new ConfigError(file, [`"id" is "${raw.id}" but the file is named ${id}.json`]);
  return raw as BusinessConfig;
}

export function listBusinesses(): string[] {
  if (!existsSync(BUSINESSES_DIR)) return [];
  return readdirSync(BUSINESSES_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => f.replace(/\.json$/, ''));
}

// ---------- small lookups used everywhere ----------

export function t(text: Record<string, string> | undefined, lang: string, fallback: string): string {
  if (!text) return '';
  return text[lang] ?? text[fallback] ?? Object.values(text)[0] ?? '';
}

export function serviceName(s: Service | Combo, lang: string, cfg: BusinessConfig): string {
  if (lang === cfg.languages.default) return s.name;
  return s.translations?.[lang] ?? s.name;
}

/** Expands combo ids into their services. Returns null if an id is unknown. */
export function resolveServices(cfg: BusinessConfig, ids: string[]): { services: Service[]; combo?: Combo; discount: number } | null {
  const services: Service[] = [];
  let discount = 0;
  let combo: Combo | undefined;
  for (const id of ids) {
    const c = cfg.combos?.find((x) => x.id === id);
    if (c) {
      combo = c;
      discount += c.discount;
      for (const sid of c.service_ids) services.push(cfg.services.find((s) => s.id === sid)!);
      continue;
    }
    const s = cfg.services.find((x) => x.id === id);
    if (!s) return null;
    services.push(s);
  }
  // If the caller asked for the parts of a combo separately, still apply the combo discount.
  if (!combo) {
    for (const c of cfg.combos ?? []) {
      if (c.service_ids.every((sid) => services.some((s) => s.id === sid))) {
        combo = c;
        discount += c.discount;
        break;
      }
    }
  }
  return { services, combo, discount };
}

/** Finds services/combos mentioned in free text ("corte y barba" -> combo). */
export function matchServices(cfg: BusinessConfig, text: string): string[] {
  const norm = normalize(text);
  const hits: { id: string; pos: number; len: number }[] = [];
  const candidates: { id: string; words: string[] }[] = [
    ...(cfg.combos ?? []).map((c) => ({ id: c.id, words: [c.name, ...Object.values(c.translations ?? {}), ...(c.aliases ?? [])] })),
    ...cfg.services.map((s) => ({ id: s.id, words: [s.name, ...Object.values(s.translations ?? {}), ...(s.aliases ?? [])] })),
  ];
  for (const cand of candidates) {
    let best: { pos: number; len: number } | undefined;
    for (const w of cand.words) {
      const nw = normalize(w);
      if (!nw) continue;
      const re = new RegExp(`(^|[^a-z0-9])${nw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
      const m = re.exec(norm);
      if (m && (!best || nw.length > best.len)) best = { pos: m.index, len: nw.length };
    }
    if (best) hits.push({ id: cand.id, ...best });
  }
  // Longest match wins where matches overlap ("corte y barba" beats "corte" and "barba").
  hits.sort((a, b) => b.len - a.len);
  const chosen: typeof hits = [];
  for (const h of hits) {
    const overlaps = chosen.some((c) => h.pos < c.pos + c.len && c.pos < h.pos + h.len);
    if (!overlaps) chosen.push(h);
  }
  // A combo already covers its parts.
  const comboParts = new Set(chosen.flatMap((h) => cfg.combos?.find((c) => c.id === h.id)?.service_ids ?? []));
  return chosen.filter((h) => !comboParts.has(h.id)).sort((a, b) => a.pos - b.pos).map((h) => h.id);
}

export function normalize(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[·']/g, ' ').replace(/\s+/g, ' ').trim();
}

export function formatPrice(amount: number, cfg: BusinessConfig): string {
  const n = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace('.', ',');
  const sym = { EUR: '€', USD: '$', GBP: '£', CHF: 'CHF ' }[cfg.business.currency] ?? '';
  return cfg.business.currency === 'EUR' ? `${n} €` : `${sym}${n}`;
}
