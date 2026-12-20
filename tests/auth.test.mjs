// Browser session: Admin handoff issues an HttpOnly cookie; renewal, logout, expiry, revocation, CSRF.
// The Admin Center is replaced by a small stateful stub (SVC_ADMIN). No bearer token reaches the browser.
import worker from '../worker/src/index.js';
import { makeCookieValue, forgetLiveness, ABSOLUTE_MS, SLIDING_MS } from '../worker/src/auth.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async () => new Response('{}', { status: 500 });

const ORIGIN = 'https://w.test';
const SECRET = 'S'.repeat(40);
const SVC = 'V'.repeat(40);
const FAM = 'fam_auth';

// ---- Admin stub: one-time handoff codes, single-use renew nonces, family revocation ----
const admin = { codesUsed: new Set(), nonceUsed: new Set(), revoked: new Set(), calls: [], badServiceToken: false, kind: 'dashboard' };
const adminStub = {
  fetch: async (url, init) => {
    const path = new URL(url).pathname;
    const b = JSON.parse(init.body || '{}');
    admin.calls.push(path);
    if (init.headers['x-service-token'] !== SVC) return new Response('{}', { status: 401 });
    if (path === '/api/handoff/token') {
      if (b.signature !== 'SIG_OK' || b.code !== 'GOOD' || admin.codesUsed.has(b.code)) return new Response('{}', { status: 401 });
      admin.codesUsed.add(b.code);
      if (admin.kind !== 'dashboard') return Response.json({ family_id: FAM, kind: admin.kind });
      return Response.json({ family_id: FAM, kind: 'dashboard' });
    }
    if (path === '/api/handoff/renew') {
      if (b.nonce === undefined) return Response.json({ nonce: 'N1' });
      if (b.nonce !== 'N1' || b.signature !== 'SIG_OK' || admin.nonceUsed.has(b.nonce)) return new Response('{}', { status: 401 });
      admin.nonceUsed.add(b.nonce);
      return Response.json({ ok: true });
    }
    if (path === '/api/service/family-status') return Response.json({ ok: true, live: !admin.revoked.has(b.family_id), role: 'owner', mode: 'normal', mode_message: null, permissions: [] });
    if (path === '/api/service/family-revoke') { admin.revoked.add(b.family_id); return Response.json({ ok: true }); }
    return new Response('{}', { status: 404 });
  },
};

const env = { API_KEY: 'k', ALLOWED_ORIGINS: 'https://yanai-lez.github.io', SESSION_SECRET: SECRET, SERVICE_TOKEN: SVC, SVC_ADMIN: adminStub,
  ASSETS: { fetch: async (req) => new Response('<html>page ' + new URL(req.url).pathname + '</html>', { headers: { 'Content-Type': 'text/html' } }) } };
const ctx = { waitUntil() {} };
const call = (path, init = {}, e = env) => worker.fetch(new Request(ORIGIN + path, init), e, ctx);
const handoff = (body, origin = ORIGIN) => call('/auth/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
const reset = () => { admin.codesUsed.clear(); admin.nonceUsed.clear(); admin.revoked.clear(); admin.calls.length = 0; forgetLiveness(FAM); };
const fresh = () => makeCookieValue(env, FAM, Date.now(), Date.now() + ABSOLUTE_MS);

let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fails++; };

// 1. static page served by the Worker
let r = await call('/');
check('GET / serves static page', r.status === 200 && (await r.text()).includes('page /'));

// 2. no cookie -> API refused, old header token no longer accepted
reset();
r = await call('/likes');
check('/likes without cookie -> 401', r.status === 401);
r = await call('/likes', { headers: { 'X-Dashboard-Token': 'E'.repeat(32) } });
check('old X-Dashboard-Token header alone -> 401 (legacy path removed)', r.status === 401);

