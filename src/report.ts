// Monthly report for the owner (the Plus plan's "informe mensual"), built from the call logs,
// i.e. from what the AI actually did. Run on the 1st of each month by scripts/monthly-report.ts.

import type { Deps } from './tools.ts';
import { formatPrice } from './config.ts';
import { dayIntervals } from './availability.ts';
import { toLocal } from './time.ts';

export interface MonthStats {
  month: string; // YYYY-MM
  calls: number;
  minutes: number;
  booked: number;
  bookedValue: number;
  moved: number;
  cancelled: number;
  messages: number;
  afterHours: number;
  busiestHour?: number; // 0-23, local
}

export function monthStats(deps: Deps, month: string): MonthStats {
  const { cfg, store } = deps;
  const tz = cfg.business.timezone;
  const st: MonthStats = { month, calls: 0, minutes: 0, booked: 0, bookedValue: 0, moved: 0, cancelled: 0, messages: 0, afterHours: 0 };
  const perHour = new Map<number, number>();
  let seconds = 0;
  for (const c of Object.values(store.data.calls)) {
    const l = toLocal(new Date(c.started_at), tz);
    if (!l.date.startsWith(month)) continue;
    st.calls++;
    seconds += c.duration_seconds ?? 0;
    const hour = Number(l.time.slice(0, 2));
    perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
    if (!dayIntervals(cfg, l.date).some(([a, b]) => l.time >= a && l.time < b)) st.afterHours++;
    for (const e of c.events) {
      const r = e.result as any;
      if (!r?.ok) continue;
      if (e.tool === 'book_appointment') { st.booked++; st.bookedValue += Number(r.price_value ?? 0); }
      if (e.tool === 'cancel_or_move_appointment' && r.action === 'moved') st.moved++;
      if (e.tool === 'cancel_or_move_appointment' && r.action === 'cancelled') st.cancelled++;
      if (e.tool === 'take_message') st.messages++;
    }
  }
  st.minutes = Math.round(seconds / 60);
  if (perHour.size) st.busiestHour = [...perHour.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  return st;
}

const MONTHS = {
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

/** WhatsApp-friendly text in the owner's language. */
export function buildMonthlyReport(deps: Deps, month: string): string {
  const { cfg } = deps;
  const en = cfg.owner.language === 'en';
  const st = monthStats(deps, month);
  const name = `${(en ? MONTHS.en : MONTHS.es)[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
  if (st.calls === 0) return en ? `📊 ${cfg.business.name} · ${name}: the assistant handled no calls this month.` : `📊 ${cfg.business.name} · ${name}: el asistente no ha atendido llamadas este mes.`;
  const lines = en
    ? [
        `📊 ${cfg.business.name} · ${name} report`,
        `📞 ${st.calls} calls handled by the assistant (${st.minutes} min)`,
        `✅ ${st.booked} bookings made · ≈${formatPrice(st.bookedValue, cfg)} in services`,
        `🔁 ${st.moved} moved · ❌ ${st.cancelled} cancelled`,
        `📝 ${st.messages} messages taken`,
        st.afterHours ? `🌙 ${st.afterHours} calls outside opening hours` : '',
        st.busiestHour !== undefined ? `⏰ Busiest hour: ${st.busiestHour}:00–${st.busiestHour + 1}:00` : '',
      ]
    : [
        `📊 ${cfg.business.name} · resumen de ${name}`,
        `📞 ${st.calls} llamadas atendidas por el asistente (${st.minutes} min)`,
        `✅ ${st.booked} citas reservadas · ≈${formatPrice(st.bookedValue, cfg)} en servicios`,
        `🔁 ${st.moved} cambiadas · ❌ ${st.cancelled} anuladas`,
        `📝 ${st.messages} recados`,
        st.afterHours ? `🌙 ${st.afterHours} llamadas fuera de horario` : '',
        st.busiestHour !== undefined ? `⏰ Hora con más llamadas: ${st.busiestHour}:00–${st.busiestHour + 1}:00` : '',
      ];
  return lines.filter(Boolean).join('\n');
}

/** "the month before `now`" in the business's time zone, as YYYY-MM. */
export function previousMonth(now: Date, tz: string): string {
  const [y, m] = toLocal(now, tz).date.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
