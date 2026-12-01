// A one-page dashboard for the business OWNER: today's bookings, the next
// 7 days, recent messages and this month's usage. Plain HTML string with
// inline CSS (no scripts, fonts or images), so it can be served as-is.
//
// Privacy: customer phone numbers are never shown in full (last 3 digits
// only). Every value that comes from callers or config is HTML-escaped,
// because a caller can say anything (e.g. "<script>") and it ends up here.

import type { Deps } from './tools.ts';
import type { Booking, BusinessConfig } from './types.ts';
import type { TakenMessage } from './store.ts';
import { formatPrice, serviceName } from './config.ts';
import { limitsFor, minutesThisMonth } from './guard.ts';
import { addDays, localToUtc, spokenDate, toLocal } from './time.ts';

const L = {
  es: {
    lang: 'es', assistant: 'Asistente IA', generated: 'Actualizado', today: 'Hoy', next7: 'Próximos 7 días',
    messages: 'Recados recientes', month: 'Este mes', noBookings: 'Sin citas.', noMessages: 'Sin recados.',
    calls: 'Llamadas', minutes: 'Minutos usados', aiBookings: 'Citas hechas por el asistente', cancellations: 'Anulaciones',
    ref: 'Ref.', phone: 'Tel.', hidden: 'oculto', urgent: 'URGENTE', callback: 'Devolver llamada a', caller: 'Cliente',
    toConfirm: 'Datos por confirmar', with: 'con', notes: 'Nota', of: 'de', bookingsWord: (n: number) => (n === 1 ? '1 cita' : `${n} citas`),
    stage: { draft: 'Borrador (no está en marcha)', pilot: 'Piloto', live: 'En marcha' } as Record<string, string>,
    mock: 'Modo prueba: calendario simulado',
  },
  ca: {
    lang: 'ca', assistant: 'Assistent IA', generated: 'Actualitzat', today: 'Avui', next7: 'Propers 7 dies',
    messages: 'Encàrrecs recents', month: 'Aquest mes', noBookings: 'Sense reserves.', noMessages: 'Sense encàrrecs.',
    calls: 'Trucades', minutes: 'Minuts utilitzats', aiBookings: "Reserves fetes per l'assistent", cancellations: 'Anul·lacions',
    ref: 'Ref.', phone: 'Tel.', hidden: 'ocult', urgent: 'URGENT', callback: 'Tornar la trucada a', caller: 'Client',
    toConfirm: 'Dades per confirmar', with: 'amb', notes: 'Nota', of: 'de', bookingsWord: (n: number) => (n === 1 ? '1 reserva' : `${n} reserves`),
    stage: { draft: 'Esborrany (no està en marxa)', pilot: 'Pilot', live: 'En marxa' } as Record<string, string>,
    mock: 'Mode de prova: calendari simulat',
  },
  en: {
    lang: 'en', assistant: 'AI assistant', generated: 'Updated', today: 'Today', next7: 'Next 7 days',
    messages: 'Recent messages', month: 'This month', noBookings: 'No bookings.', noMessages: 'No messages.',
    calls: 'Calls', minutes: 'Minutes used', aiBookings: 'Bookings made by the assistant', cancellations: 'Cancellations',
    ref: 'Ref.', phone: 'Tel.', hidden: 'hidden', urgent: 'URGENT', callback: 'Call back', caller: 'Caller',
    toConfirm: 'Details to confirm', with: 'with', notes: 'Note', of: 'of', bookingsWord: (n: number) => (n === 1 ? '1 booking' : `${n} bookings`),
    stage: { draft: 'Draft (not live)', pilot: 'Pilot', live: 'Live' } as Record<string, string>,
    mock: 'Test mode: simulated calendar',
  },
};
type Dict = typeof L.es;

/** HTML-escapes anything (text and attribute values). */
export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The owner needs the full number to call someone back, so messages show it as a tap-to-call link.
 * Only E.164 numbers (+ and digits) are allowed through, so nothing else can end up in the href.
 */