// 3. handoff: wrong signature / unknown code refused, no cookie
r = await handoff({ code: 'GOOD', signature: 'BAD', public_key: {} });
check('handoff with wrong signature -> 401 and no cookie', r.status === 401 && !r.headers.get('Set-Cookie'));
r = await handoff({ code: 'GOOD', signature: 'SIG_OK', public_key: {} }, 'https://evil.test');
check('handoff from foreign origin -> 403', r.status === 403);
r = await call('/auth/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
check('handoff without Origin -> 403', r.status === 403);

// 3b. decision 4: a device-kind family (regular user) cannot open the dashboard, even with a valid signature
{
  admin.codesUsed.clear(); admin.kind = 'device';
  const rd = await handoff({ code: 'GOOD', signature: 'SIG_OK', public_key: {} });
  check('device-kind family is refused by the dashboard (regular users blocked)', rd.status === 401 && !rd.headers.get('Set-Cookie'));
  admin.kind = 'dashboard'; admin.codesUsed.clear();
}

// 4. valid handoff -> HttpOnly Secure SameSite=Strict cookie, no token in the body
reset();
r = await handoff({ code: 'GOOD', signature: 'SIG_OK', public_key: { kty: 'EC' } });
const sc = r.headers.get('Set-Cookie') || '';
const bodyText = await r.text();
check('valid handoff -> 200', r.status === 200);
check('cookie is HttpOnly; Secure; SameSite=Strict; Path=/', /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Strict/.test(sc) && /Path=\//.test(sc));
const maxAge = Number((sc.match(/Max-Age=(\d+)/) || [])[1]);
check('cookie Max-Age is at most the 12-hour absolute limit', maxAge > 0 && maxAge <= ABSOLUTE_MS / 1000);
check('response body and cookie hold no bearer token', !/bearer|access_token|token":/i.test(bodyText + sc));
const cookie = sc.split(';')[0];
check('the one-time code cannot be used a second time (code reuse)', (await handoff({ code: 'GOOD', signature: 'SIG_OK', public_key: {} })).status === 401);

// 5. cookie authorises API calls (upstream returns 500 here, so we see the handler was reached)
r = await call('/likes', { headers: { Cookie: cookie } });
check('valid cookie passes auth and reaches the handler', r.status === 502 && (await r.json()).error === 'upstream_error');

// 6. tampered / forged cookies
r = await call('/likes', { headers: { Cookie: cookie.slice(0, -2) + 'AA' } });
check('tampered signature -> 401', r.status === 401);
r = await call('/likes', { headers: { Cookie: 'mw_dash=1000.abc' } });
check('garbage cookie -> 401', r.status === 401);

// 7. wrong secret: a cookie signed with another key is refused (SESSION_SECRET rotation invalidates sessions)
{
  const other = { ...env, SESSION_SECRET: 'F'.repeat(40) };
  const rotated = await call('/likes', { headers: { Cookie: cookie } }, other);
  check('after SESSION_SECRET rotation the old cookie -> 401', rotated.status === 401);
}

// 8. sliding expiry: a cookie past its 15-minute window is refused
{
  const now = Date.now();
  const stale = await makeCookieValue(env, FAM, now - 3600e3, now + ABSOLUTE_MS, now - SLIDING_MS - 60e3);
  r = await call('/likes', { headers: { Cookie: 'mw_dash=' + stale } });
  check('signed cookie past its 15-minute sliding expiry -> 401', r.status === 401);
}

// 9. absolute expiry: a cookie past the 12-hour limit is refused and cleared
{
  const now = Date.now();
  const old = await makeCookieValue(env, FAM, now - ABSOLUTE_MS - 3600e3, now - 60e3, now - 3600e3);
  r = await call('/likes', { headers: { Cookie: 'mw_dash=' + old } });
  check('signed cookie past the 12-hour absolute limit -> 401 and cookie cleared', r.status === 401 && /Max-Age=0/.test(r.headers.get('Set-Cookie') || ''));
}

// 10. renewal: step 1 returns a nonce, step 2 proves the key and reissues the cookie with the same absolute limit
reset();
const live = await fresh();
const liveCookie = 'mw_dash=' + live;
r = await call('/auth/renew', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: liveCookie }, body: '{}' });
const step1 = await r.json();
check('renew step 1 returns a nonce', r.status === 200 && step1.nonce === 'N1');
r = await call('/auth/renew', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: liveCookie }, body: JSON.stringify({ nonce: 'N1', signature: 'SIG_OK' }) });
check('renew step 2 with valid signature -> new HttpOnly cookie', r.status === 200 && /HttpOnly/.test(r.headers.get('Set-Cookie') || ''));
const renewed = (r.headers.get('Set-Cookie') || '').split(';')[0];
r = await call('/auth/renew', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: liveCookie }, body: JSON.stringify({ nonce: 'N1', signature: 'SIG_OK' }) });
check('nonce reuse refused', r.status === 401);
r = await call('/auth/renew', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: liveCookie }, body: JSON.stringify({ nonce: 'N2', signature: 'SIG_BAD' }) });
check('renew with wrong signature refused', r.status === 401);

