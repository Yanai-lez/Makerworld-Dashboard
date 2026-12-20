// Tests for worker/src/index.js with a mocked api.sh and in-memory cache.
import worker from '../worker/src/index.js';

const store = new Map();
globalThis.caches = { default: {
  match: async (req) => { const r = store.get(req.url); return r ? r.clone() : undefined; },
  put: async (req, res) => { store.set(req.url, res.clone()); },
} };

const mkModels = (n, type, start) => Array.from({ length: n }, (_, i) => ({
  id: 40000 + start + i, title: `Model ${start + i}`, slug: `m-${start + i}`, url: 'https://makerworld.com/x', cover: 'https://img/x.png',
  type, likes: 3, collections: 1, downloads: 10, prints: 2, comments: 0, boosts: 1, tags: ['fidget'],
  created_at: '2026-01-01T00:00:00Z', featured: false, exclusive: false, official: false, printable: true, contest: null,
  creator: { uid: 'u', handle: 'h', name: 'n', url: 'https://x' }, secret: 'drop' }));

let cfg = { '3d': 27, '2d': 0 };
let shortPage = false;
let apiCalls = 0;
let commentCalls = []; let failCommentId = null;
let stampMode = null; // null = api.sh sends no fetched_at/cached; 'cold'/'warm' = it does
const realFetch = globalThis.fetch;
let scriptCalls = []; let scriptMode = 'ok';
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://script.test')) {
    scriptCalls.push(JSON.parse(init.body));
    if (scriptMode === 'throw') throw new Error('boom');
    if (scriptMode === 'unauthorized') return new Response(JSON.stringify({ ok: false, error: 'unauthorized', status: 401 }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, snapshot_id: scriptCalls.at(-1).snapshot_id, models_table_updated: true }), { status: 200 });
  }
  apiCalls++;
  const u = new URL(url);
  if (u.pathname === '/makerworld/v1/model/comments') {
    commentCalls.push(Object.fromEntries(u.searchParams));
    const id = u.searchParams.get('id');
    if (id === failCommentId) return new Response('{}', { status: 502 });
    return new Response(JSON.stringify({ model_id: Number(id), kind: 'all', total: Number(id) % 7, comment_count: 2, rating_count: 4,
      items: [], next_offset: null, credits_used: 1 }), { status: 200 });
  }
  if (u.pathname === '/makerworld/v1/user')
    return new Response(JSON.stringify({ likes_received: 1051, level: null, credits_used: 1,
      ...(stampMode ? { fetched_at: '2026-11-30T08:00:00Z', cached: stampMode === 'warm' } : {}) }), { status: 200 });
  const type = u.searchParams.get('type'), offset = Number(u.searchParams.get('offset'));
  const total = cfg[type];
  const n = Math.max(0, Math.min(20, total - offset));
  let next = offset + 20 < total ? offset + 20 : null;
  if (shortPage && offset === 0) next = 20; // simulate pagination that stops early
  return new Response(JSON.stringify({ total, models: mkModels(n, type, offset), next_offset: next, credits_used: 1,
    ...(stampMode ? { fetched_at: offset === 0 ? '2026-11-30T07:00:00Z' : '2026-11-30T09:00:00Z', cached: stampMode === 'warm' && offset === 0 } : {}) }), { status: 200 });
};

import { makeCookieValue, ABSOLUTE_MS, forgetLiveness } from '../worker/src/auth.js';
// Browser session = signed mw_dash cookie for family 'fam_test'. The Admin stub reports it live unless adminLive is false.
const TOK = 'SESSION';
let adminLive = true;
const adminStub = { fetch: async () => new Response(JSON.stringify({ ok: true, live: adminLive, role: 'owner', mode: 'normal', mode_message: null, permissions: [] }), { status: 200 }) };
const env = { API_KEY: 'TEST_KEY', ALLOWED_ORIGINS: 'https://yanai-lez.github.io', SESSION_SECRET: 'S'.repeat(40), SERVICE_TOKEN: 'V'.repeat(40), SVC_ADMIN: adminStub };
const COOKIE = 'mw_dash=' + await makeCookieValue(env, 'fam_test', Date.now(), Date.now() + ABSOLUTE_MS);
const cookieFor = (token) => (token === TOK ? COOKIE : (token ? 'mw_dash=' + token : ''));
const ctx = { waitUntil() {} };
const get = async (path, token = TOK) => {
  const c = cookieFor(token);
  const res = await worker.fetch(new Request('https://w.test' + path, { headers: { Origin: 'https://yanai-lez.github.io', ...(c ? { Cookie: c } : {}) } }), env, ctx);
  return { status: res.status, body: await res.json() };
};

