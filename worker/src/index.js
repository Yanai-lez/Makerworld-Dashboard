// Cloudflare Worker: secure proxy between the GitHub Pages site and api.sh.
// The API key lives in a Worker secret (API_KEY), never in the frontend.
// Only fields documented on https://api.sh/docs/makerworld-user are returned.
// No scheduled/daily calls: every upstream call happens on a user request and is cached.

const UPSTREAM = 'https://api.api.sh/makerworld/v1/user';
const CACHE_SECONDS = 600; // each upstream call costs 1 credit

// Verified response fields (from the api.sh docs). Anything else is dropped.
const NUMERIC = ['followers', 'following', 'likes_received', 'collections_received',
  'downloads_received', 'boosts_received', 'level'];
const TEXT = ['uid', 'handle', 'name', 'url', 'avatar', 'banner', 'bio', 'created_at'];

function corsHeaders(origin, allowed) {
  const list = allowed.split(',').map(s => s.trim());
  const allow = list.includes(origin) ? origin : list[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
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

function pick(data) {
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

async function getProfile(env, ctx, user, force) {
  const cache = caches.default;
  const cacheKey = new Request(`https://cache.local/profile/${encodeURIComponent(user)}`);

  if (!force) {
    const hit = await cache.match(cacheKey);
    if (hit) return { ok: true, cached: true, data: await hit.json() };
  }

  if (!env.API_KEY) return { ok: false, status: 500, error: 'config', message: 'API_KEY secret is missing' };

  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM}?user=${encodeURIComponent(user)}`, {
      headers: { 'x-api-key': env.API_KEY, 'Accept': 'application/json' },
    });
  } catch (err) {
    return { ok: false, status: 502, error: 'upstream_unreachable', message: String(err) };
  }

  if (upstream.status === 401 || upstream.status === 403)
    return { ok: false, status: 502, error: 'auth', message: 'api.sh rejected the API key', upstream_status: upstream.status };
  if (upstream.status === 429)
    return { ok: false, status: 429, error: 'rate_limited', message: 'api.sh rate limit reached, try later' };
  if (!upstream.ok)
    return { ok: false, status: 502, error: 'upstream_error', upstream_status: upstream.status };

  let raw;
  try {
    raw = await upstream.json();
  } catch {
    return { ok: false, status: 502, error: 'bad_json', message: 'api.sh returned non-JSON' };
  }

  if (raw?.likes_received === undefined || raw?.likes_received === null) {
    return {
      ok: false, status: 502, error: 'field_missing',
      message: 'likes_received was not found in the response',
      top_level_keys: Object.keys(raw || {}),
    };
  }

  const data = { ...pick(raw), user, fetched_at: new Date().toISOString(), source: 'api.sh /makerworld/v1/user' };

  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${CACHE_SECONDS}` },
  })));

  return { ok: true, cached: false, data };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGINS || 'https://yanai-lez.github.io');

    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);

    const url = new URL(request.url);
    if (url.pathname !== '/likes' && url.pathname !== '/profile')
      return json({ error: 'not_found' }, 404, cors);

    const user = env.MW_USER || '@user_3739418793';
    const force = url.searchParams.get('refresh') === '1';
    const r = await getProfile(env, ctx, user, force);

    if (!r.ok) {
      const { ok, status, ...err } = r;
      return json(err, status, cors);
    }

    const d = r.data;
    const body = url.pathname === '/likes'
      ? { user: d.user, likes_received: d.likes_received, fetched_at: d.fetched_at, source: d.source }
      : d;

    return json({ ...body, cached: r.cached }, 200, cors);
  },
};
