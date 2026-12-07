// Tests for worker/src/index.js with a mocked api.sh and in-memory cache.
import worker, { DEBUG_MODEL_IDS, DEBUG_COMMENT_IDS } from '../worker/src/index.js';
const upstreamLog = [];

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
    upstreamLog.push({ path: u.pathname, params: Object.fromEntries(u.searchParams) });
    return new Response(JSON.stringify({ model_id: Number(u.searchParams.get('id')), total: 1, items: [{ id: 3349436, user: { uid: 1 }, replies: 2 }], next_offset: null, credits_used: 1 }), { status: 200 });
  }
  if (u.pathname === '/makerworld/v1/comment/replies') {
    upstreamLog.push({ path: u.pathname, params: Object.fromEntries(u.searchParams) });
    return new Response(JSON.stringify({ comment: { id: 3349436 }, replies: [{ id: 1 }, { id: 2 }], total: 2, next_offset: null, credits_used: 1 }), { status: 200 });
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

const env = { API_KEY: 'TEST_KEY', ALLOWED_ORIGINS: 'https://yanai-lez.github.io' };
const ctx = { waitUntil() {} };
const get = async (path) => {
  const res = await worker.fetch(new Request('https://w.test' + path, { headers: { Origin: 'https://yanai-lez.github.io' } }), env, ctx);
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
const post = async (path, body, e = env) => {
  const res = await worker.fetch(new Request('https://w.test' + path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: { Origin: 'https://yanai-lez.github.io' } }), e, ctx);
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

// ---- temporary /debug/comments and /debug/replies ----
const dbgEnv = { ...env, DEBUG_TOKEN: 'D'.repeat(40) };
const dbg = async (path, { token, e = dbgEnv, method = 'GET' } = {}) => {
  const headers = { Origin: 'https://yanai-lez.github.io' };
  if (token !== undefined) headers['X-Debug-Token'] = token;
  const res = await worker.fetch(new Request('https://w.test' + path, { method, headers }), e, ctx);
  return { status: res.status, body: await res.json(), headers: res.headers };
};
const savedComments = [...DEBUG_COMMENT_IDS];

reset(); upstreamLog.length = 0;
r = await dbg('/debug/comments?id=3578041', { e: env });
check('debug: DEBUG_TOKEN missing -> 503 debug_not_configured', r.status === 503 && r.body.error === 'debug_not_configured');
check('debug: missing secret makes no api.sh call', apiCalls === 0);

r = await dbg('/debug/comments?id=3578041');
check('debug: no token header -> 401 unauthorized', r.status === 401 && r.body.error === 'unauthorized');
r = await dbg('/debug/comments?id=3578041', { token: 'wrong' });
check('debug: wrong token -> 401 (length mismatch)', r.status === 401);
r = await dbg('/debug/comments?id=3578041', { token: 'X'.repeat(40) });
check('debug: same-length wrong token -> 401', r.status === 401);
check('debug: refused tokens make no api.sh call', apiCalls === 0);

r = await dbg('/debug/comments?id=40146', { token: dbgEnv.DEBUG_TOKEN });
check('debug: unapproved model id -> 400 model_not_allowed', r.status === 400 && r.body.error === 'model_not_allowed');
r = await dbg('/debug/comments', { token: dbgEnv.DEBUG_TOKEN });
check('debug: missing id -> 400', r.status === 400);
check('debug: refused model ids make no api.sh call', apiCalls === 0);

r = await dbg('/debug/comments?id=3578041', { token: dbgEnv.DEBUG_TOKEN, method: 'POST' });
check('debug: POST is rejected with 405', r.status === 405);

reset(); upstreamLog.length = 0;
r = await dbg('/debug/comments?id=3578041&fresh=1&raw=1&limit=999', { token: dbgEnv.DEBUG_TOKEN });
check('debug: approved id returns 200 with raw upstream JSON', r.status === 200 && r.body.items?.[0]?.id === 3349436 && r.body.model_id === 3578041);
check('debug: response is not cached', (r.headers.get('Cache-Control') || '').includes('no-store'));
const cl = upstreamLog.at(-1);
check('debug: upstream params are fixed (kind/sort/limit/offset), client fresh/raw/limit ignored',
  cl.path === '/makerworld/v1/model/comments' && cl.params.kind === 'comments' && cl.params.sort === 'newest' && cl.params.limit === '50' && cl.params.offset === '0' && !('fresh' in cl.params) && !('raw' in cl.params));
const before2 = apiCalls;
await dbg('/debug/comments?id=3578041', { token: dbgEnv.DEBUG_TOKEN });
check('debug: second identical call goes upstream again (no cache)', apiCalls === before2 + 1);

reset();
r = await dbg('/debug/comments?id=3178250', { token: dbgEnv.DEBUG_TOKEN });
check('debug: second approved model id is allowed', r.status === 200 && r.body.model_id === 3178250);

check('debug: allowlist contains exactly the two approved model ids', JSON.stringify(DEBUG_MODEL_IDS) === JSON.stringify(['3578041', '3178250']));

reset(); upstreamLog.length = 0;
r = await dbg('/debug/replies?comment_id=3349436', { token: dbgEnv.DEBUG_TOKEN });
check('debug: replies refused while DEBUG_COMMENT_IDS is empty -> 403', r.status === 403 && r.body.error === 'comment_not_allowed');
check('debug: refused comment makes no api.sh call', apiCalls === 0);

DEBUG_COMMENT_IDS.push('3349436');
reset(); upstreamLog.length = 0;
r = await dbg('/debug/replies?comment_id=3349436', { token: dbgEnv.DEBUG_TOKEN });
check('debug: listed comment id returns 200 with raw replies JSON', r.status === 200 && Array.isArray(r.body.replies) && r.body.replies.length === 2);
const rl = upstreamLog.at(-1);
check('debug: replies upstream params are fixed (comment_id, limit 50, offset 0)',
  rl.path === '/makerworld/v1/comment/replies' && rl.params.comment_id === '3349436' && rl.params.limit === '50' && rl.params.offset === '0' && !('fresh' in rl.params));

r = await dbg('/debug/replies?comment_id=9999999', { token: dbgEnv.DEBUG_TOKEN });
check('debug: unlisted comment id -> 403', r.status === 403);
r = await dbg('/debug/replies?comment_id=3349436x', { token: dbgEnv.DEBUG_TOKEN });
check('debug: non-numeric comment id -> 400', r.status === 400 && r.body.error === 'bad_comment_id');
r = await dbg('/debug/replies', { token: dbgEnv.DEBUG_TOKEN });
check('debug: missing comment_id -> 400', r.status === 400);
r = await dbg('/debug/replies?comment_id=3349436', { token: 'nope' });
check('debug: replies also require the token', r.status === 401);
DEBUG_COMMENT_IDS.length = 0; DEBUG_COMMENT_IDS.push(...savedComments);

// upstream failure is passed through with a clear status
reset();
const realUpstreamFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => String(url).includes('/model/comments')
  ? new Response('nope', { status: 429 }) : realUpstreamFetch(url, init);
r = await dbg('/debug/comments?id=3578041', { token: dbgEnv.DEBUG_TOKEN });
check('debug: api.sh 429 -> 429 rate_limited (clear error)', r.status === 429 && r.body.error === 'rate_limited');
globalThis.fetch = realUpstreamFetch;

// non-debug routes still reject unknown paths (debug routes must not widen the router)
r = await get('/debug/other');
check('debug: other /debug paths still 404', r.status === 404);

globalThis.fetch = realFetch;
console.log(fails ? `\nworker: ${fails} FAILED` : '\nworker: ALL PASSED');
process.exit(fails ? 1 : 0);