let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fails++; };
const reset = () => { store.clear(); apiCalls = 0; };

// profile and likes
reset();
let r = await get('/likes');
check('/likes returns likes_received', r.status === 200 && r.body.likes_received === 1051);
reset();
r = await get('/profile');
check('/profile drops unverified fields and reports credits', r.status === 200 && r.body.secret === undefined && r.body.credits_used === 1);

// all models across pages
reset();
r = await get('/models');
check('27 3D models returned, ids are strings, unique', r.body.models.length === 27 && r.body.models.every(m => typeof m.id === 'string') && new Set(r.body.models.map(m => m.id)).size === 27);
check('metrics extracted as numbers', r.body.models[0].likes === 3 && r.body.models[0].downloads === 10);
check('unverified model fields dropped', r.body.models[0].secret === undefined);
check('totals_by_type matches list', r.body.totals_by_type['3d'] === 27 && r.body.totals_by_type['2d'] === 0);
check('3D in 2 pages + 2D in 1 page', r.body.pages_fetched === 3 && r.body.credits_used === 3);

// 2D path
reset(); cfg = { '3d': 0, '2d': 5 };
r = await get('/models');
check('2D models returned', r.body.models.length === 5 && r.body.totals_by_type['2d'] === 5);
cfg = { '3d': 27, '2d': 0 };

// incomplete pagination must not produce partial data
reset(); shortPage = true;
r = await get('/models');
check('short pagination -> incomplete error', r.status === 502 && r.body.error === 'incomplete');
shortPage = false;

// cache: second request makes no API calls
reset();
await get('/models');
apiCalls = 0;
r = await get('/models');
check('cached response makes no API calls', r.body.cached === true && apiCalls === 0);

// refresh throttle: forced refresh within 2 minutes is served from cache
apiCalls = 0;
r = await get('/models?refresh=1');
check('refresh=1 within 2 min does not call api.sh', r.body.cached === true && apiCalls === 0);

// refresh after the window does call api.sh
const old = new Response(JSON.stringify({ total: 27, models: [], fetched_at: new Date(Date.now() - 3 * 60000).toISOString() }));
store.clear();
const keyUrl = 'https://cache.local/models-v3/' + encodeURIComponent('@user_3739418793');
store.set(keyUrl, old);
apiCalls = 0;
r = await get('/models?refresh=1');
check('refresh=1 after 2 min calls api.sh', r.body.cached === false && apiCalls > 0 && r.body.models.length === 27);

// upstream timestamps: pass through only when api.sh sent them; otherwise null (unknown), never the Worker time
reset(); stampMode = null;
r = await get('/profile');
check('profile: upstream_fetched_at is null when api.sh sent none', r.body.upstream_fetched_at === null && r.body.upstream_cached === null);
check('profile: Worker fetched_at is still set', typeof r.body.fetched_at === 'string' && r.body.fetched_at.length > 10);
reset();
r = await get('/models');
check('models: upstream_fetched_at is null when api.sh sent none', r.body.upstream_fetched_at === null && r.body.upstream_cached === null);
reset(); stampMode = 'warm';
r = await get('/profile');
check('profile: api.sh timestamp and cached flag passed through', r.body.upstream_fetched_at === '2026-11-30T08:00:00Z' && r.body.upstream_cached === true);
reset();
r = await get('/models');
check('models: upstream_fetched_at is the OLDEST page time', r.body.upstream_fetched_at === '2026-11-30T07:00:00Z');
check('models: upstream_cached true if any page was cached', r.body.upstream_cached === true);
reset(); stampMode = 'cold';
r = await get('/models');
check('models: upstream_cached false when no page was cached', r.body.upstream_cached === false);
stampMode = null;

// ---- /sync (Google Sheets) ----
const post = async (path, body, e = env, token = TOK) => {
  const c = cookieFor(token);
  const res = await worker.fetch(new Request('https://w.test' + path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: { Origin: 'https://yanai-lez.github.io', ...(c ? { Cookie: c } : {}) } }), e, ctx);
  return { status: res.status, body: await res.json() };
};
const envS = { ...env, SHEETS_WEB_APP_URL: 'https://script.test/exec', SHEETS_SYNC_TOKEN: 'T'.repeat(30) };

reset(); scriptCalls = []; stampMode = null;
r = await post('/sync', undefined);
check('/sync without Sheets secrets -> 503 sheets_not_configured', r.status === 503 && r.body.error === 'sheets_not_configured');
check('/sync not configured makes no api.sh call', apiCalls === 0 && scriptCalls.length === 0);
r = await get('/sync');
check('/sync rejects GET with 405', r.status === 405);

