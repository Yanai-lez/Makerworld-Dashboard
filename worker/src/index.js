// Cloudflare Worker: secure proxy between the GitHub Pages site and api.sh.
// The API key lives in a Worker secret (API_KEY), never in the frontend.
// Only fields documented on api.sh MakerWorld pages are returned.
// No scheduled/daily calls: every upstream call happens on a user request and is cached.

const BASE = 'https://api.api.sh/makerworld/v1';
const PROFILE_CACHE_SECONDS = 600;   // profile: 1 credit per call
const MODELS_CACHE_SECONDS = 1800;   // model list: 1 credit per page of 20 models
const PAGE_SIZE = 20;                // documented maximum for /user/models
const MIN_FORCE_INTERVAL_MS = 120000; // refresh=1 is honoured at most once per 2 min, so visitors cannot burn credits
const MAX_PAGES_PER_TYPE = 100;      // safety cap: 2000 models per type

// Verified profile fields (api.sh /user docs). Anything else is dropped.
const NUMERIC = ['followers', 'following', 'likes_received', 'collections_received',
  'downloads_received', 'boosts_received', 'level'];
const TEXT = ['uid', 'handle', 'name', 'url', 'avatar', 'banner', 'bio', 'created_at'];

// Verified model fields (api.sh /user/models docs). Anything else is dropped.
const MODEL_NUMERIC = ['likes', 'collections', 'downloads', 'prints', 'comments', 'boosts'];
const MODEL_TEXT = ['title', 'slug', 'url', 'cover', 'type', 'license', 'created_at'];
const MODEL_FLAGS = ['featured', 'exclusive', 'official', 'printable', 'contest'];

function corsHeaders(origin, allowed) {
  const list = allowed.split(',').map(s => s.trim());
  const allow = list.includes(origin) ? origin : list[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });
}

// Decide whether a cached result may be served. A forced refresh only
// bypasses the cache when the cached copy is older than MIN_FORCE_INTERVAL_MS.
function usableCache(cached, force) {
  if (!force) return true;
  const age = Date.now() - Date.parse(cached?.fetched_at || 0);
  return !(age >= MIN_FORCE_INTERVAL_MS);
}

