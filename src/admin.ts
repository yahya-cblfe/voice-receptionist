// The reseller's overview page: every client on one screen.
//   GET /admin?key=<ADMIN_SECRET from .env>
// Shows, per business: setup stage and missing items, this month's calls / minutes / budget,
// bookings made by the AI, last call, recent errors, and a link to the owner's dashboard.
// No customer names, phone numbers or messages appear here (the owner dashboard has those).

import { timingSafeEqual } from 'node:crypto';
import type { Deps } from './tools.ts';
import { goLiveProblems } from './config.ts';
import { limitsFor, minutesThisMonth } from './guard.ts';
import { toLocal } from './time.ts';
import { esc } from './dashboard.ts';
import { dashboardKey } from './dashboard-auth.ts';

export function adminAllowed(given: string | null, opts: { secret?: string; mock: boolean; dashboardSecret?: string }): boolean {
  const secret = opts.secret ?? process.env.ADMIN_SECRET ?? '';
  // No admin key: open only in mock mode, and only while dashboards are open too
  // (otherwise this page would be a way around DASHBOARD_SECRET).
  if (!secret) return opts.mock && !(opts.dashboardSecret ?? process.env.DASHBOARD_SECRET);
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface AdminRow {
  id: string;
  deps?: Deps;
  error?: string; // config could not be loaded
}

interface Stats {
  calls: number;
  minutes: number;
  budget: number;
  aiBookings: number;
  lastCall?: string;
  errors7d: number;
  lastError?: string;
  todo: number;
}

function stats(deps: Deps, now: Date): Stats {
  const { cfg, store } = deps;
  const tz = cfg.business.timezone;
  const month = toLocal(now, tz).date.slice(0, 7);
  const calls = Object.values(store.data.calls).filter((c) => toLocal(new Date(c.started_at), tz).date.startsWith(month));
  const aiBookings = calls.reduce((n, c) => n + c.events.filter((e) => e.tool === 'book_appointment' && (e.result as any)?.ok).length, 0);
  const last = Object.values(store.data.calls).map((c) => c.started_at).sort().at(-1);
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const errs = (store.data.errors ?? []).filter((e) => Date.parse(e.at) >= weekAgo);
  return {
    calls: calls.length,
    minutes: minutesThisMonth(store, now, tz),
    budget: limitsFor(cfg).monthly_minutes_budget,
    aiBookings,
    lastCall: last ? (() => { const l = toLocal(new Date(last), tz); return `${l.date} ${l.time}`; })() : undefined,
    errors7d: errs.length,
    lastError: errs.at(-1) ? `${errs.at(-1)!.where}: ${errs.at(-1)!.message}` : undefined,
    todo: goLiveProblems(cfg).length,
  };
}

export function renderAdmin(rows: AdminRow[], now: Date, opts: { baseUrl?: string; includeKeys?: boolean } = {}): string {
  const base = (opts.baseUrl ?? '').replace(/\/$/, '');
  let totalMinutes = 0;
  const body = rows.map((r) => {
    if (!r.deps) return `<tr class="bad"><td>${esc(r.id)}</td><td colspan="6">Config error: ${esc(r.error ?? 'unknown')}</td></tr>`;
    const s = stats(r.deps, now);
    totalMinutes += s.minutes;
    const pct = s.budget ? Math.round((s.minutes / s.budget) * 100) : 0;
    const cls = pct >= 100 || s.errors7d ? 'bad' : pct >= 80 || s.todo ? 'warn' : '';
    const key = opts.includeKeys ? dashboardKey(r.id) : '';
    const link = `${base}/b/${encodeURIComponent(r.id)}/dashboard${key ? `?key=${key}` : ''}`;
    return `<tr class="${cls}">
  <td><strong>${esc(r.deps.cfg.business.name)}</strong><br><small>${esc(r.id)} · ${esc(r.deps.cfg.voice.platform)}</small></td>
  <td>${esc(r.deps.cfg.status.stage)}${s.todo ? `<br><small>${s.todo} pendiente(s)</small>` : ''}</td>
  <td class="num">${s.calls}</td>
  <td class="num">${s.minutes} / ${s.budget}<div class="bar"><span style="width:${Math.min(100, pct)}%"></span></div></td>
  <td class="num">${s.aiBookings}</td>
  <td>${esc(s.lastCall ?? '—')}</td>
  <td>${s.errors7d ? `<span class="pill">${s.errors7d}</span> <small>${esc(s.lastError)}</small>` : '—'}</td>
  <td><a href="${esc(link)}">panel</a></td>
</tr>`;
  }).join('\n');
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>Receptionist admin</title>
<style>
:root { --bg:#fff; --fg:#1b1b1b; --muted:#6b6b6b; --line:#e6e2d8; --gold:#b8893b; --warn:#fff7e0; --bad:#ffecec; }
@media (prefers-color-scheme: dark) { :root { --bg:#111; --fg:#eee; --muted:#9a9a9a; --line:#2a2a2a; --warn:#2b2614; --bad:#2e1616; } }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.45 system-ui, sans-serif; }
main { max-width:1100px; margin:0 auto; padding:16px; }
h1 { font-size:1.3rem; margin:0 0 4px; } .meta { color:var(--muted); font-size:.85rem; margin-bottom:16px; }
.wrap { overflow-x:auto; } table { border-collapse:collapse; width:100%; min-width:760px; }
th, td { text-align:left; padding:8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-size:.8rem; color:var(--muted); font-weight:600; } td.num { white-space:nowrap; }
tr.warn { background:var(--warn); } tr.bad { background:var(--bad); }
.bar { height:4px; background:var(--line); border-radius:2px; margin-top:4px; } .bar span { display:block; height:4px; background:var(--gold); border-radius:2px; }
.pill { background:#c0392b; color:#fff; border-radius:10px; padding:0 7px; font-size:.8rem; } a { color:var(--gold); } small { color:var(--muted); }
</style></head><body><main>
<h1>Asistentes IA · clientes</h1>
<div class="meta">${rows.length} negocio(s) · ${totalMinutes} min este mes · ${esc(new Date(now).toISOString().slice(0, 16).replace('T', ' '))} UTC</div>
<div class="wrap"><table>
<thead><tr><th>Negocio</th><th>Estado</th><th>Llamadas (mes)</th><th>Minutos / límite</th><th>Citas IA</th><th>Última llamada</th><th>Errores (7 días)</th><th></th></tr></thead>
<tbody>
${body}
</tbody></table></div>
</main></body></html>`;
}
