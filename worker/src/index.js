// Cloudflare Worker: proxy between the GitHub Pages site and api.sh.
// The API key lives in a Worker secret (API_KEY), never in the frontend.

const UPSTREAM = 'https://api.api.sh/makerworld/v1/user';
const CACHE_SECONDS = 600; // each upstream call costs 1 credit, so cache results

function corsHeaders(origin, allowed) {
  const allow = allowed.split(',').map(s => s.trim()).includes(origin) ? origin : allowed.split(',')[0].trim();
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

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGINS || 'https://yanai-lez.github.io');

    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);

    const url = new URL(request.url);
    if (url.pathname !== '/likes') return json({ error: 'not_found' }, 404, cors);

    const user = env.MW_USER || '@user_3739418793';
    const cacheKey = new Request(`https://cache.local/likes/${encodeURIComponent(user)}`);
    const cache = caches.default;

    const force = url.searchParams.get('refresh') === '1';
    if (!force) {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.json();
        return json({ ...body, cached: true }, 200, cors);
      }
    }

    if (!env.API_KEY) return json({ error: 'config', message: 'API_KEY secret is missing' }, 500, cors);

    let upstream;
    try {
      upstream = await fetch(`${UPSTREAM}?user=${encodeURIComponent(user)}`, {
        headers: { 'x-api-key': env.API_KEY, 'Accept': 'application/json' },
      });
    } catch (err) {
      return json({ error: 'upstream_unreachable', message: String(err) }, 502, cors);
    }

    if (upstream.status === 401 || upstream.status === 403)
      return json({ error: 'auth', message: 'api.sh rejected the API key', status: upstream.status }, 502, cors);
    if (upstream.status === 429)
      return json({ error: 'rate_limited', message: 'api.sh rate limit reached, try later' }, 429, cors);
    if (!upstream.ok)
      return json({ error: 'upstream_error', status: upstream.status }, 502, cors);

    let data;
    try {
      data = await upstream.json();
    } catch {
      return json({ error: 'bad_json', message: 'api.sh returned non-JSON' }, 502, cors);
    }

    // Docs say likes_received is top-level; fall back to data.likes_received just in case.
    const raw = data?.likes_received ?? data?.data?.likes_received;
    const likes = typeof raw === 'number' ? raw : Number(raw);
    if (raw === undefined || raw === null || !Number.isFinite(likes)) {
      return json({
        error: 'field_missing',
        message: 'likes_received was not found in the response',
        top_level_keys: Object.keys(data || {}),
      }, 502, cors);
    }

    const result = {
      user,
      likes_received: likes,
      fetched_at: new Date().toISOString(),
      source: 'api.sh /makerworld/v1/user',
    };

    const toCache = new Response(JSON.stringify(result), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${CACHE_SECONDS}` },
    });
    ctx.waitUntil(cache.put(cacheKey, toCache));

    return json({ ...result, cached: false }, 200, cors);
  },
};