function pickProfile(data) {
  const out = {};
  for (const k of NUMERIC) {
    const v = data?.[k];
    out[k] = typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  for (const k of TEXT) {
    const v = data?.[k];
    out[k] = typeof v === 'string' ? v : (v ?? null);
  }
  out.links = Array.isArray(data?.links) ? data.links : [];
  out.certified = data?.certified ?? null;
  out.showcase_models = Array.isArray(data?.showcase_models)
    ? data.showcase_models.map(m => ({
        id: m?.id ?? null, title: m?.title ?? null, url: m?.url ?? null,
        cover: m?.cover ?? null, exclusive: m?.exclusive ?? null,
      }))
    : [];
  return out;
}

function pickModel(m) {
  // api.sh returns model ids as numbers (e.g. 40146), so convert to string.
  const out = { id: m?.id != null ? String(m.id) : null };
  for (const k of MODEL_NUMERIC) {
    const v = m?.[k];
    out[k] = typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  for (const k of MODEL_TEXT) out[k] = typeof m?.[k] === 'string' ? m[k] : null;
  for (const k of MODEL_FLAGS) out[k] = typeof m?.[k] === 'boolean' ? m[k] : null;
  out.tags = Array.isArray(m?.tags) ? m.tags.filter(t => typeof t === 'string') : [];
  out.creator = m?.creator
    ? {
        uid: m.creator.uid ?? null,
        handle: m.creator.handle ?? null,
        name: m.creator.name ?? null,
        url: m.creator.url ?? null,
        // MakerWorld exposes the creator's current level on each model.
        level: typeof m.creator.level === 'number' && Number.isFinite(m.creator.level) ? m.creator.level : null,
      }
    : null;
  return out;
}

// api.sh may report when its own data was sampled (fetched_at) and whether it came from its cache.
// We pass these through ONLY when present and well-formed; otherwise null ("unknown"), never a guess.
const upstreamStamp = d => ({
  at: typeof d?.fetched_at === 'string' && !Number.isNaN(Date.parse(d.fetched_at)) ? d.fetched_at : null,
  cached: typeof d?.cached === 'boolean' ? d.cached : null,
});

// Shared upstream call with status handling. Returns { ok, data } or { ok:false, status, error, ... }.
async function upstreamGet(env, path, params) {
  if (!env.API_KEY) return { ok: false, status: 500, error: 'config', message: 'API_KEY secret is missing' };
  const qs = Object.entries(params).map(([k, v]) => k + '=' + encodeURIComponent(String(v))).join('&');
  let res;
  try {
    res = await fetch(BASE + path + '?' + qs, {
      headers: { 'x-api-key': env.API_KEY, 'Accept': 'application/json' },
    });
  } catch (err) {
    return { ok: false, status: 502, error: 'upstream_unreachable', message: String(err) };
  }
  if (res.status === 401 || res.status === 403)
    return { ok: false, status: 502, error: 'auth', message: 'api.sh rejected the API key', upstream_status: res.status };
  if (res.status === 429)
    return { ok: false, status: 429, error: 'rate_limited', message: 'api.sh rate limit reached, try later' };
  if (!res.ok)
    return { ok: false, status: 502, error: 'upstream_error', upstream_status: res.status };
  try {
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false, status: 502, error: 'bad_json', message: 'api.sh returned non-JSON' };
  }
}

// Concurrent requests (several tabs, or page load + /sync arriving together) share ONE upstream fetch instead of
// each paying api.sh credits while the cache is still empty. Per-isolate only: it cannot coordinate across isolates.
const inflight = new Map();
function shareInflight(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = Promise.resolve().then(fn).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
const getProfile = (env, ctx, user, force) => shareInflight('profile:' + user, () => getProfileUncoalesced(env, ctx, user, force));
const getModels = (env, ctx, user, force) => shareInflight('models:' + user, () => getModelsUncoalesced(env, ctx, user, force));

async function getProfileUncoalesced(env, ctx, user, force) {
  const cache = caches.default;
  const cacheKey = new Request('https://cache.local/profile/' + encodeURIComponent(user));

  {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const cached = await hit.json();
      if (usableCache(cached, force)) return { ok: true, cached: true, data: cached };
    }
  }

  const up = await upstreamGet(env, '/user', { user });
  if (!up.ok) return up;
  const raw = up.data;

  if (raw?.likes_received === undefined || raw?.likes_received === null) {
    return {
      ok: false, status: 502, error: 'field_missing',
      message: 'likes_received was not found in the response',
      top_level_keys: Object.keys(raw || {}),
    };
  }

  const stamp = upstreamStamp(raw);
  // fetched_at = when THIS Worker retrieved the data. upstream_* = what api.sh itself reported (null if it did not).
  const data = { ...pickProfile(raw), user, credits_used: Number(raw.credits_used) || 1,
    fetched_at: new Date().toISOString(), upstream_fetched_at: stamp.at, upstream_cached: stamp.cached,
    source: 'api.sh /makerworld/v1/user' };
  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + PROFILE_CACHE_SECONDS },
  })));
  return { ok: true, cached: false, data };
}

// Fetch every page of one model type. Never stops silently: it verifies the
// number of models received against the API's own "total" value.
async function fetchAllModelsOfType(env, user, type) {
  const models = [];
  let offset = 0;
  let pages = 0;
  let credits = 0;
  let total = null;
  let oldestAt = null;       // oldest api.sh sampling time across pages (null if any page lacked one)
  let anyCached = false;
  let allStamped = true;
  let cachedKnown = true;

  while (true) {
    if (pages >= MAX_PAGES_PER_TYPE)
      return { ok: false, status: 502, error: 'incomplete', message: 'page limit reached for type ' + type, type };

    const up = await upstreamGet(env, '/user/models', { user, type, sort: 'newest', limit: PAGE_SIZE, offset });
    if (!up.ok) return { ...up, type, pages_fetched: pages, models_received: models.length };

    const d = up.data;
    if (!Array.isArray(d?.models))
      return { ok: false, status: 502, error: 'field_missing', message: 'models list not found', type, top_level_keys: Object.keys(d || {}) };

    pages += 1;
    const st = upstreamStamp(d);
    if (st.at === null) allStamped = false; else if (oldestAt === null || Date.parse(st.at) < Date.parse(oldestAt)) oldestAt = st.at;
    if (st.cached === null) cachedKnown = false; else if (st.cached) anyCached = true;
    credits += Number(d.credits_used) || 1;
    if (total === null && typeof d.total === 'number') total = d.total;
    for (const m of d.models) models.push(pickModel(m));

    const next = d.next_offset;
    if (next === null || next === undefined) break;
    if (d.models.length === 0 || typeof next !== 'number')
      return { ok: false, status: 502, error: 'incomplete', message: 'pagination returned an unexpected page', type, pages_fetched: pages };
    offset = next;
  }

  if (total !== null && models.length !== total)
    return { ok: false, status: 502, error: 'incomplete', message: 'received ' + models.length + ' of ' + total + ' models', type, pages_fetched: pages };

  return { ok: true, type, models, pages, credits, total,
    upstream_fetched_at: allStamped ? oldestAt : null, upstream_cached: cachedKnown ? anyCached : null };
}

