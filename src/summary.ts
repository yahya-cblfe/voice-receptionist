// Builds the short WhatsApp the owner gets after every call the AI handled.
// It is made from what the tools actually did (reliable), plus the platform's
// own AI summary when there is one (nice to have).

import type { BusinessConfig } from './types.ts';
import type { CallLog } from './store.ts';
import { toLocal } from './time.ts';

const L = {
  es: { title: '📞 Llamada atendida por el asistente', from: 'De', hidden: 'número oculto', duration: 'Duración', booked: '✅ Cita reservada', bookedTable: '✅ Mesa reservada', cancelled: '❌ Cita anulada', moved: '🔁 Cita cambiada', late: '(con poca antelación)', message: '📝 Recado', transfer: '👤 Pidió hablar con una persona', none: 'Sin reserva ni recado.', ai: 'Resumen', failed: '⚠️ Intentó reservar pero no se pudo', min: 'min', limit: '🚫 Límite de abuso activado' },
  ca: { title: "📞 Trucada atesa per l'assistent", from: 'De', hidden: 'número ocult', duration: 'Durada', booked: '✅ Cita reservada', bookedTable: '✅ Taula reservada', cancelled: '❌ Cita anul·lada', moved: '🔁 Cita canviada', late: '(amb poca antelació)', message: '📝 Encàrrec', transfer: '👤 Ha demanat parlar amb una persona', none: 'Sense reserva ni encàrrec.', ai: 'Resum', failed: "⚠️ Ha intentat reservar però no s'ha pogut", min: 'min', limit: "🚫 Límit d'abús activat" },
  en: { title: '📞 Call handled by the assistant', from: 'From', hidden: 'hidden number', duration: 'Duration', booked: '✅ Booked', bookedTable: '✅ Table booked', cancelled: '❌ Cancelled', moved: '🔁 Moved', late: '(short notice)', message: '📝 Message', transfer: '👤 Asked for a person', none: 'No booking or message.', ai: 'Summary', failed: '⚠️ Tried to book but could not', min: 'min', limit: '🚫 Abuse limit triggered' },
};

export function buildOwnerSummary(cfg: BusinessConfig, log: CallLog, platformSummary?: string): string {
  const s = cfg.owner.language === 'en' ? L.en : cfg.owner.language === 'ca' ? L.ca : L.es;
  const tz = cfg.business.timezone;
  const start = toLocal(new Date(log.started_at), tz);
  const lines = [`${s.title} · ${start.date.slice(8, 10)}/${start.date.slice(5, 7)} ${start.time}`];
  lines.push(`${s.from}: ${log.caller_phone ?? s.hidden}${log.duration_seconds ? ` · ${s.duration}: ${Math.max(1, Math.round(log.duration_seconds / 60))} ${s.min}` : ''}`);
  let anything = false;
  let failedBooking = false;
  for (const ev of log.events) {
    const r = ev.result as any;
    if (ev.tool === 'book_appointment') {
      if (r?.ok) { lines.push(`${r.party_size ? s.bookedTable : s.booked}: ${[r.customer_name, r.party_size ? `${r.party_size} pers.` : '', r.services, r.spoken, r.price].filter(Boolean).join(' · ')} [${r.booking_id}]`); anything = true; }
      else failedBooking = true;
    }
    if (ev.tool === 'cancel_or_move_appointment' && r?.ok && r.action) {
      const label = r.action === 'cancelled' ? s.cancelled : s.moved;
      lines.push(`${label}: ${r.customer_name} · ${r.services} · ${r.action === 'moved' ? `${r.previous} → ` : ''}${r.spoken} ${r.late_notice ? s.late : ''} [${r.booking_id}]`.trim());
      anything = true;
    }
    if (ev.tool === 'take_message' && r?.ok) {
      const a = ev.args as any;
      lines.push(`${s.message}: ${a?.caller_name ?? ''} "${a?.message}"`.replace(':  "', ': "'));
      anything = true;
    }
    if (ev.tool === 'transfer_to_human') { lines.push(`${s.transfer}: ${(ev.args as any)?.reason ?? ''}`); anything = true; }
    if (r?.error === 'limit_reached' || r?.error === 'blocked') { lines.push(s.limit); anything = true; }
  }
  if (failedBooking && !lines.some((l) => l.startsWith(s.booked))) lines.push(s.failed);
  if (!anything && !failedBooking) lines.push(s.none);
  if (platformSummary) lines.push(`${s.ai}: ${platformSummary.trim().slice(0, 400)}`);
  return [...new Set(lines)].join('\n');
}
