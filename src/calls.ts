// What happens when a call ends, whatever the platform: mark it ended,
// send the owner the summary (once), and check the monthly minute budget.

import { realCaller, type Deps } from './tools.ts';
import { buildOwnerSummary } from './summary.ts';
import { checkBudget } from './guard.ts';

export interface CallEnd {
  call_id: string;
  platform: string;
  caller_phone?: string;
  duration_seconds?: number;
  summary?: string;
}

export async function finishCall(end: CallEnd, deps: Deps): Promise<{ summary: string; sent: boolean }> {
  const log = deps.store.callLog(end.call_id, end.platform, realCaller(deps.cfg, end.caller_phone), deps.now());
  log.ended_at = deps.now().toISOString();
  if (end.duration_seconds) log.duration_seconds = Math.round(end.duration_seconds);
  // Fallback when the platform did not send a duration (field names are VERIFY):
  // time since our first tool call. Underestimates, but keeps the budget alert alive.
  else if (!log.duration_seconds) log.duration_seconds = Math.max(30, Math.round((Date.parse(log.ended_at) - Date.parse(log.started_at)) / 1000));
  const summary = buildOwnerSummary(deps.cfg, log, end.summary);
  let sent = false;
  if (!log.summary_sent) {
    const res = await deps.messenger.send({ to: deps.cfg.owner.notify_to, channel: deps.cfg.owner.notify_channel, text: summary, kind: 'owner_summary' });
    log.summary_sent = res.ok;
    sent = res.ok;
  }
  deps.store.save();
  await checkBudget(deps.cfg, deps.store, deps.messenger, deps.now());
  return { summary, sent };
}