async function getModelsUncoalesced(env, ctx, user, force) {
  const cache = caches.default;
  // v3 includes creator.level; bypass older cached model responses that did not retain it.
  const cacheKey = new Request('https://cache.local/models-v3/' + encodeURIComponent(user));

  {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const cached = await hit.json();
      if (usableCache(cached, force)) return { ok: true, cached: true, data: cached };
    }
  }

  const byType = {};
  let credits = 0;
  let pages = 0;
  const all = [];
  const stamps = [];
  for (const type of ['3d', '2d']) {
    const r = await fetchAllModelsOfType(env, user, type);
    if (!r.ok) return r; // never cache or return partial data
    byType[type] = r.total;
    credits += r.credits;
    pages += r.pages;
    stamps.push(r);
    all.push(...r.models);
  }

  const seen = new Set();
  const models = all.filter(m => {
    if (!m.id || seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });

  // Consistency check: the list must match the API's own per-type totals.
  const expected = Object.values(byType).reduce((a, b) => a + (b || 0), 0);
  if (models.length !== expected)
    return { ok: false, status: 502, error: 'incomplete',
      message: 'received ' + models.length + ' models but the API reports ' + expected, totals_by_type: byType };

  // The profile endpoint may return level:null. The models endpoint includes
  // the creator's current level, so use the first valid value from this user's models.
  const creatorLevel = models.find(m => typeof m.creator?.level === 'number' && Number.isFinite(m.creator.level))?.creator.level ?? null;

  const data = {
    user,
    creator_level: creatorLevel,
    total: models.length,
    totals_by_type: byType,
    pages_fetched: pages,
    credits_used: credits,
    models,
    fetched_at: new Date().toISOString(),
    upstream_fetched_at: stamps.every(x => x.upstream_fetched_at) ? stamps.map(x => x.upstream_fetched_at).reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null,
    upstream_cached: stamps.every(x => x.upstream_cached !== null) ? stamps.some(x => x.upstream_cached) : null,
    source: 'api.sh /makerworld/v1/user/models',
  };

  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + MODELS_CACHE_SECONDS },
  })));
  return { ok: true, cached: false, data };
}

// ---- Google Sheets sync ----
// The payload is built HERE from the Worker's own verified data. The request body is ignored, so a caller
// can never write invented numbers into the spreadsheet. api.sh is never forced: this reuses the cache.
function buildSheetsPayload(profile, models) {
  return {
    snapshot_id: String(profile.fetched_at) + '|' + String(models.fetched_at),
    fetched_at: models.fetched_at,
    // oldest api.sh sampling time among the two sources; null if either is unknown
    upstream_fetched_at: profile.upstream_fetched_at && models.upstream_fetched_at
      ? (Date.parse(profile.upstream_fetched_at) < Date.parse(models.upstream_fetched_at) ? profile.upstream_fetched_at : models.upstream_fetched_at)
      : null,
    upstream_cached: typeof profile.upstream_cached === 'boolean' && typeof models.upstream_cached === 'boolean'
      ? (profile.upstream_cached || models.upstream_cached) : null,
    profile,
    models,
  };
}

async function syncToSheets(env, ctx, user) {
  const p = await getProfile(env, ctx, user, false);
  if (!p.ok) return p;
  const m = await getModels(env, ctx, user, false);
  if (!m.ok) return m;
  const payload = buildSheetsPayload(p.data, m.data);

  // Skip the Apps Script call when this exact snapshot was already recorded (Apps Script also checks).
  const doneKey = new Request('https://cache.local/synced/' + encodeURIComponent(payload.snapshot_id));
  if (await caches.default.match(doneKey))
    return { ok: true, status: 200, data: { ok: true, already_recorded: true, snapshot_id: payload.snapshot_id } };

  let upstream, result;
  try {
    upstream = await fetch(env.SHEETS_WEB_APP_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, token: env.SHEETS_SYNC_TOKEN }),
    });
    result = await upstream.json();
  } catch (err) {
    return { ok: false, status: 502, error: 'sheets_unreachable', message: String(err) };
  }
  if (!upstream.ok || result?.ok !== true)
    return { ok: false, status: 502, error: 'sheets_write_failed', details: result?.error || 'unknown', upstream_status: result?.status || upstream.status };

  ctx.waitUntil(caches.default.put(doneKey, new Response('1', { headers: { 'Cache-Control': 'max-age=86400' } })));
  return { ok: true, status: 200, data: { ok: true, snapshot_id: result.snapshot_id, already_recorded: result.already_recorded === true,
    models_table_updated: result.models_table_updated ?? null } };
}

