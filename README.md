# Voice Receptionist: AI receptionist for local businesses

A multi-tenant AI phone receptionist for call-heavy local businesses (restaurants, clinics, workshops, salons, small hotels). It answers in Spanish, Catalan, English and French, checks real availability, books, moves or cancels appointments and table reservations, takes messages, confirms by WhatsApp, and sends the owner a summary of every call.

The voice layer (speech-to-text, turn-taking, barge-in, text-to-speech, telephony) is a hosted agent platform. **This repo is the part that must not get things wrong**: one JSON config per business, deterministic booking tools, calendar and messaging integrations, the owner dashboard, and the agent exports for each platform.

## Easy way to see it

No public live link (each deployment is per business). Everything below was produced locally in mock mode with the fictional demo businesses in `businesses/`.

**A simulated call** (`npm run sim -- demo-restaurant`): the caller books a table, the tools check and book it, a WhatsApp confirmation goes to the caller and a summary to the owner.

![Simulated call](docs/screenshots/demo-call.gif)

| Owner dashboard (per business, private link) | Admin overview (all businesses) |
|---|---|
| ![Owner dashboard](docs/screenshots/owner-dashboard.png) | ![Admin overview](docs/screenshots/admin-overview.png) |

Run it yourself in under a minute, with no accounts or keys:

```bash
node --version          # needs Node 23.6+ (runs TypeScript directly, zero dependencies)
npm test                # 107 tests
npm run sim             # type as the caller; /hangup ends the call
```

## Architecture

```mermaid
flowchart LR
    Caller(["Caller's phone"]) --> Tel["Phone number<br/>(forwarded)"]
    Tel --> Voice["Hosted voice agent<br/>ElevenLabs Agents / Vapi / Retell<br/>STT · LLM · TTS"]
    Voice -- "tool calls<br/>x-receptionist-secret" --> Server

    subgraph Server["This server (Node, TypeScript, no dependencies)"]
        Router["/b/&lt;business-id&gt;/&lt;platform&gt;/tool/*"]
        Tools["Booking tools<br/>check_availability · book · move · cancel<br/>take_message · send_confirmation · transfer"]
        Avail["Availability engine<br/>hours, shifts, staff/tables, capacity"]
        Guard["Guard: rate limits,<br/>secret check, validation"]
        Dash["Owner dashboard + admin"]
        Jobs["Daily digest · reminders<br/>monthly report · GDPR purge"]
    end

    Router --> Guard --> Tools --> Avail
    Tools --> Cal[("Google Calendar<br/>or mock calendar")]
    Tools --> Msg["Twilio WhatsApp / SMS"]
    Voice -- "post-call webhook" --> Server
    Server --> Store[("data/&lt;id&gt;.json<br/>calls, bookings, messages")]
    Config[("businesses/&lt;id&gt;.json<br/>validated by JSON schema")] --> Server
    Export["npm run export / push:elevenlabs"] --> Voice
    Owner(["Business owner"]) --> Dash
```

Key decisions (full reasoning in [ARCHITECTURE.md](ARCHITECTURE.md)):

- **The model never decides what is free or what it costs.** It calls the server's tools; availability, prices and double-booking protection are deterministic and tested.
- **One JSON file per business** (`businesses/<id>.json`), validated by `config/business.schema.json` and cross-field checks. Same code for every tenant.
- **Three booking modes**: `appointments` (staff + services with durations), `tables` (party size, smallest fitting table, shift hours) and `requests` (collect details for staff approval, e.g. hotels).
- **Platform-agnostic**: the same tool set is exported to ElevenLabs, Vapi, Retell or a generic format. Default brain is Claude Haiku 4.5 hosted by the voice platform, pinned in one constant with retirement checks.
- **Honest disclosure**: the agent always says it is an AI. An owner-voice clone is only mentioned when consent is signed and the clone is live (enforced in code and tests).
- **Privacy**: phone numbers are masked in the dashboard, data has a retention purge, dashboards use per-business signed links.

## Stack

Node.js 23.6+ running TypeScript natively (no build, no npm dependencies) · `node:test` · Google Calendar API · Twilio (WhatsApp/SMS) · ElevenLabs Agents, Vapi, Retell · Caddy + systemd for deployment · optional local Ollama model for the simulator.

## Repository layout

| Path | What it is |
|---|---|
| `src/server.ts`, `src/tools.ts`, `src/availability.ts` | HTTP server, booking tools, availability engine |
| `src/platforms/` | Adapters and exports for ElevenLabs, Vapi, Retell, generic |
| `src/calendar/` | Google Calendar and mock calendar |
| `src/dashboard.ts`, `src/admin.ts` | Owner dashboard and admin overview |
| `src/sim/` | Simulator brains (rule-based, or a local LLM) |
| `scripts/` | Simulator, config check, agent export, digest, reminders, monthly report, purge |
| `businesses/` | `_template.json` and five fictional demo businesses |
| `config/business.schema.json` | JSON schema for a business config |
| `deploy/` | Caddyfile, systemd unit, deploy notes |
| `legal/` | Spanish privacy notice and go-live checklist templates |
| `test/` | 107 tests |

## Setup

```bash
cp .env.example .env                 # placeholders only; mock mode needs nothing filled in
cp businesses/_template.json businesses/my-business.json   # then edit it
npm run check -- my-business         # validates config + go-live checklist
npm start                            # http://localhost:8787
npm run export -- my-business --platform elevenlabs --base-url https://your-server.example.com
```

Live mode (`RECEPTIONIST_MODE=live`) needs `WEBHOOK_SECRET`, Google Calendar and Twilio credentials, all read from `.env`, which is git-ignored. See `deploy/README.md`.

## What is not in this repo

Real client configurations, call data (`data/`), generated agent exports (`out/`), `.env`, sales material and client-specific voice-clone documents were left out. All businesses, names and phone numbers here are fictional.
