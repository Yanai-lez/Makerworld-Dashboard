// Browser session: login issues an HttpOnly cookie; static files served; CSRF origin checks.
import worker from '../worker/src/index.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async () => new Response('{}', { status: 500 });

const TOK = 'E'.repeat(32);
const ORIGIN = 'https://w.test';
const env = { API_KEY: 'k', ALLOWED_ORIGINS: 'https://yanai-lez.github.io', DASHBOARD_TOKEN: TOK,
  ASSETS: { fetch: async (req) => new Response('<html>page ' + new URL(req.url).pathname + '</html>', { headers: { 'Content-Type': 'text/html' } }) } };
const ctx = { waitUntil() {} };
const call = (path, init = {}) => worker.fetch(new Request(ORIGIN + path, init), env, ctx);
const login = (token, origin = ORIGIN) => call('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });

let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fails++; };

// 1. static page served by the Worker
let r = await call('/');
check('GET / serves static page', r.status === 200 && (await r.text()).includes('page /'));

// 2. API still refuses without token or cookie
r = await call('/likes');
check('/likes without token or cookie -> 401', r.status === 401);

// 3. wrong token rejected, no cookie
r = await login('WRONG');
check('wrong token -> 401 and no cookie', r.status === 401 && !r.headers.get('Set-Cookie'));

// 4. correct token -> HttpOnly Secure SameSite=Strict cookie
r = await login(TOK);
const sc = r.headers.get('Set-Cookie') || '';
check('correct token -> 200', r.status === 200);
check('cookie is HttpOnly; Secure; SameSite=Strict', /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Strict/.test(sc));
check('cookie does not contain the token', !sc.includes(TOK));
const cookie = sc.split(';')[0];

// 5. cookie alone authorises reads (no header)
// stub a profile upstream: no real fetch needed for the auth check, so expect not 401
r = await call('/likes', { headers: { Cookie: cookie } });
check('cookie alone passes auth and reaches upstream handler', r.status === 502 && (await r.json()).error === 'upstream_error');

// 6. tampered cookie rejected
r = await call('/likes', { headers: { Cookie: cookie.slice(0, -2) + 'AA' } });
check('tampered cookie -> 401', r.status === 401);

// 7. cookie cannot be used to write from a foreign origin (CSRF)
r = await call('/sync', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.test' } });
check('cross-origin POST with cookie -> denied', r.status === 401 || r.status === 403);

// 8a. correctly signed cookie whose expiry has passed is refused
{
  const { createHmac } = await import('node:crypto');
  const old = String(Date.now() - 60000);
  const sig = createHmac('sha256', TOK).update('mw-dash-session:' + old).digest('base64url');
  r = await call('/likes', { headers: { Cookie: 'mw_dash=' + old + '.' + sig } });
  check('correctly signed but expired cookie -> 401', r.status === 401);
}
// 8b. secret rotation invalidates a previously valid cookie
{
  const rotated = { ...env, DASHBOARD_TOKEN: 'F'.repeat(32) };
  r = await worker.fetch(new Request(ORIGIN + '/likes', { headers: { Cookie: cookie } }), rotated, ctx);
  check('after secret rotation the old cookie -> 401', r.status === 401);
}
// 8. expired cookie rejected: craft with past expiry signed by the same secret is not possible here, so
//    check that an expiry in the past (signature mismatch) is also rejected
r = await call('/likes', { headers: { Cookie: 'mw_dash=1000.abc' } });
check('expired/forged cookie -> 401', r.status === 401);

// 9. logout clears cookie
r = await call('/auth/logout', { method: 'POST', headers: { Origin: ORIGIN } });
check('logout sets Max-Age=0', /Max-Age=0/.test(r.headers.get('Set-Cookie') || ''));

// 10. login from a foreign origin refused
r = await login(TOK, 'https://evil.test');
check('login from foreign origin -> 403', r.status === 403);

// Missing Origin must fail closed for login, cookie-authenticated writes, and logout.
r = await call('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOK }) });
check('login without Origin -> 403', r.status === 403);
r = await call('/sync', { method: 'POST', headers: { Cookie: cookie } });
check('cookie-authenticated POST without Origin -> denied', r.status === 401 || r.status === 403);
r = await call('/auth/logout', { method: 'POST' });
check('logout without Origin -> 403', r.status === 403);

// 11. header auth still works (existing tests use it)
r = await call('/likes', { headers: { 'X-Dashboard-Token': TOK } });
check('header token still accepted server-side', r.status !== 401);

// 12. no secret configured -> login refused
const noSecret = { ...env, DASHBOARD_TOKEN: undefined };
r = await worker.fetch(new Request(ORIGIN + '/auth/login', { method: 'POST', headers: { Origin: ORIGIN }, body: '{"token":"x"}' }), noSecret, ctx);
check('no secret configured -> 401', r.status === 401);

console.log(fails ? `FAILED ${fails}` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
