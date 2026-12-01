// Prints the private dashboard link for one business, to send to the owner.
//   npm run dashboard-link -- my-business --base-url https://your-server.example.com
// Needs DASHBOARD_SECRET in .env (make one with: openssl rand -hex 24).
// Anyone with the link can see that business's bookings and messages: send it only to the owner.

import { parseArgs } from 'node:util';
import { loadEnv } from '../src/app.ts';
import { loadBusiness } from '../src/config.ts';
import { dashboardKey } from '../src/dashboard-auth.ts';

loadEnv();
const { positionals, values } = parseArgs({ allowPositionals: true, options: { 'base-url': { type: 'string', default: 'http://localhost:8787' } } });
const id = positionals[0];
if (!id) { console.error('Usage: npm run dashboard-link -- <business-id> [--base-url https://...]'); process.exit(1); }
loadBusiness(id); // fails clearly if the id is wrong
const key = dashboardKey(id);
const base = values['base-url']!.replace(/\/$/, '');
if (!key) {
  console.log('No DASHBOARD_SECRET in .env: the dashboard only opens in mock mode, without a key:');
  console.log(`  ${base}/b/${id}/dashboard`);
} else {
  console.log(`${base}/b/${id}/dashboard?key=${key}`);
}
