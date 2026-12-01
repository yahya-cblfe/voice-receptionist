// Builds each voice platform's agent configuration from a business config.
// Used by `npm run export` (writes files to paste) and `npm run push:elevenlabs` (sends them),
// so both always produce the same thing. Field names were checked against the official docs
// on 2026-11-14 (links per platform below). Placeholders like <WEBHOOK_SECRET> are replaced
// by you (or by the push script) — never commit real secrets into these files.

import type { BusinessConfig } from './types.ts';
import { renderSystemPrompt, firstMessage } from './prompt.ts';
import { PLATFORMS, neutralTools, openAiTools } from './platforms/index.ts';
import { limitsFor } from './guard.ts';

export type Platform = 'vapi' | 'retell' | 'elevenlabs' | 'generic';

/**
 * Default "brain" per platform: Claude Haiku 4.5 everywhere (same behaviour on every platform).
 * Each platform spells the id differently. Checked on the public docs 2026-11-25; see ARCHITECTURE.md §2/§6.
 * Override per tenant with voice.llm_model (e.g. "claude-sonnet-5-5" on ElevenLabs for messy calls).
 */
export const DEFAULT_LLM = {
  elevenlabs: 'claude-haiku-4-5',
  vapi: { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' },
  retell: 'claude-4.5-haiku',
} as const;

/** ElevenLabs TTS model that lists Catalan and is allowed for Agents (docs 2026-11-25). */
export const CATALAN_TTS_MODEL = 'eleven_v3_conversational';

/** es -> es-ES, ca -> ca-ES, fr -> fr-FR, en -> en-GB ... (Retell and some STT want locales). */
export function toLocale(lang: string): string {
  return ({ es: 'es-ES', ca: 'ca-ES', fr: 'fr-FR', en: 'en-GB', de: 'de-DE', it: 'it-IT', pt: 'pt-PT', nl: 'nl-NL', eu: 'eu-ES', gl: 'gl-ES', ar: 'ar-SA' } as Record<string, string>)[lang] ?? lang;
}

export interface AgentFiles {
  /** file name -> JSON content (or string for .md/.txt) */
  files: Record<string, unknown>;
  /** human steps to finish the setup in the platform's dashboard */
  steps: string[];
}

export function buildAgentFiles(cfg: BusinessConfig, platform: Platform, baseUrl: string): AgentFiles {
  const id = cfg.id;
  const base = baseUrl.replace(/\/$/, '');
  const lim = limitsFor(cfg);
  const prompt = renderSystemPrompt(cfg);
  const first = firstMessage(cfg);
  const tools = PLATFORMS[platform].exportTools(neutralTools(), base, id) as any[];
  const langs = cfg.languages.supported;
  const langNote = `Languages: ${langs.join(', ')}. Speech-to-text AND voice must support all of them (test Catalan with the exact voice/model).`;
  const common = { 'system-prompt.md': prompt, 'first-message.txt': `${first}\n` };
  const safety = `Set in the dashboard too: max ${lim.max_concurrent_calls} concurrent calls, prepaid credit with auto-recharge OFF, no outbound or international calls.`;

  if (platform === 'vapi') {
    // Docs: https://docs.vapi.ai/api-reference/assistants/create , https://docs.vapi.ai/server-url/server-authentication
    const assistant = {
      name: `${cfg.business.name} receptionist`.slice(0, 40),
      firstMessage: first,
      model: {
        // A pinned voice.llm_model is assumed to be an OpenAI id unless it starts with "claude".
        provider: cfg.voice.llm_model && !cfg.voice.llm_model.startsWith('claude') ? 'openai' : DEFAULT_LLM.vapi.provider,
        model: cfg.voice.llm_model ?? DEFAULT_LLM.vapi.model,
        messages: [{ role: 'system', content: prompt }],
        tools: [{ type: 'endCall' }, ...tools],
      },
      voice: { provider: '11labs', voiceId: cfg.voice.voice_id || '<VOICE_ID>' },
      // Deepgram nova-3 "multi" auto-detects language (Catalan included per Deepgram's language list).
      transcriber: { provider: 'deepgram', model: 'nova-3', language: 'multi' },
      server: { url: `${base}/b/${id}/vapi`, headers: { 'x-vapi-secret': '<WEBHOOK_SECRET>' } },
      serverMessages: ['tool-calls', 'end-of-call-report'],
      maxDurationSeconds: lim.max_call_seconds,
      silenceTimeoutSeconds: lim.silence_timeout_seconds,
    };
    return {
      files: { ...common, 'vapi-assistant.json': assistant, 'vapi-tools.json': tools },
      steps: [
        'Replace <WEBHOOK_SECRET> (2 places per tool + the assistant server) with the value from your .env, and <VOICE_ID> with your ElevenLabs voice id (add your ElevenLabs key in Vapi > Integrations first).',
        'Create the assistant with vapi-assistant.json (Dashboard > Assistants, or POST https://api.vapi.ai/assistant).',
        langNote,
        safety,
      ],
    };
  }

  if (platform === 'retell') {
    // Docs: https://docs.retellai.com/api-references/create-retell-llm , .../create-agent ,
    // https://docs.retellai.com/deprecation-notice/2026/07-31_legacy_multilingual_setting
    const llm = {
      begin_message: first,
      general_prompt: prompt,
      general_tools: [{ type: 'end_call', name: 'end_call', description: 'End the call politely when the caller is done.' }, ...tools],
      model: cfg.voice.llm_model ?? DEFAULT_LLM.retell,
    };
    const agent = {
      agent_name: `${cfg.business.name} receptionist`,
      response_engine: { type: 'retell-llm', llm_id: '<LLM_ID from step 1>' },
      voice_id: cfg.voice.voice_id || '<VOICE_ID>',
      // "multi" was removed on 2026-07-31 and never included Catalan: list the locales instead.
      language: langs.map(toLocale),
      // Query string is supported on Retell webhooks; X-Retell-Signature is also verified if RETELL_API_KEY is set.
      webhook_url: `${base}/b/${id}/retell/events?key=<WEBHOOK_SECRET>`,
      max_call_duration_ms: lim.max_call_seconds * 1000,
      end_call_after_silence_ms: Math.max(10_000, lim.silence_timeout_seconds * 1000),
    };
    return {
      files: { ...common, 'retell-llm.json': llm, 'retell-agent.json': agent, 'retell-tools.json': tools },
      steps: [
        '1. Create the Retell LLM from retell-llm.json (replace <WEBHOOK_SECRET> in the tool headers). Copy its llm_id.',
        '2. Create the agent from retell-agent.json with that llm_id, your <VOICE_ID> and the secret in webhook_url.',
        'Keep "Payload: args only" OFF on every custom function (we need call.from_number and call.call_id).',
        `${langNote} Use a speech-to-text that lists ca-ES (Deepgram or Soniox).`,
        safety,
      ],
    };
  }

  if (platform === 'elevenlabs') {
    // Docs: https://elevenlabs.io/docs/eleven-agents/customization/tools/server-tools ,
    // .../tools/system-tools , .../customization/language , .../workflows/post-call-webhooks
    const others = langs.filter((l) => l !== cfg.languages.default);
    const agent = {
      name: `${cfg.business.name} receptionist`,
      conversation_config: {
        agent: {
          first_message: first,
          language: cfg.languages.default,
          prompt: {
            prompt,
            llm: cfg.voice.llm_model ?? DEFAULT_LLM.elevenlabs,
            tool_ids: tools.map((t) => `<TOOL_ID of ${t.name}>`),
            built_in_tools: {
              end_call: { type: 'system', name: 'end_call', description: '', params: { system_tool_type: 'end_call' } },
              language_detection: {
                type: 'system',
                name: 'language_detection',
                description: `Call this IMMEDIATELY, before answering, whenever the caller's last message is in a different supported language (${langs.join(', ')}) than the one you are speaking, or they ask to switch. This applies at any moment of the call, even for a single sentence. Never keep answering in the old language.`,
                params: { system_tool_type: 'language_detection' },
              },
            },
          },
        },
        language_presets: Object.fromEntries(others.map((l) => [l, { overrides: { agent: { first_message: firstMessage(cfg, l) } } }])),
        // Catalan needs a TTS model that lists it: pin it automatically if the tenant did not.
        tts: { voice_id: cfg.voice.voice_id || '<VOICE_ID>', ...(cfg.voice.tts_model ? { model_id: cfg.voice.tts_model } : langs.includes('ca') ? { model_id: CATALAN_TTS_MODEL } : {}) },
        conversation: { max_duration_seconds: lim.max_call_seconds },
        turn: { silence_end_call_timeout: lim.silence_timeout_seconds },
      },
      platform_settings: {
        call_limits: { agent_concurrency_limit: lim.max_concurrent_calls },
        workspace_overrides: { webhooks: { post_call_webhook_id: '<WEBHOOK_ID from step 2>' } },
      },
    };
    const postCallWebhook = {
      settings: {
        auth_type: 'hmac',
        name: `${cfg.business.name} post-call`,
        webhook_url: `${base}/b/${id}/elevenlabs/post-call`,
        // Custom headers can only be set via the API (not the dashboard). Our server also accepts the
        // ElevenLabs-Signature HMAC if ELEVENLABS_WEBHOOK_SECRET is in .env.
        request_headers: { 'x-receptionist-secret': '<WEBHOOK_SECRET>' },
      },
    };
    return {
      files: { ...common, 'elevenlabs-tools.json': tools, 'elevenlabs-post-call-webhook.json': postCallWebhook, 'elevenlabs-agent.json': agent },
      steps: [
        '1. Create each tool in elevenlabs-tools.json (Agents > Tools > Add webhook tool, or the API) with <WEBHOOK_SECRET> filled in; note each tool id.',
        '2. Create the post-call webhook (elevenlabs-post-call-webhook.json, via API) and note its id; save the HMAC secret it shows as ELEVENLABS_WEBHOOK_SECRET in .env.',
        '3. Create the agent from elevenlabs-agent.json with the tool ids, webhook id and <VOICE_ID>. `npm run push:elevenlabs` can do steps 1-3 for you.',
        langNote,
        safety,
      ],
    };
  }

  return { files: { ...common, 'generic-tools.json': openAiTools() }, steps: ['Use generic-tools.json with any OpenAI-compatible agent; POST tool calls to /b/<id>/generic/tool/<name>.'] };
}
