// Creates (or updates) your ElevenLabs Agent from businesses/<id>.json, so you can
// talk to it in the browser.
//
//   node scripts/push-elevenlabs.ts <business-id> --base-url https://your-server [--apply] [--agent-id ID]
//
// By DEFAULT this is a DRY RUN: it only prints the requests it WOULD send. Nothing is sent.
//   --apply        really send them (needs ELEVENLABS_API_KEY in .env)
//   --agent-id ID  update that existing agent instead of creating a new one
//   --base-url     the public HTTPS address of `npm start` (e.g. a Cloudflare quick tunnel)
//
// What you need in ai-receptionist/.env (never paste these into a chat):
//   ELEVENLABS_API_KEY=...   your ElevenLabs API key. Only sent to api.elevenlabs.io, never printed.
//   WEBHOOK_SECRET=...       optional. If set, ElevenLabs must send it to your server. Store the same
//                            value in ElevenLabs as a workspace secret named "receptionist_webhook_secret"
//                            (you type it there yourself). This script only looks up that secret's id.
//
// The agent payload comes from src/agent-config.ts, the same builder `npm run export` uses.
//
// Docs used (read 2026-11-14):
//   https://elevenlabs.io/docs/llms.txt  and  https://elevenlabs.io/docs/eleven-agents/api-reference/llms.txt
//   https://elevenlabs.io/docs/api-reference/authentication                      header "xi-api-key"
//   https://elevenlabs.io/docs/eleven-agents/api-reference/agents/create          POST  /v1/convai/agents/create
//   https://elevenlabs.io/docs/eleven-agents/api-reference/agents/update          PATCH /v1/convai/agents/{agent_id}
//   https://elevenlabs.io/docs/eleven-agents/api-reference/tools/create           POST  /v1/convai/tools
//   https://elevenlabs.io/docs/eleven-agents/api-reference/tools/update           PATCH /v1/convai/tools/{tool_id}
//   https://elevenlabs.io/docs/eleven-agents/api-reference/tools/list             GET   /v1/convai/tools?used_by_agent_id=
//   https://elevenlabs.io/docs/eleven-agents/api-reference/workspace/secrets/list GET   /v1/convai/secrets?search=
//   https://elevenlabs.io/docs/eleven-agents/customization/tools/webhook-tools
//   https://elevenlabs.io/docs/eleven-agents/customization/tools/tool-configuration/editing-tools
//   https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/end-call
//   https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/language-detection
//   https://elevenlabs.io/docs/eleven-agents/customization/voice/customization/language
//   https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables
//   https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks
//
// API shape notes (all from the docs above; src/agent-config.ts follows them):
//   - Webhook tools are workspace records: created with /v1/convai/tools, attached by id in
//     conversation_config.agent.prompt.tool_ids. Inline prompt.tools is marked deprecated.
//   - end_call / language_detection go in prompt.built_in_tools with params.system_tool_type.
//   - language_presets live inside conversation_config, as { overrides: { agent: { first_message } } }.
//   - A parameter filled from a dynamic variable (caller_phone, call_id) must not also have a description.
//   - The secret header is { secret_id } (a reference), never the secret itself.
//   - post_call_webhook_url is not in the API. Post-call webhooks are workspace webhooks (HMAC) set in
//     the dashboard (Agents > Settings), or per agent with workspace_overrides.webhooks.post_call_webhook_id.
//     Not set here: not needed for a browser voice test.
//
// VERIFY (not confirmed in the docs, check on the first real run):
//   - Parameters without a description get a generated one (the docs say each parameter needs exactly one
//     value source; unclear whether an empty description is refused).
//   - Catalan ("ca") accepted as a language preset, and spoken well by the chosen TTS model.
//   - Where the dashboard lets you create a workspace secret (the API side is confirmed).
//   - PATCH agent keeps the fields we do not send (it is documented as "patches", not "replaces").

import { parseArgs } from 'node:util';
import { loadEnv } from '../src/app.ts';
import { loadBusiness } from '../src/config.ts';
import { buildAgentFiles } from '../src/agent-config.ts';
import { PLATFORMS, neutralTools } from '../src/platforms/index.ts';
import type { BusinessConfig } from '../src/types.ts';

const API = 'https://api.elevenlabs.io';
const SECRET_NAME = 'receptionist_webhook_secret';
const PLACEHOLDER_BASE = 'https://YOUR-SERVER.example.com';
const USAGE = `Usage: node scripts/push-elevenlabs.ts <business-id> --base-url https://your-server [--apply] [--agent-id ID]
  Without --apply it only prints what it would send (dry run).`;

/** One HTTP request we plan to send (used for the dry-run printout). */
interface Step {
  method: string;
  path: string;
  why: string;
  body?: unknown;
}

