// Google Calendar adapter, using the plain REST API (no googleapis package).
//
// Setup (see README "Google Calendar"):
//  1. Create a Google Cloud service account and download its JSON key.
//  2. Share the business calendar with the service account's e-mail,
//     permission "Make changes to events".
//  3. Set GOOGLE_SERVICE_ACCOUNT_FILE=/path/key.json and GOOGLE_CALENDAR_ID
//     (or put calendar_id on each staff member in the business config).
//
// Bookings are normal calendar events. Our own fields (booking id, phone,
// services) go in the event's private extendedProperties, so the owner can
// still move events by hand in the Google Calendar app.

import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Booking, BusinessConfig, BusyBlock } from '../types.ts';
import type { CalendarAdapter } from './types.ts';

type Fetch = typeof fetch;

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

const API = 'https://www.googleapis.com/calendar/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/calendar';

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/** Builds the signed JWT Google expects for a service-account token. */
export function signServiceAccountJwt(key: ServiceAccountKey, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${signer.sign(key.private_key).toString('base64url')}`;
}

export class GoogleCalendar implements CalendarAdapter {
  name = 'google';
  private cfg: BusinessConfig;
  private key: ServiceAccountKey;
  private fetch: Fetch;
  private defaultCalendarId: string;
  private token?: { value: string; expires: number };

  constructor(cfg: BusinessConfig, opts: { key?: ServiceAccountKey; keyFile?: string; calendarId?: string; fetch?: Fetch } = {}) {
    this.cfg = cfg;
    const keyFile = opts.keyFile ?? process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    if (!opts.key && !keyFile) throw new Error('GoogleCalendar needs GOOGLE_SERVICE_ACCOUNT_FILE (path to the service-account JSON key).');
    this.key = opts.key ?? JSON.parse(readFileSync(keyFile!, 'utf8'));
    this.defaultCalendarId = opts.calendarId ?? process.env.GOOGLE_CALENDAR_ID ?? 'primary';
    this.fetch = opts.fetch ?? fetch;
  }

  private calendarFor(staffId: string): string {
    return this.cfg.staff.find((s) => s.id === staffId)?.calendar_id ?? this.defaultCalendarId;
  }

  /** Each distinct calendar once (several staff may share one calendar). */
  private allCalendars(): { staffId: string; calendarId: string }[] {
    const seen = new Set<string>();
    const out: { staffId: string; calendarId: string }[] = [];
    for (const s of this.cfg.staff) {
      const calendarId = this.calendarFor(s.id);
      if (!seen.has(calendarId)) { seen.add(calendarId); out.push({ staffId: s.id, calendarId }); }
    }
    return out;
  }

  private isShared(calendarId: string): boolean {
    return this.cfg.staff.filter((s) => this.calendarFor(s.id) === calendarId).length > 1;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    const res = await this.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signServiceAccountJwt(this.key) }),
    });
    if (!res.ok) throw new Error(`Google token error ${res.status}: ${await res.text()}`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expires: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }

  private async api(method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204 || res.status === 410) return undefined; // deleted / already gone
    if (!res.ok) throw new Error(`Google Calendar ${method} ${path} -> ${res.status}: ${await res.text()}`);
    return res.json();
  }

  async busy(staffId: string, fromUtc: Date, toUtc: Date): Promise<BusyBlock[]> {
    const id = this.calendarFor(staffId);
    if (this.isShared(id)) {
      // Several staff share this calendar: freeBusy can't tell whose event it is, so read the
      // events. Our own bookings carry the staff id; anything else (owner's personal events,
      // manual bookings) blocks everyone, which is the safe choice. "Free"/transparent events don't block.
      const q = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', timeMin: fromUtc.toISOString(), timeMax: toUtc.toISOString() });
      const json = await this.api('GET', `/calendars/${encodeURIComponent(id)}/events?${q}`);
      return (json?.items ?? [])
        .filter((ev: any) => ev.status !== 'cancelled' && ev.transparency !== 'transparent' && ev.start?.dateTime)
        .filter((ev: any) => {
          const owner = ev.extendedProperties?.private?.receptionist_staff;
          return !owner || owner === staffId;
        })
        .map((ev: any) => ({ start: new Date(ev.start.dateTime).toISOString(), end: new Date(ev.end.dateTime).toISOString() }));
    }
    const json = await this.api('POST', '/freeBusy', { timeMin: fromUtc.toISOString(), timeMax: toUtc.toISOString(), items: [{ id }] });
    const cal = json?.calendars?.[id];
    if (cal?.errors?.length) throw new Error(`Google freeBusy error for ${id}: ${JSON.stringify(cal.errors)}`);
    return (cal?.busy ?? []) as BusyBlock[];
  }

  private toEvent(b: Booking) {
    const names = b.service_ids.join(' + ');
    return {
      summary: `${b.customer_name} · ${names}`,
      description: [`Tel: ${b.customer_phone ?? '(oculto)'}`, `Precio: ${b.price}`, b.notes ? `Notas: ${b.notes}` : '', `Ref: ${b.id}`, 'Reservado por el asistente IA.']
        .filter(Boolean).join('\n'),
      start: { dateTime: b.start },
      end: { dateTime: b.end },
      extendedProperties: {
        private: {
          receptionist_booking_id: b.id,
          receptionist_business: b.business_id,
          receptionist_staff: b.staff_id,
          receptionist_phone: b.customer_phone ?? '',
          receptionist_services: b.service_ids.join(','),
          receptionist_name: b.customer_name,
          receptionist_price: String(b.price),
          receptionist_lang: b.language ?? '',
          receptionist_created: b.created_at,
        },
      },
    };
  }

  private fromEvent(ev: any, staffId: string): Booking {
    const p = ev.extendedProperties?.private ?? {};
    return {
      id: p.receptionist_booking_id,
      business_id: p.receptionist_business,
      staff_id: p.receptionist_staff || staffId,
      service_ids: String(p.receptionist_services ?? '').split(',').filter(Boolean),
      start: new Date(ev.start?.dateTime).toISOString(),
      end: new Date(ev.end?.dateTime).toISOString(),
      customer_name: p.receptionist_name ?? ev.summary,
      customer_phone: p.receptionist_phone || undefined,
      language: p.receptionist_lang || undefined,
      price: Number(p.receptionist_price ?? 0),
      status: ev.status === 'cancelled' ? 'cancelled' : 'confirmed',
      created_at: p.receptionist_created ?? ev.created,
    };
  }

  async create(b: Booking): Promise<Booking> {
    await this.api('POST', `/calendars/${encodeURIComponent(this.calendarFor(b.staff_id))}/events`, this.toEvent(b));
    return b;
  }

  /** Finds events by one of our private properties across all staff calendars. */
  private async search(prop: string, value: string, fromUtc?: Date): Promise<{ ev: any; staffId: string; calendarId: string }[]> {
    const out: { ev: any; staffId: string; calendarId: string }[] = [];
    for (const { staffId, calendarId } of this.allCalendars()) {
      const q = new URLSearchParams({ privateExtendedProperty: `${prop}=${value}`, singleEvents: 'true', orderBy: 'startTime' });
      if (fromUtc) q.set('timeMin', fromUtc.toISOString());
      const json = await this.api('GET', `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
      for (const ev of json?.items ?? []) if (ev.status !== 'cancelled') out.push({ ev, staffId, calendarId });
    }
    return out;
  }

  async list(fromUtc: Date, toUtc: Date): Promise<Booking[]> {
    const out: Booking[] = [];
    for (const { staffId, calendarId } of this.allCalendars()) {
      const q = new URLSearchParams({
        privateExtendedProperty: `receptionist_business=${this.cfg.id}`,
        singleEvents: 'true', orderBy: 'startTime', timeMin: fromUtc.toISOString(), timeMax: toUtc.toISOString(),
      });
      const json = await this.api('GET', `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
      for (const ev of json?.items ?? []) if (ev.status !== 'cancelled') out.push(this.fromEvent(ev, staffId));
    }
    return out.sort((a, b) => a.start.localeCompare(b.start));
  }

  async get(id: string): Promise<Booking | undefined> {
    const [hit] = await this.search('receptionist_booking_id', id.toUpperCase());
    return hit ? this.fromEvent(hit.ev, hit.staffId) : undefined;
  }

  async findByPhone(phone: string, fromUtc: Date): Promise<Booking[]> {
    const hits = await this.search('receptionist_phone', phone, fromUtc);
    return hits.map((h) => this.fromEvent(h.ev, h.staffId)).sort((a, b) => a.start.localeCompare(b.start));
  }

  async cancel(id: string): Promise<Booking | undefined> {
    const [hit] = await this.search('receptionist_booking_id', id.toUpperCase());
    if (!hit) return undefined;
    await this.api('DELETE', `/calendars/${encodeURIComponent(hit.calendarId)}/events/${hit.ev.id}`);
    return { ...this.fromEvent(hit.ev, hit.staffId), status: 'cancelled' };
  }

  async move(id: string, start: string, end: string, staffId: string): Promise<Booking | undefined> {
    const [hit] = await this.search('receptionist_booking_id', id.toUpperCase());
    if (!hit) return undefined;
    const moved = { ...this.fromEvent(hit.ev, hit.staffId), start, end, staff_id: staffId };
    if (this.calendarFor(staffId) === hit.calendarId) {
      // Also update who it is for: on a shared calendar the staff tag decides whose time is blocked.
      await this.api('PATCH', `/calendars/${encodeURIComponent(hit.calendarId)}/events/${hit.ev.id}`, {
        start: { dateTime: start },
        end: { dateTime: end },
        extendedProperties: { private: { ...(hit.ev.extendedProperties?.private ?? {}), receptionist_staff: staffId } },
      });
    } else {
      await this.create(moved);
      await this.api('DELETE', `/calendars/${encodeURIComponent(hit.calendarId)}/events/${hit.ev.id}`);
    }
    return moved;
  }
}
