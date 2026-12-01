// The thin provider adapter. Each voice platform sends tool calls and
// end-of-call events in its own JSON shape; an adapter turns them into our
// neutral `runTool` / `finishCall` calls and formats the reply its way.
// It also exports the tool definitions in that platform's format.
//
// Payload shapes come from each platform's docs (links in docs/providers.md).
// Fields marked "VERIFY" were not confirmed in the docs we could read; check
// them against a real test call before going live.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.ts';
import type { CallContext } from '../types.ts';
import type { CallEnd } from '../calls.ts';
import { vapi } from './vapi.ts';
import { retell } from './retell.ts';
import { elevenlabs } from './elevenlabs.ts';
import { generic } from './generic.ts';

export interface NeutralTool {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export type Incoming =
  | { kind: 'tools'; ctx: CallContext; calls: ToolCall[] }
  | { kind: 'end'; end: CallEnd }
  | { kind: 'ignore' };

export interface PlatformAdapter {
  name: string;
  /** body = parsed JSON, subpath = URL part after /b/<id>/<platform>/ */
  parse(body: any, subpath: string): Incoming;
  /** Formats tool results for the platform's reply. */
  reply(calls: ToolCall[], results: unknown[]): unknown;
  /** Tool definitions in the platform's own format. */
  exportTools(tools: NeutralTool[], baseUrl: string, businessId: string): unknown;
}

export const PLATFORMS: Record<string, PlatformAdapter> = { vapi, retell, elevenlabs, generic };

export function neutralTools(): NeutralTool[] {
  return JSON.parse(readFileSync(join(ROOT, 'tools', 'tools.json'), 'utf8')).tools;
}

/** OpenAI-style function tools (also used by Ollama in the simulator). */
export function openAiTools(tools = neutralTools()) {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

export { parseArgs } from './util.ts';
