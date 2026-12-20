// Cloudflare Worker: secure proxy between the GitHub Pages site and api.sh.
// The API key lives in a Worker secret (API_KEY), never in the frontend.
// Only fields documented on api.sh MakerWorld pages are returned.
// No scheduled/daily calls: every upstream call happens on a user request and is cached.

import { userRoute } from './user.js';
import { hasSessionSecret, hasServiceToken, makeCookieValue, setCookieHeader, clearCookieHeader, readSession, authorizeRequest, exchangeHandoff, renewNonce, renewFinish, revokeFamily, forgetLiveness } from './auth.js';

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
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin',
  };
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });
}

// ---- Access control ----
// Everything that can call api.sh (refresh, cold cache, full refresh, Google Sheets syncs) and every read of the
// dashboard data needs a browser session created by the Admin Center Handoff (see auth.js).
// Fails closed: no valid session means no data and no api.sh call.
const NEEDS_TOKEN = { ok: false, status: 401, error: 'token_required', message: 'A dashboard session is required.' };

// Routes that the Worker answers itself. Everything else GET is served from the static assets.
// Server-side permission per route (approved matrix). Owner (admin) passes every check except refresh rules below.
const ROUTE_PERM = { '/likes': 'account_data', '/profile': 'account_data', '/comments': 'account_data', '/models': 'manual_models_view', '/sync': 'sheets_sync', '/sync-comments': 'sheets_sync' };
const canUse = (auth, perm) => auth.ok && (auth.role === 'owner' || (auth.role === 'user' && (auth.permissions || []).includes(perm)));

const API_ROUTES = new Set(['/likes', '/profile', '/models', '/comments', '/sync', '/sync-comments', '/me', '/me/rename', '/me/disconnect', '/me/ack']);
const MODE_TEXT = { maintenance: 'האתר בתחזוקה כרגע. נא לנסות שוב מאוחר יותר.', emergency: 'האתר לא זמין כרגע.' };
const ALLOWED_ORIGIN_LIST = env => (env.ALLOWED_ORIGINS || 'https://yanai-lez.github.io').split(',').map(s => s.trim());
const originOk = (origin, url, env) => origin !== '' && (origin === url.origin || ALLOWED_ORIGIN_LIST(env).includes(origin));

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
const getProfile = (env, ctx, user, force, spend) => shareInflight('profile:' + user + (spend ? ':s' : ''), () => getProfileUncoalesced(env, ctx, user, force, spend));
const getModels = (env, ctx, user, force, spend) => shareInflight('models:' + user + (spend ? ':s' : ''), () => getModelsUncoalesced(env, ctx, user, force, spend));

async function getProfileUncoalesced(env, ctx, user, force, spend) {
  const cache = caches.default;
  const cacheKey = new Request('https://cache.local/profile/' + encodeURIComponent(user));

  {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const cached = await hit.json();
      if (usableCache(cached, force)) return { ok: true, cached: true, data: cached };
    }
  }

  if (!spend) return NEEDS_TOKEN;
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

