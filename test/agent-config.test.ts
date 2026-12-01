// Locks in the platform config shapes checked against the official docs on 2026-11-14.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentFiles, toLocale } from '../src/agent-config.ts';
import { demoConfig } from './helpers.ts';

const cfg = demoConfig();
const BASE = 'https://ia.example.com';

test('every platform builds, embeds the prompt and points tools at our server', () => {
  for (const p of ['vapi', 'retell', 'elevenlabs', 'generic'] as const) {
    const { files, steps } = buildAgentFiles(cfg, p, BASE);
    assert.ok(String(files['system-prompt.md']).includes(cfg.business.name), p);
    assert.ok(steps.length > 0, p);
    if (p !== 'generic') assert.ok(JSON.stringify(files).includes(`${BASE}/b/demo-salon/`), p);
  }
});

test('Vapi: secret header on the assistant AND on every tool; endCall is a tool', () => {
  const { files } = buildAgentFiles(cfg, 'vapi', BASE);
  const a = files['vapi-assistant.json'] as any;
  assert.equal(a.server.headers['x-vapi-secret'], '<WEBHOOK_SECRET>');
  assert.equal(a.endCallFunctionEnabled, undefined);
  assert.ok(a.model.tools.some((t: any) => t.type === 'endCall'));
  for (const t of files['vapi-tools.json'] as any[]) assert.equal(t.server.headers['x-vapi-secret'], '<WEBHOOK_SECRET>');
});

test('Retell: no deprecated "multi"; locales listed (Catalan included); prompt lives on the LLM', () => {
  const { files } = buildAgentFiles(cfg, 'retell', BASE);
  const agent = files['retell-agent.json'] as any;
  const llm = files['retell-llm.json'] as any;
  assert.deepEqual(agent.language, ['es-ES', 'ca-ES', 'fr-FR', 'en-GB']);
  assert.equal(agent.general_prompt, undefined);
  assert.equal(agent.response_engine.type, 'retell-llm');
  assert.ok(llm.general_prompt.length > 100);
  assert.ok(agent.end_call_after_silence_ms >= 10_000);
  assert.equal(toLocale('ca'), 'ca-ES');
});

test('ElevenLabs: tools by id, built-in system tools, language presets inside conversation_config, dynamic vars without description', () => {
  const { files } = buildAgentFiles(cfg, 'elevenlabs', BASE);
  const agent = files['elevenlabs-agent.json'] as any;
  const prompt = agent.conversation_config.agent.prompt;
  assert.equal(prompt.tools, undefined); // deprecated
  assert.equal(prompt.tool_ids.length, 6);
  assert.equal(prompt.built_in_tools.language_detection.params.system_tool_type, 'language_detection');
  assert.ok(agent.conversation_config.language_presets.ca.overrides.agent.first_message.length > 10);
  assert.equal(agent.language_presets, undefined);
  assert.equal(agent.platform_settings.post_call_webhook_url, undefined);
  for (const t of files['elevenlabs-tools.json'] as any[]) {
    const props = t.api_schema.request_body_schema.properties;
    assert.deepEqual(props.caller_phone, { type: 'string', dynamic_variable: 'system__caller_id' });
    assert.equal(t.api_schema.request_headers['x-receptionist-secret'], '<WEBHOOK_SECRET>');
  }
  const wh = files['elevenlabs-post-call-webhook.json'] as any;
  assert.equal(wh.settings.webhook_url, `${BASE}/b/demo-salon/elevenlabs/post-call`);
});
