// Shared test setup: a throwaway data folder and a fixed clock.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBusiness } from '../src/config.ts';
import { JsonStore } from '../src/store.ts';
import { MockCalendar } from '../src/calendar/mock.ts';
import { MockMessenger } from '../src/messaging.ts';
import { localToUtc } from '../src/time.ts';
import type { Deps } from '../src/tools.ts';
import type { BusinessConfig } from '../src/types.ts';

const created: string[] = [];
process.on('exit', () => {
  for (const d of created) rmSync(d, { recursive: true, force: true });
});

/** A throwaway folder, deleted automatically when the test process ends. */
export function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'receptionist-test-'));
  created.push(d);
  return d;
}

export function demoConfig(patch: (c: BusinessConfig) => void = () => {}): BusinessConfig {
  const cfg = structuredClone(loadBusiness('demo-salon'));
  patch(cfg);
  return cfg;
}

/** Local Madrid time -> Date. at('2026-11-17 10:00') */
export function at(local: string): Date {
  return localToUtc(local.slice(0, 10), local.slice(11, 16), 'Europe/Madrid');
}

export function makeDeps(cfg: BusinessConfig = demoConfig(), now: Date = at('2026-11-14 10:00')): Deps {
  const store = new JsonStore(cfg.id, tempDir());
  return { cfg, store, calendar: new MockCalendar(store), messenger: new MockMessenger(store, true), now: () => now };
}

export const CALLER = { call_id: 'test-call', caller_phone: '+34611223344', platform: 'test' };
export const HIDDEN = { call_id: 'test-hidden', platform: 'test' };