// ---- Temporary comment diagnostics (GET /debug/*) ----
// Raw api.sh responses for checking how comments and replies are counted. Temporary: remove after the audit.
// Protected by the DEBUG_TOKEN secret (header X-Debug-Token). Fails closed if the secret is missing.
// Only the approved model ids may be queried. Replies are allowed only for comment ids listed in
// DEBUG_COMMENT_IDS, which is filled in after the first /debug/comments response has been checked.
// Nothing here is cached and nothing is written to Google Sheets.
export const DEBUG_MODEL_IDS = ['3578041', '3178250'];
export const DEBUG_COMMENT_IDS = [];

// Constant-time string comparison, so the token check does not leak its length or content through timing.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Returns a Response when the request must stop, or null when it may continue.
function debugGate(request, env) {
  if (!env.DEBUG_TOKEN) return json({ error: 'debug_not_configured', message: 'DEBUG_TOKEN secret is not set on the Worker.' }, 503, {});
  if (!safeEqual(request.headers.get('X-Debug-Token') || '', env.DEBUG_TOKEN))
    return json({ error: 'unauthorized', message: 'missing or wrong X-Debug-Token header' }, 401, {});
  return null;
}

// Pass the upstream JSON through unchanged. Upstream failures keep their own error shape.
function debugPassThrough(up) {
  if (up.ok) return json(up.data, 200, {});
  const { ok, status, ...err } = up;
  return json(err, status, {});
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGINS || 'https://yanai-lez.github.io');

    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    const route = url.pathname;

    if (route === '/sync') {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
      if (!env.SHEETS_WEB_APP_URL || !env.SHEETS_SYNC_TOKEN)
        return json({ error: 'sheets_not_configured', message: 'Google Sheets sync is not configured on the Worker.' }, 503, cors);
      const r = await syncToSheets(env, ctx, env.MW_USER || '@user_3739418793');
      if (!r.ok) { const { ok, status, ...err } = r; return json(err, status, cors); }
      return json(r.data, 200, cors);
    }

    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);

    if (route === '/debug/comments' || route === '/debug/replies') {
      const denied = debugGate(request, env);
      if (denied) return denied;

      if (route === '/debug/comments') {
        const id = url.searchParams.get('id') || '';
        if (!DEBUG_MODEL_IDS.includes(id))
          return json({ error: 'model_not_allowed', message: 'id must be one of the approved model ids', allowed: DEBUG_MODEL_IDS }, 400, {});
        // Fixed parameters: first page only, no fresh, no raw. Each call costs 1 api.sh credit.
        return debugPassThrough(await upstreamGet(env, '/model/comments', { id, kind: 'comments', sort: 'newest', limit: 50, offset: 0 }));
      }

      const commentId = url.searchParams.get('comment_id') || '';
      if (!/^\d+$/.test(commentId))
        return json({ error: 'bad_comment_id', message: 'comment_id must be a numeric id' }, 400, {});
      if (!DEBUG_COMMENT_IDS.includes(commentId))
        return json({ error: 'comment_not_allowed', message: 'comment_id is not in DEBUG_COMMENT_IDS (add it in the code and redeploy)', allowed: DEBUG_COMMENT_IDS }, 403, {});
      return debugPassThrough(await upstreamGet(env, '/comment/replies', { comment_id: commentId, limit: 50, offset: 0 }));
    }

    if (route !== '/likes' && route !== '/profile' && route !== '/models')
      return json({ error: 'not_found' }, 404, cors);

    const user = env.MW_USER || '@user_3739418793';
    const force = url.searchParams.get('refresh') === '1';

    if (route === '/models') {
      const r = await getModels(env, ctx, user, force);
      if (!r.ok) {
        const { ok, status, ...err } = r;
        return json(err, status, cors);
      }
      return json({ ...r.data, cached: r.cached }, 200, cors);
    }

    const r = await getProfile(env, ctx, user, force);
    if (!r.ok) {
      const { ok, status, ...err } = r;
      return json(err, status, cors);
    }

    const d = r.data;
    const body = route === '/likes'
      ? { user: d.user, likes_received: d.likes_received, fetched_at: d.fetched_at, source: d.source }
      : d;
    return json({ ...body, cached: r.cached }, 200, cors);
  },
};
