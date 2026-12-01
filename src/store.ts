// A tiny JSON-file "database" for MOCK mode and for call logs.
// One file per business: data/<business-id>.json. Good for demos and a
// single small shop; swap for a real database if you ever need more.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.ts';
import { randomInt } from 'node:crypto';
import type { Booking } from './types.ts';

export interface OutboxMessage {
  id: string;
  at: string;
  channel: string;
  to: string;
  text: string;
  kind: 'confirmation' | 'cancellation' | 'reminder' | 'owner_summary' | 'owner_message';
}

export interface TakenMessage {
  id: string;
  at: string;
  call_id?: string;
  caller_name?: string;
  callback_number?: string;
  message: string;
  urgent: boolean;
}

export interface CallEvent {
  at: string;
  tool: string;
  args: unknown;
  result: unknown;
}

export interface CallLog {
  call_id: string;
  platform: string;
  caller_phone?: string;
  started_at: string;
  ended_at?: string;
  duration_seconds?: number;
  events: CallEvent[];
  summary_sent?: boolean;
}

export interface StoreData {
  bookings: Booking[];
  messages: TakenMessage[];
  outbox: OutboxMessage[];
  calls: Record<string, CallLog>;
  alerts?: Record<string, string>; // budget alerts already sent, e.g. "2026-11:80"
  reminders?: Record<string, string>; // booking_id -> ISO time its day-before reminder was sent
  errors?: { at: string; where: string; message: string }[]; // last 50 internal errors (admin page)
}

export function dataDir(): string {
  return process.env.DATA_DIR ?? join(ROOT, 'data');
}

export class JsonStore {
  file: string;
  private _data: StoreData;
  private seen = ''; // identity of the file version we hold: inode + mtime + size

  constructor(businessId: string, dir = dataDir()) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.file = join(dir, `${businessId}.json`);
    this._data = this.read();
  }

  private read(): StoreData {
    if (!existsSync(this.file)) return { bookings: [], messages: [], outbox: [], calls: {} };
    this.seen = this.stamp();
    return JSON.parse(readFileSync(this.file, 'utf8'));
  }

  /**
   * Always the latest data: if another process (a cron script: purge, reminders, digest...)
   * wrote the file since we last read or wrote it, reload it first. Without this, the
   * long-running server would write its old copy back over their changes.
   */
  get data(): StoreData {
    if (existsSync(this.file) && this.stamp() !== this.seen) this._data = this.read();
    return this._data;
  }

  save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this._data, null, 2));
    renameSync(tmp, this.file); // atomic: never leaves a half-written file
    this.seen = this.stamp();
  }

  /** Every save renames a new file into place, so the inode changes even within the same millisecond. */
  private stamp(): string {
    const st = statSync(this.file);
    return `${st.ino}:${st.mtimeMs}:${st.size}`;
  }

  callLog(callId: string, platform: string, callerPhone?: string, now = new Date()): CallLog {
    let log = this.data.calls[callId];
    if (!log) {
      log = { call_id: callId, platform, caller_phone: callerPhone, started_at: now.toISOString(), events: [] };
      this.data.calls[callId] = log;
    }
    if (callerPhone && !log.caller_phone) log.caller_phone = callerPhone;
    return log;
  }
}

/** Keeps the last 50 internal errors so the admin page can show them. Never stores call content. */
export function recordError(store: JsonStore, where: string, err: unknown, now = new Date()): void {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  store.data.errors = [...(store.data.errors ?? []), { at: now.toISOString(), where, message }].slice(-50);
  store.save();
}

export function newId(prefix: string, length = 6): string {
  // Short enough to read over the phone ("B-7K3QX9"), long enough not to repeat
  // (32^6 ≈ 1 billion). Booking ids are also checked against the calendar (tools.ts).
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < length; i++) s += alphabet[randomInt(alphabet.length)];
  return `${prefix}-${s}`;
}
