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
let stampMode = null; // null = api.sh sends no fetched_at/cached; 'cold'/'warm' = it does
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  apiCalls++;
  const u = new URL(url);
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

globalThis.fetch = realFetch;
console.log(fails ? `\nworker: ${fails} FAILED` : '\nworker: ALL PASSED');
process.exit(fails ? 1 : 0);