function callbackLink(phone: string | undefined, s: Dict): string {
  if (!phone || !/^\+[1-9]\d{6,14}$/.test(phone)) return s.hidden;
  return `<a href="tel:${phone}">${esc(phone)}</a>`;
}

/** "+34611223344" -> "•••344". Bookings only show the end of the number. */
function lastDigits(phone: string | undefined, s: Dict): string {
  const d = (phone ?? '').replace(/\D/g, '');
  return d.length >= 3 ? `•••${d.slice(-3)}` : s.hidden;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function servicesLabel(b: Booking, cfg: BusinessConfig, lang: string): string {
  return b.service_ids
    .map((id) => {
      const item = cfg.combos?.find((c) => c.id === id) ?? cfg.services.find((x) => x.id === id);
      return item ? serviceName(item, lang, cfg) : id;
    })
    .join(' + ');
}

function bookingItem(b: Booking, cfg: BusinessConfig, s: Dict): string {
  const tz = cfg.business.timezone;
  const time = toLocal(new Date(b.start), tz).time;
  const staff = cfg.staff.length > 1 ? cfg.staff.find((x) => x.id === b.staff_id)?.name ?? b.staff_id : '';
  const tables = cfg.booking_rules.mode === 'tables';
  const people = b.party_size ? `${b.party_size} pers.` : '';
  const meta = [
    people ? `<strong>${esc(people)}</strong>` : '',
    staff ? `${tables ? '' : `${s.with} `}${esc(staff)}` : '',
    `${s.ref} <code>${esc(b.id)}</code>`,
    `${s.phone} ${esc(lastDigits(b.customer_phone, s))}`,
  ].filter(Boolean).join(' · ');
  return `<li class="booking">
  <div class="time">${esc(time)}</div>
  <div class="body">
    <div class="line"><strong>${esc(b.customer_name)}</strong><span class="price">${tables && b.price === 0 ? '' : esc(formatPrice(b.price, cfg))}</span></div>
    <div class="svc">${esc(servicesLabel(b, cfg, s.lang))}</div>
    <div class="meta">${meta}</div>${b.notes ? `\n    <div class="note">${s.notes}: ${esc(b.notes)}</div>` : ''}
  </div>
</li>`;
}

function bookingList(list: Booking[], cfg: BusinessConfig, s: Dict): string {
  return list.length ? `<ul class="list">${list.map((b) => bookingItem(b, cfg, s)).join('\n')}</ul>` : `<p class="empty">${s.noBookings}</p>`;
}

function messageItem(m: TakenMessage, cfg: BusinessConfig, s: Dict): string {
  const l = toLocal(new Date(m.at), cfg.business.timezone);
  const when = `${l.date.slice(8, 10)}/${l.date.slice(5, 7)} ${l.time}`;
  return `<li class="msg${m.urgent ? ' urgent' : ''}">
  <div class="line"><strong>${esc(m.caller_name || s.caller)}</strong>${m.urgent ? ` <span class="badge">${s.urgent}</span>` : ''}<span class="when">${esc(when)}</span></div>
  <p class="text">${esc(m.message)}</p>
  <div class="meta">${s.callback}: ${callbackLink(m.callback_number, s)}</div>
</li>`;
}

export async function renderDashboard(deps: Deps, now: Date = deps.now()): Promise<string> {
  const { cfg, store } = deps;
  const s: Dict = cfg.owner.language === 'en' ? L.en : cfg.owner.language === 'ca' ? L.ca : L.es;
  const tz = cfg.business.timezone;
  const local = toLocal(now, tz);
  const today = local.date;

  // Bookings: today, and the following 7 days grouped by local date.
  const todays = await deps.calendar.list(localToUtc(today, '00:00', tz), localToUtc(addDays(today, 1), '00:00', tz));
  const upcoming = await deps.calendar.list(localToUtc(addDays(today, 1), '00:00', tz), localToUtc(addDays(today, 8), '00:00', tz));
  const byDay = new Map<string, Booking[]>();
  for (let i = 1; i <= 7; i++) byDay.set(addDays(today, i), []);
  for (const b of upcoming) byDay.get(toLocal(new Date(b.start), tz).date)?.push(b);

  // Messages: newest 20.
  const messages = [...store.data.messages].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20);

  // This month, from call logs (works with any calendar backend).
  const month = today.slice(0, 7);
  const inMonth = (iso: string) => toLocal(new Date(iso), tz).date.startsWith(month);
  const calls = Object.values(store.data.calls).filter((c) => inMonth(c.started_at));
  let aiBookings = 0;
  let cancellations = 0;
  for (const c of Object.values(store.data.calls)) {
    for (const ev of c.events) {
      if (!inMonth(ev.at)) continue;
      const r = ev.result as any;
      if (ev.tool === 'book_appointment' && r?.ok) aiBookings++;
      if (ev.tool === 'cancel_or_move_appointment' && r?.ok && r.action === 'cancelled') cancellations++;
    }
  }
  const used = minutesThisMonth(store, now, tz);
  const budget = limitsFor(cfg).monthly_minutes_budget;
  const pct = budget > 0 ? Math.min(100, Math.round((used / budget) * 100)) : 0;
  const barClass = pct >= 100 ? 'full' : pct >= 80 ? 'high' : '';

  const modeNote = [s.stage[cfg.status.stage] ?? cfg.status.stage, deps.calendar.name === 'mock' ? s.mock : ''].filter(Boolean).join(' · ');
  const generated = `${local.date.slice(8, 10)}/${local.date.slice(5, 7)}/${local.date.slice(0, 4)} ${local.time}`;
  const toConfirm = cfg.status.to_confirm ?? [];

  const days = [...byDay.entries()].map(([date, list]) => `<div class="day${list.length ? '' : ' none'}" data-date="${esc(date)}" data-count="${list.length}">
  <h3>${esc(cap(spokenDate(date, s.lang)))} <span class="count">${esc(s.bookingsWord(list.length))}</span></h3>
  ${list.length ? bookingList(list, cfg, s) : ''}
</div>`).join('\n');

  return `<!doctype html>
<html lang="${s.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${esc(cfg.business.name)} · ${s.assistant}</title>
<style>
:root {
  --bg: #f7f5f0; --card: #ffffff; --text: #1a1a1a; --muted: #6b6760; --line: #e6e1d6;
  --accent: #b08a2e; --accent-soft: #f3ead2; --warn-bg: #fff6d6; --warn-line: #e8cf6a; --warn-text: #5c4a00;
  --urgent: #b42318; --urgent-soft: #fde8e6; --bar: #e9e4d8;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111111; --card: #1b1b1b; --text: #f2efe8; --muted: #a39e94; --line: #2e2c28;
    --accent: #d9b45a; --accent-soft: #2c2616; --warn-bg: #2d2610; --warn-line: #6b5a1c; --warn-text: #f1dc93;
    --urgent: #ff8a80; --urgent-soft: #3a1714; --bar: #2a2824;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 720px; margin: 0 auto; padding: 20px 16px 48px; }
header { border-bottom: 2px solid var(--accent); padding-bottom: 12px; margin-bottom: 20px; }
header h1 { margin: 0; font-size: 1.5rem; line-height: 1.2; }
header .sub { color: var(--accent); font-weight: 600; font-size: .9rem; letter-spacing: .04em; text-transform: uppercase; }
header .meta { color: var(--muted); font-size: .85rem; margin-top: 4px; }
section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; margin-bottom: 16px; }
h2 { margin: 0 0 12px; font-size: 1.1rem; display: flex; align-items: baseline; gap: 8px; }
h2 .count, h3 .count { color: var(--muted); font-weight: 400; font-size: .9rem; }
h3 { margin: 12px 0 6px; font-size: .95rem; }
.day:first-of-type h3 { margin-top: 0; }
.day.none h3 { color: var(--muted); font-weight: 500; }
.list { list-style: none; margin: 0; padding: 0; }
.booking { display: flex; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.booking:first-child { border-top: 0; }
.time { font-weight: 700; font-variant-numeric: tabular-nums; color: var(--accent); min-width: 3.2em; }
.body { flex: 1; min-width: 0; }
.line { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.price, .when { margin-left: auto; color: var(--muted); font-variant-numeric: tabular-nums; }
.svc { font-size: .95rem; }
.meta, .note { color: var(--muted); font-size: .85rem; overflow-wrap: anywhere; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85em; background: var(--accent-soft); padding: 0 4px; border-radius: 4px; }
.empty { color: var(--muted); margin: 0; }
.msg { padding: 10px 0; border-top: 1px solid var(--line); }
.msg:first-child { border-top: 0; }
.msg .text { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.urgent { border-left: 3px solid var(--urgent); padding-left: 10px; }
.badge { background: var(--urgent-soft); color: var(--urgent); font-size: .7rem; font-weight: 700; padding: 1px 6px; border-radius: 999px; letter-spacing: .04em; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-bottom: 12px; }
.stat .n { font-size: 1.6rem; font-weight: 700; font-variant-numeric: tabular-nums; }
.stat .k { color: var(--muted); font-size: .85rem; }
.bar { height: 10px; background: var(--bar); border-radius: 999px; overflow: hidden; }
.bar > span { display: block; height: 100%; background: var(--accent); }
.bar.high > span { background: #d98a1c; }
.bar.full > span { background: var(--urgent); }
.barlabel { display: flex; justify-content: space-between; font-size: .85rem; color: var(--muted); margin-bottom: 4px; }
.warn { background: var(--warn-bg); border: 1px solid var(--warn-line); color: var(--warn-text); border-radius: 10px; padding: 10px 14px; margin-bottom: 16px; font-size: .9rem; }
.warn ul { margin: 6px 0 0; padding-left: 18px; }
</style>
</head>
<body>
<main>
<header>
  <div class="sub">${s.assistant}</div>
  <h1>${esc(cfg.business.name)}</h1>
  <div class="meta">${esc(modeNote)}</div>
  <div class="meta">${s.generated}: ${esc(generated)}</div>
</header>
${toConfirm.length ? `<div class="warn"><strong>${s.toConfirm}: ${toConfirm.length}</strong><ul>${toConfirm.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>\n` : ''}<section id="today" data-count="${todays.length}">
  <h2>${s.today} <span class="count">${esc(cap(spokenDate(today, s.lang)))} · ${esc(s.bookingsWord(todays.length))}</span></h2>
  ${bookingList(todays, cfg, s)}
</section>
<section id="next7" data-count="${upcoming.length}">
  <h2>${s.next7} <span class="count">${esc(s.bookingsWord(upcoming.length))}</span></h2>
  ${days}
</section>
<section id="messages" data-count="${messages.length}">
  <h2>${s.messages} <span class="count">${messages.length}</span></h2>
  ${messages.length ? `<ul class="list">${messages.map((m) => messageItem(m, cfg, s)).join('\n')}</ul>` : `<p class="empty">${s.noMessages}</p>`}
</section>
<section id="month">
  <h2>${s.month}</h2>
  <div class="stats">
    <div class="stat"><div class="n">${calls.length}</div><div class="k">${s.calls}</div></div>
    <div class="stat"><div class="n">${aiBookings}</div><div class="k">${s.aiBookings}</div></div>
    <div class="stat"><div class="n">${cancellations}</div><div class="k">${s.cancellations}</div></div>
  </div>
  <div class="barlabel"><span>${s.minutes}</span><span>${used} ${s.of} ${budget} (${pct} %)</span></div>
  <div class="bar ${barClass}" role="progressbar" aria-valuemin="0" aria-valuemax="${budget}" aria-valuenow="${used}"><span style="width:${pct}%"></span></div>
</section>
</main>
</body>
</html>
`;
}
