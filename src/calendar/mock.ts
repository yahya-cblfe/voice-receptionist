// MOCK calendar: bookings live in data/<business>.json. No accounts needed.

import type { Booking, BusyBlock } from '../types.ts';
import type { JsonStore } from '../store.ts';
import type { CalendarAdapter } from './types.ts';

export class MockCalendar implements CalendarAdapter {
  name = 'mock';
  store: JsonStore;
  constructor(store: JsonStore) {
    this.store = store;
  }

  private active(): Booking[] {
    return this.store.data.bookings.filter((b) => b.status === 'confirmed');
  }

  async busy(staffId: string, fromUtc: Date, toUtc: Date): Promise<BusyBlock[]> {
    return this.active()
      .filter((b) => b.staff_id === staffId && Date.parse(b.start) < toUtc.getTime() && Date.parse(b.end) > fromUtc.getTime())
      .map((b) => ({ start: b.start, end: b.end }));
  }

  async list(fromUtc: Date, toUtc: Date): Promise<Booking[]> {
    return this.active()
      .filter((b) => Date.parse(b.start) < toUtc.getTime() && Date.parse(b.end) > fromUtc.getTime())
      .sort((a, b) => a.start.localeCompare(b.start));
  }

  async create(booking: Booking): Promise<Booking> {
    this.store.data.bookings.push(booking);
    this.store.save();
    return booking;
  }

  async get(id: string): Promise<Booking | undefined> {
    return this.store.data.bookings.find((b) => b.id.toUpperCase() === id.toUpperCase());
  }

  async findByPhone(phone: string, fromUtc: Date): Promise<Booking[]> {
    return this.active()
      .filter((b) => b.customer_phone === phone && Date.parse(b.start) >= fromUtc.getTime())
      .sort((a, b) => a.start.localeCompare(b.start));
  }

  async cancel(id: string): Promise<Booking | undefined> {
    const b = await this.get(id);
    if (!b) return undefined;
    b.status = 'cancelled';
    this.store.save();
    return b;
  }

  async move(id: string, start: string, end: string, staffId: string): Promise<Booking | undefined> {
    const b = await this.get(id);
    if (!b) return undefined;
    Object.assign(b, { start, end, staff_id: staffId });
    this.store.save();
    return b;
  }
}
