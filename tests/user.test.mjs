// Regular user area and mode enforcement. The Admin is a stub (SVC_ADMIN) that returns role and mode per family.
import worker from '../worker/src/index.js';
import { makeCookieValue, forgetLiveness, ABSOLUTE_MS, familyStatus, USER_LIVENESS_MS, LIVENESS_MS } from '../worker/src/auth.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async () => new Response('{}', { status: 500 });
const ORIGIN = 'https://w.test', SECRET = 'S'.repeat(40), SVC = 'V'.repeat(40);
const FAM = { owner: 'fam_owner', user: 'fam_user', userMaint: 'fam_um', userEmerg: 'fam_ue' };
const state = { fam: {}, calls: [], mode: { [FAM.user]: 'normal' } };
// stub Admin: family-status answers per family; /api/service/me* answers the user's own device
const adminStub = {
  fetch: async (url, init) => {
    const path = new URL(url).pathname;
    const b = JSON.parse(init.body || '{}');
    state.calls.push(path);
    if (init.headers['x-service-token'] !== SVC) return new Response('{}', { status: 401 });
    if (path === '/api/service/family-status') {
      const f = state.fam[b.family_id];
      if (!f || f.revoked) return Response.json({ ok: true, live: false, role: null, mode: 'normal' });
      return Response.json({ ok: true, live: true, role: f.role, mode: f.mode, mode_message: f.mode === 'normal' ? null : 'הודעה מהמנהל' });
    }
    if (path === '/api/service/me') return Response.json({ ok: true, device: { id: 'dev1', name: 'Printer' }, mode: 'normal', messages: [] });
    if (path === '/api/service/me/rename') return Response.json({ ok: true, name: b.name });
    if (path === '/api/service/me/disconnect') { state.fam[b.family_id].revoked = true; return Response.json({ ok: true }); }
    if (path === '/api/service/me/ack') return Response.json({ ok: true });
    return new Response('{}', { status: 404 });
  },
};
const env = { API_KEY: 'k', ALLOWED_ORIGINS: 'https://yanai-lez.github.io', SESSION_SECRET: SECRET, SERVICE_TOKEN: SVC, SVC_ADMIN: adminStub,
  ASSETS: { fetch: async () => new Response('<html></html>') } };
const ctx = { waitUntil() {} };
const call = (path, init = {}) => worker.fetch(new Request(ORIGIN + path, init), env, ctx);
const cookieFor = async (fam) => { forgetLiveness(fam); return 'mw_dash=' + (await makeCookieValue(env, fam, Date.now(), Date.now() + ABSOLUTE_MS)); };
let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fails++; };
const withFam = async (fam, role, mode) => { state.fam[fam] = { role, mode, revoked: false }; forgetLiveness(fam); return cookieFor(fam); };

const oc = await withFam(FAM.owner, 'owner', 'normal');
const uc = await withFam(FAM.user, 'user', 'normal');
const umc = await withFam(FAM.userMaint, 'user', 'maintenance');
const uec = await withFam(FAM.userEmerg, 'user', 'emergency');
const orig = { Origin: ORIGIN };

// owner: unaffected, no user area
let r = await call('/me', { headers: { cookie: oc } });
check('owner gets 403 not_user on /me', r.status === 403 && (await r.json()).error === 'not_user');
r = await call('/likes', { headers: { cookie: oc } });
check('owner data route is not blocked by user rules', r.status !== 403 && r.status !== 503);

// regular user, normal mode
r = await call('/me', { headers: { cookie: uc } });
const me = await r.json();
check('user gets own device on /me', r.status === 200 && me.device.name === 'Printer');
r = await call('/likes', { headers: { cookie: uc } });
check('user has no data route (not_permitted)', r.status === 403 && (await r.json()).error === 'not_permitted');
r = await call('/sync', { method: 'POST', headers: { cookie: uc, ...orig } });
check('user cannot sync to Sheets', r.status === 403);
r = await call('/me/rename', { method: 'POST', headers: { cookie: uc, 'content-type': 'application/json', ...orig }, body: JSON.stringify({ name: 'חדש' }) });
check('user can rename own device', r.status === 200 && (await r.json()).name === 'חדש');
r = await call('/me/rename', { method: 'POST', headers: { cookie: uc, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
check('rename without origin refused', r.status === 405);
r = await call('/me/ack', { method: 'POST', headers: { cookie: uc, 'content-type': 'application/json', ...orig }, body: JSON.stringify({ message_id: 1 }) });
check('user can acknowledge a message', r.status === 200);
r = await call('/me/disconnect', { method: 'POST', headers: { cookie: uc, ...orig } });
check('self disconnect ends the browser session (cookie cleared)', r.status === 200 && /Max-Age=0/i.test(r.headers.get('set-cookie') || ''));
r = await call('/me', { headers: { cookie: uc } });
check('after self disconnect the session is refused', r.status === 401);

// maintenance / emergency
const um = await call('/me', { headers: { cookie: umc } });
const umj = await um.json();
check('maintenance blocks user area (503 maintenance)', um.status === 503 && umj.error === 'maintenance' && umj.message === 'הודעה מהמנהל');
const ue = await call('/likes', { headers: { cookie: uec } });
check('emergency blocks user data (503 emergency)', ue.status === 503 && (await ue.json()).error === 'emergency');
check('blocked session is not cleared (no Set-Cookie clear)', !/Max-Age=0/i.test(um.headers.get('set-cookie') || ''));
const ow = await call('/likes', { headers: { cookie: await withFam(FAM.owner, 'owner', 'maintenance') } });
check('owner keeps access during maintenance', ow.status !== 503);

// cache: regular users refresh after 30 s, owner after 5 min
{ forgetLiveness('fam_cache_u'); state.fam['fam_cache_u'] = { role: 'user', mode: 'normal', revoked: false };
  const t0 = 1_000_000_000_000;
  await familyStatus(env, 'fam_cache_u', t0);
  state.fam['fam_cache_u'].mode = 'maintenance';
  const within = await familyStatus(env, 'fam_cache_u', t0 + USER_LIVENESS_MS - 1000);
  const after = await familyStatus(env, 'fam_cache_u', t0 + USER_LIVENESS_MS + 1000);
  check('user status cached for 30 s', within.mode === 'normal');
  check('user status refreshed after 30 s', after.mode === 'maintenance');
  forgetLiveness('fam_cache_o'); state.fam['fam_cache_o'] = { role: 'owner', mode: 'normal', revoked: false };
  await familyStatus(env, 'fam_cache_o', t0);
  const ownerLater = await familyStatus(env, 'fam_cache_o', t0 + USER_LIVENESS_MS + 1000);
  check('owner status still cached (5 min)', LIVENESS_MS > USER_LIVENESS_MS && ownerLater.role === 'owner');
}
console.log(fails ? `user tests: ${fails} FAILED` : 'user tests: all passed');
process.exit(fails ? 1 : 0);