async function getModelsUncoalesced(env, ctx, user, force, spend) {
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

  if (!spend) return NEEDS_TOKEN;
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
  const p = await getProfile(env, ctx, user, false, true);
  if (!p.ok) return p;
  const m = await getModels(env, ctx, user, false, true);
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

// ---- Comments count (comments + ratings by others, replies NOT counted) ----
// api.sh /model/comments with kind=all and limit=1 returns "total" = top-level comments + ratings (verified on two models
// against the full item list; replies are only inside items[].replies and are not part of "total").
// One credit per model. Used ONLY by the "full refresh". The result is cached for a long time, so the normal refresh never pays for it.
const COMMENTS_CACHE_SECONDS = 7 * 24 * 3600;
const COMMENTS_MIN_FORCE_INTERVAL_MS = 30 * 60 * 1000; // a full refresh is honoured at most once per 30 min
const COMMENTS_CONCURRENCY = 4;

const commentsCacheKey = user => new Request('https://cache.local/comments-v1/' + encodeURIComponent(user));

async function readCommentsCache(user) {
  const hit = await caches.default.match(commentsCacheKey(user));
  return hit ? await hit.json() : null;
}

// Returns the count, or null when the response does not carry a trustworthy number. Never 0 as a guess.
function pickTotal(d) {
  return typeof d?.total === 'number' && Number.isFinite(d.total) && d.total >= 0 ? d.total : null;
}

async function fetchCommentCounts(env, ids) {
  const counts = {};
  let credits = 0;
  const failed = [];
  const queue = [...ids];
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      const up = await upstreamGet(env, '/model/comments', { id, kind: 'all', sort: 'newest', limit: 1, offset: 0 });
      if (!up.ok) { counts[id] = null; failed.push({ id, error: up.error, status: up.status }); continue; }
      credits += Number(up.data?.credits_used) || 1;
      const total = pickTotal(up.data);
      if (total === null) { counts[id] = null; failed.push({ id, error: 'no_total' }); continue; }
      counts[id] = {
        others: total,
        api_comment_count: typeof up.data.comment_count === 'number' ? up.data.comment_count : null,
        api_rating_count: typeof up.data.rating_count === 'number' ? up.data.rating_count : null,
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(COMMENTS_CONCURRENCY, ids.length) }, worker));
  return { counts, credits, failed };
}

// GET /comments            -> the saved result, no credits. { available:false } when no full refresh has run yet.
// GET /comments?refresh=1  -> full refresh: 1 credit per model, at most once per 30 minutes.
async function getComments(env, ctx, user, force) {
  const cached = await readCommentsCache(user);
  if (!force) return { ok: true, data: cached ? { ...cached, available: true, cached: true } : { available: false } };
  if (cached && Date.now() - Date.parse(cached.fetched_at || 0) < COMMENTS_MIN_FORCE_INTERVAL_MS)
    return { ok: true, data: { ...cached, available: true, cached: true, throttled: true } };

  const m = await getModels(env, ctx, user, false, true);
  if (!m.ok) return m;
  const ids = m.data.models.map(x => x.id).filter(Boolean);
  const { counts, credits, failed } = await fetchCommentCounts(env, ids);
  // A model that failed keeps its previous value when there is one; otherwise it stays null (unknown), never 0.
  const merged = {};
  for (const id of ids) merged[id] = counts[id] ?? cached?.models?.[id] ?? null;
  const data = {
    user, fetched_at: new Date().toISOString(), credits_used: credits, models_count: ids.length,
    complete: failed.length === 0, failed, models: merged,
    titles: Object.fromEntries(m.data.models.map(x => [x.id, x.title])),
    rule: 'comments + ratings written by others on the model page; replies are not counted',
    source: 'api.sh /makerworld/v1/model/comments kind=all',
  };
  ctx.waitUntil(caches.default.put(commentsCacheKey(user), new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + COMMENTS_CACHE_SECONDS },
  })));
  return { ok: true, data: { ...data, available: true, cached: false } };
}

