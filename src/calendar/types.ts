// Any calendar backend (mock file, Google Calendar, later Cal.com, Booksy...)
// implements this interface. The booking tools only talk to this.

import type { Booking, BusyBlock } from '../types.ts';

export interface CalendarAdapter {
  name: string;
  /** Busy blocks for one staff member between two UTC instants. */
  busy(staffId: string, fromUtc: Date, toUtc: Date): Promise<BusyBlock[]>;
  create(booking: Booking): Promise<Booking>;
  get(id: string): Promise<Booking | undefined>;
  /** Confirmed bookings that overlap [fromUtc, toUtc), earliest first (dashboard, digest, reminders). */
  list(fromUtc: Date, toUtc: Date): Promise<Booking[]>;
  /** Upcoming confirmed bookings for a phone number (E.164). */
  findByPhone(phone: string, fromUtc: Date): Promise<Booking[]>;
  cancel(id: string): Promise<Booking | undefined>;
  move(id: string, start: string, end: string, staffId: string): Promise<Booking | undefined>;
}
