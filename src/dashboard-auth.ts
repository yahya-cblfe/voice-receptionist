// Private dashboard links, one per business.
// The key in the link is derived from DASHBOARD_SECRET (in .env) and the business id, so:
//  - each owner gets their own link, and changing the id in the URL does not open another
//    business's page;
//  - you never store per-owner passwords; to revoke ALL links, change DASHBOARD_SECRET.

import { createHmac, timingSafeEqual } from 'node:crypto';

export function dashboardKey(businessId: string, secret = process.env.DASHBOARD_SECRET ?? ''): string {
  if (!secret) return '';
  return createHmac('sha256', secret).update(`dashboard:${businessId}`).digest('base64url').slice(0, 32);
}

/** True if `given` is the right key for this business. With no DASHBOARD_SECRET set, only mock mode is open. */
export function dashboardAllowed(businessId: string, given: string | null, opts: { secret?: string; mock: boolean }): boolean {
  const secret = opts.secret ?? process.env.DASHBOARD_SECRET ?? '';
  if (!secret) return opts.mock;
  const expected = Buffer.from(dashboardKey(businessId, secret));
  const got = Buffer.from(given ?? '');
  return expected.length === got.length && timingSafeEqual(expected, got);
}