// 11. renewal refuses a cookie past the absolute limit
{
  const now = Date.now();
  const old = await makeCookieValue(env, FAM, now - ABSOLUTE_MS - 3600e3, now - 60e3, now - 3600e3);
  r = await call('/auth/renew', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: 'mw_dash=' + old }, body: '{}' });
  check('renew after the 12-hour absolute limit -> 401', r.status === 401);
}

// 12. family revocation at the Admin takes effect for the next API call
reset();
const c2 = 'mw_dash=' + await fresh();
r = await call('/likes', { headers: { Cookie: c2 } });
check('before revocation the session works', r.status === 502);
admin.revoked.add(FAM); forgetLiveness(FAM);
r = await call('/likes', { headers: { Cookie: c2 } });
check('after Admin revocation -> 401', r.status === 401);
admin.revoked.clear(); forgetLiveness(FAM);

// 13. CSRF: cross-origin or missing-origin writes are denied even with a valid cookie
reset();
const c3 = 'mw_dash=' + await fresh();
r = await call('/sync', { method: 'POST', headers: { Cookie: c3, Origin: 'https://evil.test' } });
check('cross-origin POST with cookie -> denied', r.status === 401 || r.status === 403);
r = await call('/sync', { method: 'POST', headers: { Cookie: c3 } });
check('cookie POST without Origin -> denied', r.status === 401 || r.status === 403);

// 14. logout: server revokes the family, cookie cleared; foreign or missing Origin refused
reset();
const c4 = 'mw_dash=' + await fresh();
r = await call('/auth/logout', { method: 'POST', headers: { Origin: 'https://evil.test' } });
check('logout from foreign origin -> 403', r.status === 403);
r = await call('/auth/logout', { method: 'POST' });
check('logout without Origin -> 403', r.status === 403);
r = await call('/auth/logout', { method: 'POST', headers: { Origin: ORIGIN, Cookie: c4 } });
check('logout clears cookie (Max-Age=0)', r.status === 200 && /Max-Age=0/.test(r.headers.get('Set-Cookie') || ''));
check('logout asks the Admin to revoke the family', admin.calls.includes('/api/service/family-revoke') && admin.revoked.has(FAM));
forgetLiveness(FAM);
r = await call('/likes', { headers: { Cookie: c4 } });
check('after logout the old cookie no longer works', r.status === 401);

// 15. service endpoint is fail-closed without SERVICE_TOKEN
reset();
const noSvc = { ...env, SERVICE_TOKEN: undefined };
r = await call('/auth/handoff', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'GOOD', signature: 'SIG_OK', public_key: {} }) }, noSvc);
check('no SERVICE_TOKEN -> handoff refused, no cookie', r.status >= 401 && !r.headers.get('Set-Cookie'));

// 16. no SESSION_SECRET -> nothing is issued and reads are refused
const noSecret = { ...env, SESSION_SECRET: undefined };
r = await call('/auth/handoff', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'GOOD', signature: 'SIG_OK', public_key: {} }) }, noSecret);
check('no SESSION_SECRET -> handoff refused (503 or 401), no cookie', (r.status === 503 || r.status === 401) && !r.headers.get('Set-Cookie'));

console.log(fails ? `FAILED ${fails}` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