/** An HTTP error from ElevenLabs, with the response text (the key is removed from it). */
class ApiError extends Error {
  status: number;
  body: string;
  constructor(method: string, path: string, status: number, body: string) {
    super(`${method} ${path} -> HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

// ---------- building the payload (no network) ----------

/** Turns the adapter's tool definitions into what POST /v1/convai/tools accepts. */
function buildTools(id: string, base: string, secretRef: unknown): any[] {
  const raw = PLATFORMS.elevenlabs.exportTools(neutralTools(), base, id) as any[];
  return raw.map((original) => {
    const tool = structuredClone(original);
    const schema = tool.api_schema;
    // Secret header: a reference to an ElevenLabs workspace secret, or no header at all.
    if (secretRef === undefined) delete schema.request_headers;
    else schema.request_headers = { 'x-receptionist-secret': secretRef };
    for (const [name, prop] of Object.entries<any>(schema.request_body_schema.properties)) {
      if (prop.dynamic_variable) {
        delete prop.description; // filled by ElevenLabs, not by the LLM
        continue;
      }
      // VERIFY: give every LLM-filled parameter a description (one value source each).
      if (!prop.description) prop.description = name.replaceAll('_', ' ') + (prop.enum ? ` (one of: ${prop.enum.join(', ')})` : '');
      if (prop.items && !prop.items.description) prop.items.description = `One item of ${name}`;
    }
    return tool;
  });
}

/**
 * The agent itself, from the SAME builder as `npm run export` (src/agent-config.ts), so the file you
 * can read in out/<id>/elevenlabs/ and what this script sends are always identical, except that:
 * real tool ids replace the placeholders, an empty voice_id means "ElevenLabs default voice",
 * and the post-call webhook id is left out (create the workspace webhook separately, see STEPS.txt).
 */
function buildAgent(cfg: BusinessConfig, toolIds: string[], base: string): Record<string, unknown> {
  const agent: any = structuredClone(buildAgentFiles(cfg, 'elevenlabs', base).files['elevenlabs-agent.json']);
  agent.conversation_config.agent.prompt.tool_ids = toolIds;
  if (!cfg.voice.voice_id) delete agent.conversation_config.tts.voice_id;
  delete agent.platform_settings.workspace_overrides;
  return agent;
}

// ---------- safety checks (no network) ----------

function voiceCheck(cfg: BusinessConfig, problems: string[], warnings: string[]): void {
  const v = cfg.voice;
  if (v.clone_of_owner && !v.owner_consent_signed) {
    if (v.voice_id) {
      problems.push(
        `voice.clone_of_owner is true but voice.owner_consent_signed is false.\n` +
          `   A cloned voice of ${cfg.owner.name} must not be used before the voice-clone consent is signed\n` +
          `   (legal/01-consentimiento-clonacion-voz.md). Get it signed, then set "owner_consent_signed": true.\n` +
          `   Testing with YOUR OWN cloned voice? Use your own test config (clone_of_owner: false), not this business.`,
      );
    } else {
      warnings.push('voice.voice_id is empty: the agent will use the ElevenLabs default voice (no clone). The voice-clone consent (legal/01) is still unsigned.');
    }
  } else if (!v.voice_id) {
    warnings.push('voice.voice_id is empty: the agent will use the ElevenLabs default voice.');
  }
  if (v.platform !== 'elevenlabs') warnings.push(`voice.platform is "${v.platform}" in the config, not "elevenlabs".`);
}

function baseUrlCheck(base: string, given: boolean, problems: string[]): void {
  if (!given) {
    problems.push(`No --base-url given. ElevenLabs needs the public HTTPS address of your server (npm start),\n   e.g. a Cloudflare quick tunnel: cloudflared tunnel --url http://localhost:8787`);
    return;
  }
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    problems.push(`--base-url "${base}" is not a valid URL.`);
    return;
  }
  if (url.protocol !== 'https:') problems.push('--base-url must start with https:// (ElevenLabs calls it over the internet).');
  if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(url.hostname) || url.hostname.endsWith('.local')) {
    problems.push(`--base-url points at your own computer (${url.hostname}); ElevenLabs cannot reach it. Use a tunnel URL.`);
  }
}

// ---------- talking to ElevenLabs (only with --apply) ----------

