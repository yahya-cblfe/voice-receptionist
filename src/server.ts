// The webhook server. Voice platforms call it during the call (tools) and
// after the call (summary). One server can serve many businesses:
//
//   GET  /health
//   POST /b/<business-id>/vapi                      (all Vapi events)
//   POST /b/<business-id>/retell/tool/<name>        (Retell custom functions)
//   POST /b/<business-id>/retell/events             (Retell agent webhook)
//   POST /b/<business-id>/elevenlabs/tool/<name>    (ElevenLabs webhook tools)
//   POST /b/<business-id>/elevenlabs/post-call      (ElevenLabs post-call webhook)
//   POST /b/<business-id>/generic/tool/<name>       (simulator / tests / anything else)
//   POST /b/<business-id>/generic/end
//   GET  /b/<business-id>/dashboard?key=...      (owner dashboard, see `npm run dashboard-link`)
//   GET  /admin?key=<ADMIN_SECRET>                (your overview of every client)
//
// Start it:  npm start      (mock mode unless RECEPTIONIST_MODE=live in .env)

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PLATFORMS } from './platforms/index.ts';
import { depsFor, loadEnv, mode } from './app.ts';
import { runTool, type Deps } from './tools.ts';
import { finishCall } from './calls.ts';
import { recordError } from './store.ts';
import { listBusinesses } from './config.ts';
import { dashboardAllowed } from './dashboard-auth.ts';