// POST /sync-comments: sends the SAVED comments result to Google Sheets. No api.sh calls, no credits.
// The body is ignored, so a caller can never write invented numbers into the spreadsheet.
async function syncCommentsToSheets(env, user) {
  const c = await readCommentsCache(user);
  if (!c) return { ok: false, status: 409, error: 'no_comments_data', message: 'Run a full refresh first.' };
  const rows = Object.keys(c.models).map(id => ({
    model_id: id, title: c.titles?.[id] ?? null,
    comments_others: c.models[id]?.others ?? null,
    api_comment_count: c.models[id]?.api_comment_count ?? null,
    api_rating_count: c.models[id]?.api_rating_count ?? null,
  }));
  let upstream, result;
  try {
    upstream = await fetch(env.SHEETS_WEB_APP_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'comments', token: env.SHEETS_SYNC_TOKEN, snapshot_id: 'C|' + c.fetched_at,
        fetched_at: c.fetched_at, complete: c.complete === true, rule: c.rule, rows }),
    });
    result = await upstream.json();
  } catch (err) {
    return { ok: false, status: 502, error: 'sheets_unreachable', message: String(err) };
  }
  if (!upstream.ok || result?.ok !== true)
    return { ok: false, status: 502, error: 'sheets_write_failed', details: result?.error || 'unknown', upstream_status: result?.status || upstream.status };
  return { ok: true, status: 200, data: { ok: true, already_recorded: result.already_recorded === true, rows: rows.length } };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGINS || 'https://yanai-lez.github.io');

    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    const route = url.pathname;

    // ---- Browser session: Admin Center Handoff (see auth.js) ----
    if (route === '/auth/handoff') {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
      if (!originOk(origin, url, env)) return json({ error: 'origin_not_allowed' }, 403, cors);
      if (!hasSessionSecret(env) || !hasServiceToken(env)) return json({ error: 'not_configured' }, 503, cors);
      let body = null; try { body = await request.json(); } catch {}
      const sess = await exchangeHandoff(env, body);
      if (!sess) return json({ error: 'handoff_failed' }, 401, cors);
      const value = await makeCookieValue(env, sess.fam, sess.iat, sess.abs);
      return json({ ok: true }, 200, { ...cors, 'Set-Cookie': setCookieHeader(value, (sess.abs - Date.now()) / 1000) });
    }
    if (route === '/auth/renew') {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
      if (!originOk(origin, url, env)) return json({ error: 'origin_not_allowed' }, 403, cors);
      if (!hasSessionSecret(env) || !hasServiceToken(env)) return json({ error: 'not_configured' }, 503, cors);
      const s = await readSession(request, env);
      if (!s || Date.now() >= s.abs) return json({ error: 'session_required' }, 401, { ...cors, 'Set-Cookie': clearCookieHeader() });
      let body = {}; try { body = await request.json(); } catch {}
      if (typeof body.nonce !== 'string') {
        // step 1: a fresh single-use nonce for this family (the family is read from the signed cookie, not from the body)
        const nonce = await renewNonce(env, s.fam);
        if (!nonce) return json({ error: 'session_required' }, 401, { ...cors, 'Set-Cookie': clearCookieHeader() });
        return json({ ok: true, nonce, family_id: s.fam }, 200, cors);
      }
      // step 2: signed nonce. The family comes from the cookie. abs is copied, never extended.
      if (typeof body.signature !== 'string') return json({ error: 'bad_request' }, 400, cors);
      const ok = await renewFinish(env, s.fam, body.nonce, body.signature);
      if (!ok) return json({ error: 'session_required' }, 401, { ...cors, 'Set-Cookie': clearCookieHeader() });
      const value = await makeCookieValue(env, s.fam, s.iat, s.abs);
      return json({ ok: true }, 200, { ...cors, 'Set-Cookie': setCookieHeader(value, (s.abs - Date.now()) / 1000) });
    }
    if (route === '/auth/logout') {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
      if (!originOk(origin, url, env)) return json({ error: 'origin_not_allowed' }, 403, cors);
      const s = await readSession(request, env);
      const serverRevoked = s ? await revokeFamily(env, s.fam) : false;
      return json({ ok: true, server_revoked: serverRevoked }, 200, { ...cors, 'Set-Cookie': clearCookieHeader() });
    }

    // Static dashboard files (same origin as the API). The Worker answers only GETs for non-API paths.
    if (request.method === 'GET' && !API_ROUTES.has(route) && env.ASSETS) return env.ASSETS.fetch(request);

    const auth = await authorizeRequest(request, env);
    const authorized = auth.ok && (request.method === 'GET' || originOk(origin, url, env));
    // Do not clear the cookie here: after the 15-minute sliding window the browser must still send it to /auth/renew.
    // The signed exp/abs in the cookie are enforced by authorizeRequest, so an expired session stays denied.
    const denied = async () => {
      if (auth.reason === 'app_mode') {
        // Maintenance / emergency: regular users are blocked. The session is not cleared, so it can resume after normal mode.
        return json({ error: auth.mode, message: auth.mode_message || MODE_TEXT[auth.mode] || MODE_TEXT.maintenance }, 503, cors);
      }
      const { ok, status, ...err } = NEEDS_TOKEN;
      const s = await readSession(request, env);
      // Clear the cookie only when the session is truly over (absolute limit or unreadable).
      const over = !s || Date.now() >= s.abs;
      return json(err, status, over ? { ...cors, 'Set-Cookie': clearCookieHeader() } : cors);
    };

    // Regular user area: own device only. Owner (admin) sessions are refused here.
    if (route === '/me' || route.startsWith('/me/')) {
      if (!auth.ok) return denied();
      if (auth.role !== 'user') return json({ error: 'not_user' }, 403, cors);
      const isGet = request.method === 'GET' && route === '/me';
      const isPost = request.method === 'POST' && route !== '/me' && originOk(origin, url, env);
      if (!isGet && !isPost) return json({ error: 'method_not_allowed' }, 405, cors);
      const res = await userRoute(env, request, route, auth, cors);
      return res || json({ error: 'not_found' }, 404, cors);
    }

    if (route === '/sync') {
      if (env.TEST_MODE) return json({ error: 'disabled_in_test', message: 'Google Sheets writes are disabled in the test environment.' }, 403, cors);
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
      if (!authorized) return denied();
      if (!canUse(auth, 'sheets_sync')) return json({ error: 'not_permitted' }, 403, cors);
      if (!env.SHEETS_WEB_APP_URL || !env.SHEETS_SYNC_TOKEN)
        return json({ error: 'sheets_not_configured', message: 'Google Sheets sync is not configured on the Worker.' }, 503, cors);
      const r = await syncToSheets(env, ctx, env.MW_USER || '@user_3739418793');
      if (!r.ok) { const { ok, status, ...err } = r; return json(err, status, cors); }
      return json(r.data, 200, cors);
    }

    if (route === '/sync-comments') {
      if (env.TEST_MODE) return json({ error: 'disabled_in_test', message: 'Google Sheets writes are disabled in the test environment.' }, 403, cors);
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
      if (!authorized) return denied();
      if (!canUse(auth, 'sheets_sync')) return json({ error: 'not_permitted' }, 403, cors);
      if (!env.SHEETS_WEB_APP_URL || !env.SHEETS_SYNC_TOKEN)
        return json({ error: 'sheets_not_configured', message: 'Google Sheets sync is not configured on the Worker.' }, 503, cors);
      const r = await syncCommentsToSheets(env, env.MW_USER || '@user_3739418793');
      if (!r.ok) { const { ok, status, ...err } = r; return json(err, status, cors); }
      return json(r.data, 200, cors);
    }

    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);
    if (route !== '/likes' && route !== '/profile' && route !== '/models' && route !== '/comments') {
      // Non-API paths (the page itself, its assets) are served from static assets.
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return json({ error: 'not_found' }, 404, cors);
    }

    const user = env.MW_USER || '@user_3739418793';
    if (!authorized) return denied();   // reads need the token too: nothing is returned to anyone else
    if (!canUse(auth, ROUTE_PERM[route])) return json({ error: 'not_permitted', message: 'אין הרשאה לנתונים. נדרש אישור הרשאות.' }, 403, cors);
    const force = url.searchParams.get('refresh') === '1';
    // Refresh (force) is for the owner only, for every group (approved matrix: refresh admin only).
    if (force && auth.role !== 'owner') return json({ error: 'not_permitted', message: 'רענון נתונים זמין למנהל בלבד.' }, 403, cors);

    if (route === '/comments') {
      const r = await getComments(env, ctx, user, force);
      if (!r.ok) { const { ok, status, ...err } = r; return json(err, status, cors); }
      return json(r.data, 200, cors);
    }

    if (route === '/models') {
      const r = await getModels(env, ctx, user, force, authorized);
      if (!r.ok) {
        const { ok, status, ...err } = r;
        return json(err, status, cors);
      }
      return json({ ...r.data, cached: r.cached }, 200, cors);
    }

    const r = await getProfile(env, ctx, user, force, authorized);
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
