# Architecture — reusable multi-tenant voice receptionist

Written 25 Nov 2026 on branch `ai/reusable-template-20261125`, before the code changes it describes.

## 1. Decision summary

| Layer | Choice | Why (short) |
|---|---|---|
| Realtime voice (STT, turn-taking, barge-in, TTS, telephony bridge) | **ElevenLabs Agents** (unchanged) | Already integrated and tested (`src/platforms/elevenlabs.ts`, `scripts/push-elevenlabs.ts`). Rebuilding turn-taking/barge-in/TTS ourselves is weeks of work and adds latency. |
| Default LLM ("brain") on ElevenLabs | **`claude-haiku-4-5`** (Claude Haiku 4.5, hosted by ElevenLabs) | See §2. Replaces `gemini-2.5-flash`, which ElevenLabs removes on 30 Nov 2026 (Google retires it 1 Dec 2026). |
| Optional upgrade | `voice.llm_model: "claude-sonnet-5-5"` (Claude Sonnet 5.5, listed by ElevenLabs) | Messy multi-step calls (moving 2 bookings, groups, complaints). Slower and several times the per-minute LLM cost. |
| Vapi export default | `provider: "anthropic"`, `model: "claude-haiku-4-5-20251001"` | Same brain on every platform → same behaviour in tests. See §6 for the doc check. |
| Retell export default | `model: "claude-4.5-haiku"` (Retell's own id string) | Same reason. See §6. |
| Catalan TTS on ElevenLabs Agents | `voice.tts_model: "eleven_v3_conversational"` for tenants that support `ca` | Only `eleven_v3` / `eleven_v3_conversational` list Catalan on the models page, and only the conversational one is allowed for Agents (§6). |
| Booking logic, availability, prices | **This server** (provider-agnostic tools) | The model never decides what is free or what it costs; it asks the server. This is the part that loses money if wrong, so it stays deterministic and tested. |
| Voice for demos | **Stock** ElevenLabs Spanish/Catalan voice | No owner-clone without signed consent (`owner_consent_signed` stays false in every demo). |

**Not chosen: a from-scratch Claude-API voice pipeline** (our own STT → Claude → TTS loop over Twilio Media
Streams). We would have to re-implement endpointing, barge-in, jitter buffers and streaming TTS, it would add
round-trip latency, and it needs a new `ANTHROPIC_API_KEY` we are not creating today. Revisit only if a client
needs on-prem/EU-only processing that no platform offers.

**Not chosen: silently following ElevenLabs' auto-migration** of `gemini-2.5-flash` to Gemini 3.5 Flash.
That would work, but it means the brain changes under us without a test run. We pick the model deliberately and
pin it in the export.

## 2. Why Claude Haiku 4.5 as the default brain

1. **Latency class.** A phone receptionist needs the first token fast; Haiku is the low-latency Claude tier.
2. **Tool calling and instruction-following** in Spanish and Catalan. The expensive failure for a receptionist
   is *inventing a slot or a price*. Our prompt forbids it and the tools refuse bad bookings, but the model
   still has to call the tool instead of improvising, and Haiku 4.5 is strong at that.
3. **No new secret.** ElevenLabs hosts Claude models natively, billed through the ElevenLabs account. We do not
   create or store an Anthropic key.
4. **Cost.** Sonnet/Opus are better on hard cases but cost several times more per minute; a shop that misses
   20 calls a day does not need them. Upgrade per tenant with `voice.llm_model`.
5. The owner asked to leave Gemini 2.5 Flash; picking Claude is a deliberate choice, not a fallback.

**Do not use Sonnet 4.5 as the upgrade:** Anthropic deprecated `claude-sonnet-4-5` (retirement 30 Nov 2026,
replacement `claude-sonnet-5-5`). It is in `RETIRED_LLMS`, so `npm run check` flags any tenant that pins it.

**Watch item — Haiku 4.5's own horizon.** Anthropic's deprecations page (read 25 Nov 2026) shows
`claude-haiku-4-5-20251001 | Active | Not sooner than October 15, 2026`. That date has passed but no retirement
is announced, and Anthropic promises ≥ 60 days' notice, so Haiku 4.5 is safe until at least late January 2027.
`claude-haiku-5-5` is Active ("not sooner than October 7, 2027") and already appears in the ElevenLabs
create-agent API enum, **but not yet in ElevenLabs' displayed model list**. Plan: switch `DEFAULT_LLM` to
`claude-haiku-5-5` once ElevenLabs lists it in the docs and a test call in Spanish and Catalan passes. Until
then Haiku 4.5 is the documented, listed choice.

Risk: model ids get renamed/retired. Mitigation: the default lives in **one constant**
(`DEFAULT_LLM` in `src/agent-config.ts`), every tenant can override it, and `npm run check` warns when a tenant
pins a model in `RETIRED_LLMS`.

## 3. Multi-tenant model

- **One JSON file per tenant**: `businesses/<id>.json`, validated by `config/business.schema.json` plus
  cross-field checks in `src/config.ts`. Same code for every tenant; routes are `/b/<id>/...`.
- Per-tenant data in `data/<id>.json` (mock calendar, calls, messages; gitignored). Live calendar per tenant
  through `staff[].calendar_id` (Google).
- **Default demo** for the simulator is `demo-restaurant`.

### 3.1 Booking modes (new: `booking_rules.mode`)

Different verticals book different things. One field picks the shape; the tools stay the same six.

| Mode | What a "resource" is | What the caller books | Verticals |
|---|---|---|---|
| `appointments` (default; unchanged behaviour) | a person/chair/box/bay (`staff[]`) | a service with a duration, with a person if they ask | salons, dentists, clinics, physios, workshops, gestorías |
| `tables` | a **table** (`staff[]` entries with `seats`, optional `min_party`) | a table for **N people** for a fixed sitting time, inside service shifts (hours = shifts) | restaurants, bars with reservations |
| `requests` | none | nothing is confirmed on the call: the agent collects the details and files a **request** for staff (via `take_message`) | hotels (rooms need a PMS + payment), anything where the owner must approve |

Rules for `tables`:
- `party_size` is required (tools return `need_party_size` if missing). The smallest free table with
  `seats >= party_size` and `min_party <= party_size` is chosen, so a couple never blocks a table for 8.
- `booking_rules.party.max_online`: groups above it are **not** booked by the AI; the tool returns
  `group_too_large` and the agent takes a message for the manager (big groups need menus/deposits).
- Prices are not read out for tables (`price: 0` services are spoken as no price).
- Sitting length = the service duration (e.g. `mesa` 105 min lunch); the last start is closing minus sitting,
  like appointments, so "hours" can be written as kitchen shifts.
- Table combining (two 2-tops into a 4) is **not** modelled; list the combined table as its own resource with
  a note, or keep big groups to messages. Honest limit, written down.

Rules for `requests`: `check_availability`/`book_appointment` return `requests_only` with an instruction to
collect name, dates, party/need and callback number and call `take_message` with `urgent:false`. The owner
confirms by hand. No fake "you're booked".

### 3.2 Booking backends

`CalendarAdapter` (`src/calendar/types.ts`) stays the single seam:

| Backend | Status | Notes |
|---|---|---|
| `mock` (JSON file) | done, default | Used by sim and tests. Works for all modes. |
| `google` (Google Calendar, one calendar per resource) | done for appointments | For `tables`, one calendar per table works but is clumsy; fine for ≤ 10 tables. |
| CoverManager / TheFork / Doctoralia / clinic PMS | **not built** | Would be new adapters implementing the same 7 methods. Needs each vendor's partner API access; listed as the next step for restaurants/clinics. |

The backend is still chosen by `.env` (`CALENDAR=mock|google`); a per-tenant override is not needed until a second
real backend exists.

## 4. Schema additions (kept minimal)

- `booking_rules.mode`: `"appointments" | "tables" | "requests"` (optional, default `appointments`).
- `booking_rules.party`: `{ "min": 1, "max_online": 8 }` (tables only).
- `staff[].seats`, `staff[].min_party` (tables only), `staff[].kind` (`person|table|room|bay`, informational).
- `Booking.party_size` (stored, shown on the dashboard and in the owner summary).
- Tool args: `party_size` on `check_availability` and `book_appointment`.

Nothing else in the schema changes, so old tenant files stay valid.

## 5. Demo tenants (fictional)

| id | Vertical | Mode | Languages |
|---|---|---|---|
| `demo-restaurant` | Restaurant (Empordà cuisine, lunch + dinner shifts) | `tables` | es, ca, fr, en |
| `demo-dental` | Dental clinic (2 dentists + hygienist, emergencies → human) | `appointments` | es, ca, en, fr |
| `demo-taller` | Car workshop (2 bays, pre-ITV, oil change, tyres) | `appointments` | es, ca, fr |
| `demo-hotel` | Small hotel (room requests only) | `requests` | es, ca, en, fr |

All names, addresses and numbers are invented (`+346000000xx` style, "Carrer de l'Exemple"). No real people.

## 6. Provider facts and how they were checked

Public docs only, no API calls, 25 Nov 2026. See `docs/providers-and-pricing.md` for the full table; the
items that drive code defaults:

All read on the live public pages on 25 Nov 2026 (automated fetch; re-check the strings before a real push):

| Fact | Source | Seen? |
|---|---|---|
| `gemini-2.5-flash` and `-lite` "deprecated and will be removed on November 30, 2026"; agents migrated in stages from 15 Nov to `gemini-3.5-flash(-lite)` | https://elevenlabs.io/docs/agents-platform/customization/llm | seen |
| ElevenLabs `prompt.llm` enum includes `claude-haiku-4-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` (Haiku 5.5 in the API enum only, not the displayed list) | https://elevenlabs.io/docs/api-reference/agents/create | seen |
| Anthropic: Haiku 4.5 Active; Sonnet 4.5 Deprecated, retires 30 Nov 2026 → `claude-sonnet-5-5`; Haiku 5.5 / Sonnet 5.5 Active | https://platform.claude.com/docs/en/about-claude/model-deprecations | seen |
| Catalan (ca) listed only for `eleven_v3` and `eleven_v3_conversational`; not for `eleven_multilingual_v2`, `eleven_flash_v2_5`, `eleven_turbo_v2_5` | https://elevenlabs.io/docs/models | seen |
| Agents `tts.model_id` enum: `eleven_turbo_v2(_5)`, `eleven_flash_v2(_5)`, `eleven_multilingual_v2`, `eleven_v3_conversational`, `eleven_v4`, `eleven_v4_turbo` (default) | create-agent API reference | seen; **Catalan support of `eleven_v4*` not verified** |
| Vapi Anthropic id `claude-haiku-4-5-20251001` (dated form; bare alias not shown) | https://docs.vapi.ai/providers/model/anthropic.md | seen |
| Retell `claude-4.5-haiku` (version-first naming) | https://docs.retellai.com/api-references/create-retell-llm | seen |

Consequence in code: the ElevenLabs export pins `tts.model_id: "eleven_v3_conversational"` whenever a tenant
supports `ca` and has not pinned a TTS model (the agent default `eleven_v4_turbo` is not documented as
Catalan-capable); `npm run check` warns if a Catalan tenant pins a model that does not list Catalan. A real test call with the exact stock voice is still required before go-live.

## 7. Future custom Claude endpoint (placeholders only)

If a tenant ever needs our own Claude endpoint (e.g. Vapi "custom-llm" or the simulator's `--brain llm`
against a hosted model), the variables are already read by `src/sim/llm-brain.ts`:

```
LLM_URL=        # OpenAI-compatible base URL
LLM_API_KEY=    # never commit; not created today
LLM_MODEL=      # e.g. claude-haiku-4-5
```

They are listed (empty) in `.env.example`. Nothing fills them today.

## 8. What stays out of scope today

No live calls, no provider API calls, no `push:elevenlabs --apply`, no tunnels, no local LLM runs. Everything
is verified with `npm test`, `npm run check`, `npm run sim` (rules brain, mock mode) and `npm run export`.
