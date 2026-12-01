// Google Calendar adapter against a FAKE fetch. Never calls Google.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { GoogleCalendar, signServiceAccountJwt } from '../src/calendar/google.ts';
import { demoConfig } from './helpers.ts';
import type { Booking } from '../src/types.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = { client_email: 'bot@project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };

function fakeFetch(handler: (url: string, init: any) => unknown) {
  const calls: { url: string; init: any }[] = [];
  const f = (async (url: string, init: any) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    const body = handler(String(url), init);
    return body === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(body));
  }) as typeof fetch;
  return { f, calls };
}

test('service-account JWT is RS256-signed with the right claims', () => {
  const jwt = signServiceAccountJwt(key, 1_800_000_000);
  const [h, c, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  assert.equal(claims.iss, key.client_email);
  assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
  assert.equal(claims.exp - claims.iat, 3600);
  const v = createVerify('RSA-SHA256');
  v.update(`${h}.${c}`);
  assert.ok(v.verify(publicKey, Buffer.from(sig, 'base64url')));
});

test('busy() reads freeBusy for the staff calendar', async () => {
  const cfg = demoConfig((c) => { c.staff[0].calendar_id = 'alex@group.calendar.google.com'; });
  const { f, calls } = fakeFetch((url, init) => {
    assert.ok(url.endsWith('/freeBusy'));
    const body = JSON.parse(init.body);
    assert.deepEqual(body.items, [{ id: 'alex@group.calendar.google.com' }]);
    return { calendars: { 'alex@group.calendar.google.com': { busy: [{ start: '2026-11-17T16:00:00Z', end: '2026-11-17T16:30:00Z' }] } } };
  });
  const cal = new GoogleCalendar(cfg, { key, fetch: f });
  const busy = await cal.busy('alex', new Date('2026-11-17T00:00:00Z'), new Date('2026-11-18T00:00:00Z'));
  assert.deepEqual(busy, [{ start: '2026-11-17T16:00:00Z', end: '2026-11-17T16:30:00Z' }]);
  assert.equal(calls[1].init.headers.authorization, 'Bearer tok');
});

test('create() inserts an event with our booking fields in private properties; findByPhone searches them', async () => {
  const cfg = demoConfig();
  let inserted: any;
  const { f, calls } = fakeFetch((url, init) => {
    if (init.method === 'POST') { inserted = JSON.parse(init.body); return { id: 'ev1' }; }
    return { items: [{ id: 'ev1', status: 'confirmed', ...inserted }] };
  });
  const cal = new GoogleCalendar(cfg, { key, fetch: f, calendarId: 'shop@example.com' });
  const b: Booking = {
    id: 'B-TEST', business_id: 'demo-salon', staff_id: 'alex', service_ids: ['corte'], start: '2026-11-17T16:00:00.000Z', end: '2026-11-17T16:30:00.000Z',
    customer_name: 'Jordi', customer_phone: '+34611223344', price: 15, status: 'confirmed', created_at: '2026-11-14T09:00:00.000Z',
  };
  await cal.create(b);
  assert.ok(calls[1].url.includes('/calendars/shop%40example.com/events'));
  assert.equal(inserted.extendedProperties.private.receptionist_booking_id, 'B-TEST');
  assert.match(inserted.summary, /Jordi/);
  const found = await cal.findByPhone('+34611223344', new Date('2026-11-14T00:00:00Z'));
  assert.ok(decodeURIComponent(calls.at(-1)!.url).includes('privateExtendedProperty=receptionist_phone=+34611223344'));
  assert.equal(found[0].id, 'B-TEST');
  assert.equal(found[0].customer_name, 'Jordi');
});

test('shared calendar: each stylist is only blocked by their own AI bookings, personal events block everyone', async () => {
  const cfg = demoConfig(); // two staff, no calendar_id -> both share the default calendar
  const { f, calls } = fakeFetch(() => ({
    items: [
      { id: 'a', status: 'confirmed', start: { dateTime: '2026-11-17T16:00:00Z' }, end: { dateTime: '2026-11-17T16:30:00Z' }, extendedProperties: { private: { receptionist_staff: 'alex' } } },
      { id: 'b', status: 'confirmed', start: { dateTime: '2026-11-17T17:00:00Z' }, end: { dateTime: '2026-11-17T18:00:00Z' } },
      { id: 'c', status: 'confirmed', transparency: 'transparent', start: { dateTime: '2026-11-17T09:00:00Z' }, end: { dateTime: '2026-11-17T10:00:00Z' } },
    ],
  }));
  const cal = new GoogleCalendar(cfg, { key, fetch: f, calendarId: 'shop@example.com' });
  const from = new Date('2026-11-17T00:00:00Z');
  const to = new Date('2026-11-18T00:00:00Z');
  const alex = await cal.busy('alex', from, to);
  const sam = await cal.busy('sam', from, to);
  assert.equal(alex.length, 2); // own booking + personal event
  assert.equal(sam.length, 1); // only the personal event
  assert.ok(calls.every((c) => !c.url.endsWith('/freeBusy')));
});

test('list() reads this business\'s bookings once per distinct calendar', async () => {
  const cfg = demoConfig();
  const { f, calls } = fakeFetch(() => ({
    items: [{ id: 'e1', status: 'confirmed', start: { dateTime: '2026-11-17T16:00:00Z' }, end: { dateTime: '2026-11-17T16:30:00Z' },
      extendedProperties: { private: { receptionist_booking_id: 'B-1', receptionist_business: 'demo-salon', receptionist_staff: 'sam', receptionist_name: 'Ana', receptionist_services: 'corte', receptionist_price: '15' } } }],
  }));
  const cal = new GoogleCalendar(cfg, { key, fetch: f, calendarId: 'shop@example.com' });
  const list = await cal.list(new Date('2026-11-17T00:00:00Z'), new Date('2026-11-18T00:00:00Z'));
  assert.equal(list.length, 1); // two staff share one calendar: no duplicate
  assert.equal(list[0].staff_id, 'sam');
  assert.ok(decodeURIComponent(calls.at(-1)!.url).includes('privateExtendedProperty=receptionist_business=demo-salon'));
});

test('move on a shared calendar re-tags the staff member (so their time is blocked)', async () => {
  const cfg = demoConfig(); // alex + sam share one calendar
  let patched: any;
  const ev = { id: 'e1', status: 'confirmed', start: { dateTime: '2026-11-17T16:00:00Z' }, end: { dateTime: '2026-11-17T16:30:00Z' },
    extendedProperties: { private: { receptionist_booking_id: 'B-MOVE01', receptionist_business: 'demo-salon', receptionist_staff: 'alex', receptionist_services: 'corte' } } };
  const { f } = fakeFetch((url, init) => {
    if (init.method === 'PATCH') { patched = JSON.parse(init.body); return {}; }
    return { items: [ev] };
  });
  const cal = new GoogleCalendar(cfg, { key, fetch: f, calendarId: 'shop@example.com' });
  await cal.move('B-MOVE01', '2026-11-17T17:00:00.000Z', '2026-11-17T17:30:00.000Z', 'sam');
  assert.equal(patched.extendedProperties.private.receptionist_staff, 'sam');
  assert.equal(patched.extendedProperties.private.receptionist_booking_id, 'B-MOVE01');
});
