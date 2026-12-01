// Shared types. Kept in one place so the rest of the code reads easily.

export type Lang = string; // "es", "ca", "fr", "en", ...
export type I18n = Record<Lang, string>;
export type Interval = [string, string]; // ["09:00", "20:30"] local time
export type WeekdayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface Service {
  id: string;
  name: string;
  translations?: I18n;
  aliases?: string[];
  duration_min: number;
  price: number;
  price_from?: boolean;
  bookable?: boolean;
  addon_only?: boolean;
  notes?: string;
}

export interface Combo {
  id: string;
  name: string;
  translations?: I18n;
  aliases?: string[];
  service_ids: string[];
  discount: number;
}

export interface Staff {
  id: string;
  name: string;
  service_ids?: string[];
  calendar_id?: string;
  bookable_by_name?: boolean;
  /** Informational: what this resource is. Default "person". */
  kind?: 'person' | 'table' | 'room' | 'bay';
  /** Tables mode: how many people fit. */
  seats?: number;
  /** Tables mode: smallest party this table is given to (keeps big tables for big groups). */
  min_party?: number;
}

/** What the caller books. See ARCHITECTURE.md §3.1. */
export type BookingMode = 'appointments' | 'tables' | 'requests';

export interface BusinessConfig {
  id: string;
  status: { stage: 'draft' | 'pilot' | 'live'; to_confirm: string[]; last_reviewed?: string };
  business: {
    name: string;
    type: string;
    description?: string;
    address: { street: string; postal_code: string; city: string; province: string; country: string; directions?: string };
    phone: string;
    whatsapp?: string;
    website?: string;
    instagram?: string;
    maps_url?: string;
    payment_methods?: string[];
    timezone: string;
    currency: string;
  };
  owner: { name: string; notify_to: string; notify_channel: 'whatsapp' | 'sms' | 'email'; notify_email?: string; language: Lang };
  languages: { default: Lang; supported: Lang[] };
  hours: {
    regular: Record<WeekdayKey, Interval[]>;
    exceptions?: { date: string; intervals: Interval[]; note?: string }[];
  };
  staff: Staff[];
  services: Service[];
  combos?: Combo[];
  booking_rules: {
    /** appointments (default) | tables (restaurants: party size + tables) | requests (staff confirms by hand). */
    mode?: BookingMode;
    /** Tables mode: party limits. Groups above max_online become a message for the manager. */
    party?: { min?: number; max_online: number };
    slot_step_min: number;
    min_notice_min: number;
    max_days_ahead: number;
    buffer_min: number;
    cancel_min_notice_hours: number;
    max_slots_offered: number;
    max_active_bookings_per_phone?: number;
    require_customer_name?: boolean;
    walk_ins?: string;
    extra_rules?: string[];
    /** Send customers a reminder the day before (scripts/reminders.ts). Default false. */
    send_reminders?: boolean;
  };
  human_handoff: {
    mode: 'transfer' | 'message_only';
    transfer_number?: string;
    transfer_hours?: Record<WeekdayKey, Interval[]>;
    transfer_when: string[];
    never_promise?: string[];
  };
  faqs: { q: string; a: string; confirmed?: boolean }[];
  scripts: {
    greeting: I18n;
    ai_disclosure: I18n;
    ai_disclosure_generic?: I18n;
    privacy_short: I18n;
    closing: I18n;
    confirmation_message: I18n;
    cancellation_message?: I18n;
    reminder_message?: I18n;
  };
  privacy: { recording: boolean; retention_days: number; privacy_url: string; controller: string };
  voice: {
    platform: 'vapi' | 'retell' | 'elevenlabs';
    clone_of_owner: boolean;
    owner_consent_signed: boolean;
    voice_id?: string;
    tts_model?: string;
    llm_model?: string;
    style_notes?: string;
  };
  telephony: {
    forwarding: 'busy_no_answer' | 'always' | 'no_answer' | 'none';
    no_answer_seconds?: number;
    provider: 'twilio' | 'telnyx' | 'platform';
    ai_number?: string;
    confirmation_channel?: 'whatsapp' | 'sms' | 'none';
    sms_sender_id?: string;
  };
  limits?: Partial<{
    max_call_seconds: number;
    silence_timeout_seconds: number;
    max_concurrent_calls: number;
    max_calls_per_caller_per_day: number;
    max_tool_calls_per_call: number;
    monthly_minutes_budget: number;
    max_bookings_per_call: number;
    max_messages_per_call: number;
    allowed_country_codes: string[];
    blocklist: string[];
  }>;
}

/** A booking as stored in any calendar backend. Times are UTC ISO strings. */
export interface Booking {
  id: string;
  business_id: string;
  staff_id: string;
  service_ids: string[];
  start: string; // UTC ISO
  end: string; // UTC ISO (includes buffer)
  customer_name: string;
  customer_phone?: string;
  language?: Lang;
  price: number;
  /** Tables mode: number of people. */
  party_size?: number;
  notes?: string;
  status: 'confirmed' | 'cancelled';
  created_at: string;
  call_id?: string;
}

export interface BusyBlock {
  start: string; // UTC ISO
  end: string; // UTC ISO
}

/** Who is calling, as far as the platform tells us. */
export interface CallContext {
  call_id: string;
  caller_phone?: string; // E.164, or undefined if withheld
  platform: string;
}

/** What every tool returns. `say` is a short hint for the voice agent. */
export interface ToolResult {
  ok: boolean;
  [key: string]: unknown;
}
