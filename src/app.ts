// Wires a business config to its calendar + messenger, based on .env.
//   RECEPTIONIST_MODE=mock  (default) -> JSON-file calendar, messages printed. No accounts needed.
//   RECEPTIONIST_MODE=live            -> Google Calendar + Twilio (needs keys in .env).

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadBusiness, ROOT } from './config.ts';
import { JsonStore } from './store.ts';
import { MockCalendar } from './calendar/mock.ts';
import { GoogleCalendar } from './calendar/google.ts';
import { MockMessenger, TwilioMessenger } from './messaging.ts';
import type { Deps } from './tools.ts';

let envLoaded = false;
/** Reads ai-receptionist/.env once (Node's built-in loader, no dotenv package). */
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  const file = join(ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function mode(): 'mock' | 'live' {
  return process.env.RECEPTIONIST_MODE === 'live' ? 'live' : 'mock';
}

const cache = new Map<string, Deps>();

export function depsFor(businessId: string, opts: { now?: () => Date; fresh?: boolean } = {}): Deps {
  const cached = cache.get(businessId);
  if (cached && !opts.fresh) return cached;
  const cfg = loadBusiness(businessId);
  const store = new JsonStore(businessId);
  const live = mode() === 'live';
  const calendarKind = process.env.CALENDAR ?? (live ? 'google' : 'mock');
  const messengerKind = process.env.MESSENGER ?? (live ? 'twilio' : 'mock');
  const deps: Deps = {
    cfg,
    store,
    calendar: calendarKind === 'google' ? new GoogleCalendar(cfg) : new MockCalendar(store),
    messenger: messengerKind === 'twilio' ? new TwilioMessenger() : new MockMessenger(store),
    now: opts.now ?? (() => new Date()),
  };
  cache.set(businessId, deps);
  return deps;
}

export function clearDepsCache(): void {
  cache.clear();
}