reset(); scriptCalls = [];
r = await post('/sync', { profile: { likes_received: 999999 }, models: { total: 1, models: [{ id: 'FAKE', likes: 1 }] }, snapshot_id: 'forged' }, envS);
check('/sync succeeds', r.status === 200 && r.body.ok === true);
check('/sync IGNORES a forged client body (Worker-built data only)',
  scriptCalls.length === 1 && scriptCalls[0].models.total === 27 && scriptCalls[0].profile.likes_received === 1051 && scriptCalls[0].snapshot_id !== 'forged');
check('/sync sends the token only to Apps Script, never back to the client', scriptCalls[0].token === envS.SHEETS_SYNC_TOKEN && !JSON.stringify(r.body).includes(envS.SHEETS_SYNC_TOKEN));
check('/sync payload snapshot_id is built from Worker fetch times', scriptCalls[0].snapshot_id.includes('|') && scriptCalls[0].fetched_at === scriptCalls[0].models.fetched_at);

const before = scriptCalls.length;
r = await post('/sync', undefined, envS);
check('/sync of an already-recorded snapshot skips Apps Script', r.body.already_recorded === true && scriptCalls.length === before);
check('/sync reuses the cache: no extra api.sh calls', apiCalls === 3 + 1 /* models pages + profile from the first sync */);

reset(); scriptCalls = []; scriptMode = 'unauthorized';
r = await post('/sync', undefined, envS);
check('/sync maps an Apps Script refusal to 502 sheets_write_failed', r.status === 502 && r.body.error === 'sheets_write_failed' && r.body.details === 'unauthorized');
scriptMode = 'throw';
reset();
r = await post('/sync', undefined, envS);
check('/sync maps an unreachable Apps Script to 502 sheets_unreachable', r.status === 502 && r.body.error === 'sheets_unreachable');
scriptMode = 'ok';
r = await post('/sync', undefined, envS);
check('/sync after a failure still records the snapshot (failure was not cached as done)', r.status === 200 && r.body.ok === true);

reset(); scriptCalls = []; stampMode = 'warm';
r = await post('/sync', undefined, envS);
check('/sync payload carries api.sh timestamps when known', scriptCalls[0].upstream_fetched_at === '2026-11-30T07:00:00Z' && scriptCalls[0].upstream_cached === true);
stampMode = null;

// concurrent cold requests share one upstream fetch (no triple credit spend)
reset(); stampMode = null;
const burst = await Promise.all([get('/profile'), get('/profile'), get('/models'), get('/models'), get('/models')]);
check('5 concurrent cold requests all succeed', burst.every(b => b.status === 200));
check('concurrent cold requests cost ONE profile + ONE models fetch (4 api.sh calls)', apiCalls === 4);
check('concurrent requests return identical snapshots', burst[2].body.fetched_at === burst[3].body.fetched_at && burst[3].body.fetched_at === burst[4].body.fetched_at);
reset(); scriptCalls = [];
const syncs = await Promise.all([post('/sync', undefined, envS), post('/sync', undefined, envS), post('/sync', undefined, envS)]);
check('3 concurrent /sync calls use one snapshot and one api.sh fetch set', apiCalls === 4 && new Set(scriptCalls.map(c => c.snapshot_id)).size === 1);
reset();
await get('/profile');
apiCalls = 0; await get('/profile');
check('in-flight sharing does not stop later cache hits', apiCalls === 0);


// ---- comments count (full refresh only) ----
reset(); commentCalls = [];
r = await get('/comments');
check('/comments with no saved result -> available:false and costs nothing', r.status === 200 && r.body.available === false && apiCalls === 0);
await get('/models'); await get('/profile');
check('normal /models and /profile never call /model/comments', commentCalls.length === 0);

reset(); commentCalls = []; failCommentId = null;
r = await get('/comments?refresh=1');
check('full refresh returns a count for each of the 27 models', r.status === 200 && Object.keys(r.body.models).length === 27 && r.body.credits_used === 27);
check('full refresh uses kind=all and limit=1 (cheap, replies not counted)', commentCalls.length === 27 && commentCalls.every(c => c.kind === 'all' && c.limit === '1'));
const someId = Object.keys(r.body.models)[3];
check('count equals the API total field (not the API comment_count)', r.body.models[someId].others === Number(someId) % 7 && r.body.models[someId].api_comment_count === 2 && r.body.models[someId].api_rating_count === 4);
check('complete is true and failed is empty when every call worked', r.body.complete === true && r.body.failed.length === 0);
const callsAfterFull = apiCalls;
r = await get('/comments?refresh=1');
check('a second full refresh within 30 min is throttled and costs nothing', r.body.throttled === true && apiCalls === callsAfterFull);
r = await get('/comments');
check('plain /comments serves the saved result with no api.sh calls', r.body.available === true && r.body.cached === true && apiCalls === callsAfterFull);