function makeApi(key: string) {
  return async function api(method: string, path: string, body?: unknown): Promise<any> {
    let res: Response;
    try {
      res = await fetch(API + path, {
        method,
        headers: { 'xi-api-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new Error(`Could not reach ${API} (${method} ${path}): ${(e as Error).message}. Check your internet connection.`);
    }
    const text = (await res.text()).replaceAll(key, '<redacted>');
    if (!res.ok) throw new ApiError(method, path, res.status, text);
    return text ? JSON.parse(text) : {};
  };
}

function explain(e: ApiError): void {
  console.error(`\nElevenLabs answered ${e.message}`);
  if (e.status === 401 || e.status === 403) {
    console.error('The API key was refused. Check ELEVENLABS_API_KEY in .env: the whole key, no quotes or spaces,');
    console.error('and that the key is allowed to write ElevenAgents (agents and tools). Never paste the key in chat.');
  } else if (e.status === 422) {
    console.error('ElevenLabs did not accept the data. In the body below, "loc" says which field and "msg" says why.');
    console.error('Fields marked VERIFY at the top of scripts/push-elevenlabs.ts are the usual suspects.');
  } else if (e.status === 404) {
    console.error('Not found. If you passed --agent-id, check the id (Agents list in the ElevenLabs dashboard).');
  }
  let pretty = e.body;
  try {
    pretty = JSON.stringify(JSON.parse(e.body), null, 2);
  } catch {
    // not JSON: print as is
  }
  console.error('Response body:\n' + (pretty.length > 4000 ? pretty.slice(0, 4000) + '\n... (cut)' : pretty || '(empty)'));
}

/** Reads every page of a list endpoint that returns { <field>: [...], next_cursor }. */
async function listAll(api: ReturnType<typeof makeApi>, path: string, field: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await api('GET', path + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''));
    out.push(...(r[field] ?? []));
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  return out;
}

// ---------- main ----------

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { apply: { type: 'boolean' }, 'agent-id': { type: 'string' }, 'base-url': { type: 'string' }, help: { type: 'boolean' } },
    });
  } catch (e) {
    console.error((e as Error).message);
    console.error(USAGE);
    return 1;
  }
  const { positionals, values } = parsed;
  const id = positionals[0];
  if (values.help || !id) {
    console.error(USAGE);
    return values.help ? 0 : 1;
  }
  const apply = values.apply === true;
  const agentId = values['agent-id'];
  const base = (values['base-url'] ?? PLACEHOLDER_BASE).replace(/\/+$/, '');

  loadEnv(); // reads ai-receptionist/.env into process.env (the key is never printed)
  let cfg: BusinessConfig;
  try {
    cfg = loadBusiness(id);
  } catch (e) {
    console.error(`Could not load businesses/${id}.json: ${(e as Error).message}`);
    return 1;
  }

  const problems: string[] = [];
  const warnings: string[] = [];
  voiceCheck(cfg, problems, warnings);
  baseUrlCheck(base, values['base-url'] !== undefined, problems);

  // ----- DRY RUN: print the plan and stop -----
  if (!apply) {
    const secretPlaceholder = { secret_id: `<id of your ElevenLabs secret "${SECRET_NAME}" (looked up with --apply)>` };
    const tools = buildTools(id, base, secretPlaceholder);
    const steps: Step[] = [{ method: 'GET', path: `/v1/convai/secrets?search=${SECRET_NAME}`, why: `find the id of the secret "${SECRET_NAME}" (read-only; its value never leaves ElevenLabs)` }];
    if (agentId) steps.push({ method: 'GET', path: `/v1/convai/tools?used_by_agent_id=${agentId}&page_size=100`, why: 'find tools already attached to this agent, to update them instead of duplicating (read-only)' });
    for (const t of tools) {
      steps.push({
        method: 'POST',
        path: '/v1/convai/tools',
        why: `create webhook tool "${t.name}"` + (agentId ? ` (or PATCH /v1/convai/tools/<its id> if the agent already has a "${t.name}" tool)` : ''),
        body: { tool_config: t },
      });
    }
    const agentBody = buildAgent(cfg, tools.map((t) => `<id of tool ${t.name}, from the step above>`), base);
    if (agentId) steps.push({ method: 'PATCH', path: `/v1/convai/agents/${agentId}`, why: 'update the agent', body: agentBody });
    else steps.push({ method: 'POST', path: '/v1/convai/agents/create', why: 'create the agent', body: agentBody });

    console.log(`DRY RUN for "${id}": nothing is sent. Planned requests (header on each: xi-api-key: <ELEVENLABS_API_KEY from .env>):\n`);
    steps.forEach((s, i) => {
      console.log(`--- ${i + 1}/${steps.length}: ${s.why}`);
      console.log(`${s.method} ${API}${s.path}`);
      if (s.body !== undefined) console.log(JSON.stringify(s.body, null, 2));
      console.log('');
    });
    for (const w of warnings) console.log(`Warning: ${w}`);
    for (const p of problems) console.log(`--apply would be REFUSED: ${p}`);
    console.log(`ELEVENLABS_API_KEY in .env: ${process.env.ELEVENLABS_API_KEY ? 'found' : 'NOT found (needed for --apply)'}`);
    console.log('\nTo really send this, run the same command with --apply.');
    return 0;
  }

  // ----- APPLY: every check that needs no network comes first -----
  for (const w of warnings) console.log(`Warning: ${w}`);
  if (problems.length) {
    for (const p of problems) console.error(`Refusing to --apply: ${p}`);
    return 1;
  }
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  if (!key) {
    console.error('Missing ELEVENLABS_API_KEY. Put ELEVENLABS_API_KEY=... in ai-receptionist/.env');
    console.error('(create the key in the ElevenLabs dashboard under Developers > API keys). Never paste it in chat.');
    return 1;
  }

  const api = makeApi(key);
  const created: string[] = []; // printed if something fails half-way, so nothing is lost
  try {
    // 1. Secret header for the tools (a reference only).
    const secrets = await listAll(api, `/v1/convai/secrets?search=${encodeURIComponent(SECRET_NAME)}&page_size=100`, 'secrets');
    const found = secrets.find((s) => s.name === SECRET_NAME);
    let secretRef: unknown;
    if (found) {
      secretRef = { secret_id: found.secret_id };
      console.log(`Using ElevenLabs secret "${SECRET_NAME}" for the x-receptionist-secret header.`);
    } else if (process.env.WEBHOOK_SECRET) {
      console.error(`Refusing: WEBHOOK_SECRET is set in .env, but ElevenLabs has no secret named "${SECRET_NAME}",`);
      console.error('so every tool call would be rejected by your server. In the ElevenLabs dashboard, add a workspace');
      console.error(`secret named "${SECRET_NAME}" with the same value as WEBHOOK_SECRET (type it there yourself), then rerun.`);
      console.error('(Or remove WEBHOOK_SECRET from .env for a mock-mode test.)');
      return 1;
    } else {
      console.log('Warning: no WEBHOOK_SECRET and no ElevenLabs secret: tools will call your server without a secret (mock testing only).');
    }
    const tools = buildTools(id, base, secretRef);
    const ours = new Set(tools.map((t) => t.name));

    // 2. With --agent-id: reuse the tools already attached to that agent.
    const existing = new Map<string, string>(); // tool name -> tool id
    const keepIds: string[] = []; // other tools attached by hand in the dashboard: kept
    if (agentId) {
      const attached = await listAll(api, `/v1/convai/tools?used_by_agent_id=${encodeURIComponent(agentId)}&page_size=100`, 'tools');
      for (const t of attached) {
        const name = t.tool_config?.name;
        if (ours.has(name) && t.tool_config?.type === 'webhook') {
          if (!existing.has(name)) existing.set(name, t.id);
          else console.log(`Note: a duplicate "${name}" tool (${t.id}) will be detached from the agent (not deleted).`);
        } else {
          keepIds.push(t.id);
        }
      }
    }

    // 3. Create or update each webhook tool.
    const toolIds: string[] = [];
    for (const t of tools) {
      const tid = existing.get(t.name);
      if (tid) {
        await api('PATCH', `/v1/convai/tools/${encodeURIComponent(tid)}`, { tool_config: t });
        console.log(`Updated tool ${t.name} (${tid})`);
        toolIds.push(tid);
      } else {
        const r = await api('POST', '/v1/convai/tools', { tool_config: t });
        console.log(`Created tool ${t.name} (${r.id})`);
        created.push(`tool ${t.name}: ${r.id}`);
        toolIds.push(r.id);
      }
    }

    // 4. Create or update the agent.
    const body = buildAgent(cfg, [...toolIds, ...keepIds], base);
    let finalId: string;
    if (agentId) {
      await api('PATCH', `/v1/convai/agents/${encodeURIComponent(agentId)}`, body);
      finalId = agentId;
      console.log(`\nUpdated agent ${finalId}.`);
    } else {
      const r = await api('POST', '/v1/convai/agents/create', body);
      finalId = r.agent_id;
      console.log(`\nCreated agent ${finalId}.`);
    }
    console.log(`Agent id: ${finalId}   (not a secret)`);
    console.log('Write it down, e.g. as a line ELEVENLABS_AGENT_ID=... in your .env or in your notes.');
    console.log(`Next time run with --agent-id ${finalId} so it UPDATES this agent instead of creating a second one.`);
    console.log(`Talk to it in your browser: https://elevenlabs.io/app/talk-to?agent_id=${finalId}`);
    console.log('Keep `npm start` and your tunnel running during the test, or the booking tools will fail.');
    return 0;
  } catch (e) {
    if (e instanceof ApiError) explain(e);
    else console.error(`\n${(e as Error).message}`);
    if (created.length) console.error(`\nAlready created before the error (find them in the dashboard under Tools):\n  ${created.join('\n  ')}`);
    return 1;
  }
}

process.exitCode = await main();
