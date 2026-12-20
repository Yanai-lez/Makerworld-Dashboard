// Server-side permission matrix (approved 20.12, 16:37). The Admin is a stub that answers each family with its group's permissions.
// A 403 means the Worker refused; any other status means the permission check passed (the data itself may fail upstream in tests).
import fs from 'node:fs';
import worker from '../worker/src/index.js';
import { makeCookieValue, forgetLiveness, ABSOLUTE_MS } from '../worker/src/auth.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async () => new Response('{}', { status: 500 });
const ORIGIN = 'https://w.test', SECRET = 'S'.repeat(40), SVC = 'V'.repeat(40);
const ALLOWED = ['account_data', 'manual_models_view', 'manual_models_edit', 'zip_export', 'json_import', 'sheets_sync'];
const GROUPS = { read_only: [], regular: [], advanced: ALLOWED.filter((p) => p !== 'refresh_data'), full_access: ALLOWED };
const state = { fam: {} };
const adminStub = {
  fetch: async (url, init) => {
    const path = new URL(url).pathname;
    const b = JSON.parse(init.body || '{}');
    if (init.headers['x-service-token'] !== SVC) return new Response('{}', { status: 401 });
    if (path === '/api/service/family-status') {
      const f = state.fam[b.family_id];
      if (!f) return Response.json({ ok: true, live: false, role: null, mode: 'normal' });
      return Response.json({ ok: true, live: true, role: f.role, mode: 'normal', mode_message: null, permissions: f.permissions || [] });
    }
    return new Response('{}', { status: 404 });
  },
};
const env = { API_KEY: 'k', ALLOWED_ORIGINS: 'https://yanai-lez.github.io', SESSION_SECRET: SECRET, SERVICE_TOKEN: SVC, SVC_ADMIN: adminStub,
  ASSETS: { fetch: async () => new Response('<html></html>') }, TEST_MODE: undefined, SHEETS_WEB_APP_URL: undefined, SHEETS_SYNC_TOKEN: undefined };
const ctx = { waitUntil() {} };
const call = (path, init = {}) => worker.fetch(new Request(ORIGIN + path, init), env, ctx);
const cookieFor = async (fam) => { forgetLiveness(fam); return 'mw_dash=' + (await makeCookieValue(env, fam, Date.now(), Date.now() + ABSOLUTE_MS)); };
let fails = 0, passes = 0;
const check = (name, cond) => { if (cond) passes++; else { fails++; console.log('FAIL ' + name); } };

const setFam = async (fam, role, permissions) => { state.fam[fam] = { role, permissions }; return cookieFor(fam); };
const READ = [['/likes', 'account_data'], ['/profile', 'account_data'], ['/comments', 'account_data'], ['/models', 'manual_models_view']];

// owner control: never refused by permissions
const oc = await setFam('f_owner', 'owner', []);
for (const [p] of READ) check(`owner GET ${p} not refused`, (await call(p, { headers: { cookie: oc } })).status !== 403);

for (const [group, perms] of Object.entries(GROUPS)) {
  const c = await setFam('f_' + group, 'user', perms);
  for (const [p, perm] of READ) {
    const r = await call(p, { headers: { cookie: c } });
    const shouldPass = perms.includes(perm);
    check(`${group} GET ${p}: ${shouldPass ? 'allowed' : 'refused'} (got ${r.status})`, shouldPass ? r.status !== 403 : r.status === 403);
  }
  // refresh is owner only, for every group
  const rr = await call('/likes?refresh=1', { headers: { cookie: c } });
  check(`${group} refresh refused`, rr.status === 403);
  // Google Sheets sync: POST with same-origin header. Allowed groups reach the sheets check (503 not configured), denied get 403.
  const sy = await call('/sync', { method: 'POST', headers: { cookie: c, origin: ORIGIN } });
  const shouldSync = perms.includes('sheets_sync');
  check(`${group} sheets sync: ${shouldSync ? 'allowed' : 'refused'} (got ${sy.status})`, shouldSync ? sy.status !== 403 : sy.status === 403);
}
// refresh by owner is not refused by the permission check
const ro = await call('/likes?refresh=1', { headers: { cookie: oc } });
check('owner refresh not refused', ro.status !== 403);
// permissions are read per request: removing the sheets permission on the next status takes effect (cache TTL aside)
// page wiring: a regular user device purges owner data at startup (local cleanup)
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
check('regular-user startup purges owner data', /await purgeOwnerData\(\); \/\/ a regular user/.test(html));
check('member branch: normal dashboard for data groups, refresh hidden', /if\(member\)\{ \$\('refreshBtn'\)\.style\.display='none'; \}/.test(html) && /u==='member'/.test(html));
console.log(`dashboard permission tests: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