reset(); commentCalls = [];
const firstId = String(40000);
failCommentId = firstId;
r = await get('/comments?refresh=1');
check('a failed model is null (unknown), never 0, and the result is marked incomplete', r.body.models[firstId] === null && r.body.complete === false && r.body.failed[0].id === firstId);
check('the other models are still counted when one fails', Object.values(r.body.models).filter(v => v && typeof v.others === 'number').length === 26);
failCommentId = null;

// /sync-comments
reset(); scriptCalls = [];
r = await post('/sync-comments', undefined, envS);
check('/sync-comments without saved data -> 409 no_comments_data, nothing sent', r.status === 409 && r.body.error === 'no_comments_data' && scriptCalls.length === 0);
await get('/comments?refresh=1');
apiCalls = 0; scriptCalls = [];
r = await post('/sync-comments', undefined, envS);
check('/sync-comments sends the saved result to Sheets with action=comments', r.status === 200 && scriptCalls.length === 1 && scriptCalls[0].action === 'comments' && scriptCalls[0].rows.length === 27);
check('/sync-comments uses no api.sh credits', apiCalls === 0);
check('/sync-comments rows carry comments_others and the API fields', scriptCalls[0].rows.every(x => typeof x.comments_others === 'number' && x.api_comment_count === 2 && x.api_rating_count === 4));
r = await post('/sync-comments', undefined, env);
check('/sync-comments without Sheets secrets -> 503', r.status === 503 && r.body.error === 'sheets_not_configured');
r = await get('/sync-comments');
check('/sync-comments rejects GET', r.status === 405);


// ---- access control: without the token the Worker returns nothing and never spends credits ----
let a;
for (const path of ['/profile', '/models', '/likes', '/comments', '/models?refresh=1', '/comments?refresh=1']) {
  reset(); commentCalls = []; a = await get(path, null);
  check(`no token on ${path} -> 401 token_required, ZERO api.sh calls`, a.status === 401 && a.body.error === 'token_required' && apiCalls === 0 && commentCalls.length === 0);
}
reset(); a = await get('/models?refresh=1', 'wrong'.repeat(8));
check('wrong token -> 401, zero api.sh calls', a.status === 401 && apiCalls === 0);
reset(); scriptCalls = []; a = await post('/sync', undefined, envS, null);
check('no token + /sync -> 401, nothing sent to Sheets, zero api.sh calls', a.status === 401 && scriptCalls.length === 0 && apiCalls === 0);
reset(); a = await post('/sync-comments', undefined, envS, null);
check('no token + /sync-comments -> 401', a.status === 401);

reset(); await get('/profile'); await get('/models'); await get('/comments?refresh=1');
apiCalls = 0;
a = await get('/models', null); const b2 = await get('/profile', null); const c3 = await get('/comments', null);
check('even with data already cached, a request without the token gets NOTHING (no data leaked)', a.status === 401 && b2.status === 401 && c3.status === 401 && a.body.models === undefined && b2.body.likes_received === undefined && apiCalls === 0);
a = await get('/models'); 
check('with the token the cached data is served (free)', a.status === 200 && apiCalls === 0);

reset(); const noSecret = { ...env, SESSION_SECRET: undefined };
a = await worker.fetch(new Request('https://w.test/profile', { headers: { Cookie: COOKIE } }), noSecret, ctx);
check('SESSION_SECRET missing -> fails closed even with a valid-looking cookie', a.status === 401 && apiCalls === 0);
adminLive = false; forgetLiveness("fam_test"); reset(); a = await get('/profile'); check('Admin says family revoked -> 401 and no api.sh call', a.status === 401 && apiCalls === 0); adminLive = true;
reset(); a = await worker.fetch(new Request('https://w.test/profile', { headers: { Cookie: 'mw_dash=garbage.value' } }), env, ctx); check('forged/garbage cookie -> 401', a.status === 401);
const pre = await worker.fetch(new Request('https://w.test/models', { method: 'OPTIONS', headers: { Origin: 'https://yanai-lez.github.io' } }), env, ctx);
check('CORS preflight no longer allows the old X-Dashboard-Token header', !/X-Dashboard-Token/.test(pre.headers.get('Access-Control-Allow-Headers') || ''));

globalThis.fetch = realFetch;
console.log(fails ? `\nworker: ${fails} FAILED` : '\nworker: ALL PASSED');
process.exit(fails ? 1 : 0);