const MAX_BODY = 256 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Accepts the secret as a header (tool webhooks) or as ?key= in the URL, because some
// platforms' end-of-call webhooks cannot send custom headers (they sign the body instead).
function secretOk(req: IncomingMessage, secret: string | undefined, url: URL): boolean {
  if (!secret) return true;
  const auth = String(req.headers.authorization ?? '');
  const given = String(req.headers['x-receptionist-secret'] ?? req.headers['x-vapi-secret'] ?? (auth.startsWith('Bearer ') ? auth.slice(7) : '') ?? '') || (url.searchParams.get('key') ?? '');
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Platform signatures, for webhooks that cannot carry our secret header:
 *  - Retell: X-Retell-Signature "v=<ms timestamp>,d=<hex HMAC-SHA256(rawBody + timestamp, RETELL_API_KEY)>"
 *    (documented: docs.retellai.com/features/secure-webhook#verify-without-sdk). Use the API key with the webhook badge.
 *  - ElevenLabs: ElevenLabs-Signature "t=<s timestamp>,v0=<hex HMAC-SHA256(`${t}.${rawBody}`, ELEVENLABS_WEBHOOK_SECRET)>"
 *    VERIFY: ElevenLabs documents only its SDK helper (constructEvent); this format mirrors that helper.
 */
export function signatureOk(headers: IncomingMessage['headers'], raw: string, env = process.env, nowMs = Date.now()): boolean {
  const retell = headers['x-retell-signature'];
  if (typeof retell === 'string' && env.RETELL_API_KEY) {
    const m = /v=(\d+),d=([0-9a-f]+)/.exec(retell);
    if (m && Math.abs(nowMs - Number(m[1])) <= 5 * 60_000) {
      return safeEqual(createHmac('sha256', env.RETELL_API_KEY).update(raw + m[1]).digest('hex'), m[2]);
    }
  }
  const eleven = headers['elevenlabs-signature'];
  if (typeof eleven === 'string' && env.ELEVENLABS_WEBHOOK_SECRET) {
    const t = /(?:^|,)t=(\d+)/.exec(eleven)?.[1];
    const v0 = /(?:^|,)v0=([0-9a-f]+)/.exec(eleven)?.[1];
    if (t && v0 && Math.abs(nowMs / 1000 - Number(t)) <= 30 * 60) {
      return safeEqual(createHmac('sha256', env.ELEVENLABS_WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex'), v0);
    }
  }
  return false;
}

/** Per-IP counters for one-minute windows. Old entries are dropped so the map can't grow forever. */
function makeCounter() {
  const hits = new Map<string, { count: number; reset: number }>();
  return {
    hit(ip: string): number {
      const now = Date.now();
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
      const h = hits.get(ip);
      if (!h || h.reset < now) { hits.set(ip, { count: 1, reset: now + 60_000 }); return 1; }
      return ++h.count;
    },
    count(ip: string): number {
      const h = hits.get(ip);
      return h && h.reset >= Date.now() ? h.count : 0;
    },
  };
}

/**
 * The caller's IP. Behind Caddy every request comes from 127.0.0.1, so then we use the address
 * the proxy put LAST in X-Forwarded-For (earlier entries can be faked by the client).
 */
export function clientIp(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? '?';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const xff = req.headers['x-forwarded-for'];
  if (loopback && typeof xff === 'string' && xff.trim()) return xff.split(',').at(-1)!.trim();
  return remote;
}

export interface ServerOptions {
  secret?: string;
  depsFor?: (businessId: string) => Deps;
  /** Authenticated requests per IP per minute (platforms send many). Default 1200. */
  ratePerMinute?: number;
  /** Failed requests (bad key, unknown path...) per IP per minute before that IP is blocked. Default 60. */
  failuresPerMinute?: number;
  log?: boolean;
}

export function createReceptionistServer(opts: ServerOptions = {}): Server {
  const getDeps = opts.depsFor ?? ((id: string) => depsFor(id));
  const good = makeCounter();
  const bad = makeCounter();
  const maxGood = opts.ratePerMinute ?? 1200;
  const maxBad = opts.failuresPerMinute ?? 60;
  return createServer(async (req, res) => {
    const ip = clientIp(req);
    // Junk traffic (wrong keys, scanners) can only burn its own budget, never the platforms'.
    const fail = (status: number) => { if (status >= 400 && status < 500 && status !== 429) bad.hit(ip); };
    const send = (status: number, body: unknown) => {
      fail(status);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, mode: mode(), businesses: listBusinesses() });
      if (bad.count(ip) >= maxBad) return send(429, { ok: false, error: 'rate_limited' });
      // Reseller overview: GET /admin?key=<ADMIN_SECRET>
      if (req.method === 'GET' && (url.pathname === '/admin' || url.pathname === '/admin/')) {
        const { adminAllowed, renderAdmin } = await import('./admin.ts');
        const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" };
        if (!adminAllowed(url.searchParams.get('key'), { mock: mode() === 'mock' })) {
          fail(401);
          res.writeHead(401, headers);
          return res.end('<!doctype html><meta charset="utf-8"><title>401</title><p>Clave no válida.</p>');
        }
        const rows = listBusinesses().map((id) => {
          try { return { id, deps: getDeps(id) }; } catch (e) { return { id, error: (e as Error).message.split('\n')[0] }; }
        });
        res.writeHead(200, headers);
        // Dashboard keys are only shown when the admin page itself is protected by ADMIN_SECRET.
        return res.end(renderAdmin(rows, new Date(), { baseUrl: process.env.PUBLIC_BASE_URL, includeKeys: Boolean(process.env.ADMIN_SECRET) }));
      }
      // Owner dashboard: GET /b/<id>/dashboard?key=<per-business key from `npm run dashboard-link`>
      const dash = /^\/b\/([a-z0-9-]+)\/dashboard\/?$/.exec(url.pathname);
      if (req.method === 'GET' && dash) {
        const page = (status: number, html: string) => {
          fail(status);
          res.writeHead(status, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-robots-tag': 'noindex',
            'referrer-policy': 'no-referrer',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
          });
          res.end(html);
        };
        if (!dashboardAllowed(dash[1], url.searchParams.get('key'), { mock: mode() === 'mock' })) return page(401, '<!doctype html><meta charset="utf-8"><title>401</title><p>Enlace no válido.</p>');
        let deps: Deps;
        try { deps = getDeps(dash[1]); } catch { return page(404, '<!doctype html><meta charset="utf-8"><title>404</title><p>Negocio no encontrado.</p>'); }
        const { renderDashboard } = await import('./dashboard.ts');
        return page(200, await renderDashboard(deps));
      }
      const m = /^\/b\/([a-z0-9-]+)\/([a-z]+)\/?(.*)$/.exec(url.pathname);
      if (req.method !== 'POST' || !m) return send(404, { ok: false, error: 'not_found' });
      const raw = await readBody(req);
      if (!secretOk(req, opts.secret, url) && !signatureOk(req.headers, raw)) return send(401, { ok: false, error: 'bad_secret' });
      if (good.hit(ip) > maxGood) return send(429, { ok: false, error: 'rate_limited' });
      const [, businessId, platformName, subpath] = m;
      const adapter = PLATFORMS[platformName];
      if (!adapter) return send(404, { ok: false, error: `unknown platform ${platformName}` });
      let deps: Deps;
      try {
        deps = getDeps(businessId);
      } catch (e) {
        return send(404, { ok: false, error: 'unknown_business', detail: (e as Error).message.split('\n')[0] });
      }
      let body: any = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { return send(400, { ok: false, error: 'invalid_json' }); }
      const incoming = adapter.parse(body, subpath);
      // A missing call id would merge unrelated calls into one log (wrong limits, wrong summaries):
      // give each such request its own id and flag the platform misconfiguration on the admin page.
      if (incoming.kind === 'tools' && !incoming.ctx.call_id) {
        incoming.ctx.call_id = `${platformName}-nocallid-${randomUUID()}`;
        recordError(deps.store, 'config', `${platformName} sent a tool call without a call id: check the platform settings`);
      }
      if (incoming.kind === 'end' && !incoming.end.call_id) {
        recordError(deps.store, 'config', `${platformName} sent an end-of-call event without a call id`);
        return send(200, { ok: true, ignored: true });
      }
      if (incoming.kind === 'tools') {
        const results = [];
        for (const call of incoming.calls) {
          const r = await runTool(call.name, call.args, incoming.ctx, deps);
          if (opts.log) console.log(`[${businessId}] ${platformName} ${call.name} ${JSON.stringify(call.args)} -> ${r.ok ? 'ok' : r.error}`);
          results.push(r);
        }
        return send(200, adapter.reply(incoming.calls, results));
      }
      if (incoming.kind === 'end') {
        const out = await finishCall(incoming.end, deps);
        if (opts.log) console.log(`[${businessId}] call ended ${incoming.end.call_id}`);
        return send(200, { ok: true, summary_sent: out.sent });
      }
      return send(200, { ok: true, ignored: true });
    } catch (e) {
      console.error('[server]', e);
      return send(500, { ok: false, error: 'internal_error' });
    }
  });
}

// Run directly: node src/server.ts
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  loadEnv();
  const secret = process.env.WEBHOOK_SECRET || undefined;
  if (mode() === 'live' && (!secret || secret.length < 24)) {
    console.error('Refusing to start in live mode without a WEBHOOK_SECRET of at least 24 characters in .env');
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 8787);
  // HOST=127.0.0.1 keeps it on this computer only (local demos). Default: all interfaces, as before.
  const host = process.env.HOST || undefined;
  createReceptionistServer({ secret, log: true }).listen(port, host, () => {
    console.log(`AI receptionist (${mode()} mode) listening on http://${host ?? 'localhost'}:${port}`);
    console.log(`Businesses: ${listBusinesses().join(', ') || '(none)'}`);
    if (!secret) console.log('No WEBHOOK_SECRET set: fine for local mock testing only.');
  });
}
