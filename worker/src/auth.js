// Browser session for the dashboard, issued after a Handoff from the Admin Center.
//
// Cookie: mw_dash = fam.iat.abs.exp.sig
//   fam : Admin session family id (no dots)
//   iat : time the session was issued (ms)
//   abs : absolute limit = iat + 12 h. Copied unchanged on every renewal, so it can never be extended.
//   exp : sliding expiry = now + 15 min, capped at abs. Enforced by this Worker on every request.
//   sig : HMAC-SHA256 with SESSION_SECRET over "mw-dash:" + fam.iat.abs.exp
// The browser never receives the Admin bearer token. The Worker keeps no session table.
//
// Cookie Max-Age is set to the time left until abs, so the browser keeps the cookie and the page
// renews it (15-minute sliding window) without asking the owner again.
//
// Revocation: the Worker asks the Admin whether the family is still live, at most every 5 minutes per isolate,
// and immediately after its own logout. Worst-case window for a revocation caused elsewhere: 5 minutes.

export const SLIDING_MS = 15 * 60 * 1000;
export const ABSOLUTE_MS = 12 * 60 * 60 * 1000;
export const LIVENESS_MS = 5 * 60 * 1000;
// Regular users: 30 s, so maintenance/emergency and revocation take effect quickly. One Admin call per user per 30 s per isolate.
export const USER_LIVENESS_MS = 30 * 1000;
const NAME = 'mw_dash';

const b64u = buf => {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function sign(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}

function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const hasSessionSecret = env => typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length >= 32;
export const hasServiceToken = env => typeof env.SERVICE_TOKEN === 'string' && env.SERVICE_TOKEN.length >= 32;

// Builds the cookie value for a family. exp is min(now + 15 min, abs).
export async function makeCookieValue(env, fam, iat, abs, now = Date.now()) {
  const exp = Math.min(now + SLIDING_MS, abs);
  const payload = [fam, iat, abs, exp].join('.');
  return payload + '.' + await sign(env.SESSION_SECRET, 'mw-dash:' + payload);
}

// Set-Cookie header. maxAgeSeconds = time left until abs (so the browser keeps it across 15-minute windows).
export function setCookieHeader(value, maxAgeSeconds) {
  return `${NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}
export const clearCookieHeader = () => setCookieHeader('', 0);

// Parses and verifies the signature. Does not check expiry: callers decide (renewal may use an expired exp).
export async function readSession(request, env) {
  if (!hasSessionSecret(env)) return null;
  const m = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)mw_dash=([^;]+)/);
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 5) return null;
  const [fam, iat, abs, exp, sig] = parts;
  const payload = [fam, iat, abs, exp].join('.');
  if (!safeEq(sig, await sign(env.SESSION_SECRET, 'mw-dash:' + payload))) return null;
  const s = { fam, iat: Number(iat), abs: Number(abs), exp: Number(exp) };
  if (!fam || ![s.iat, s.abs, s.exp].every(Number.isFinite)) return null;
  return s;
}

// Liveness cache, per isolate: family -> { live, at }.
const liveCache = new Map();
export const forgetLiveness = fam => liveCache.delete(fam);

// Status per family from the Admin: live, role (owner | user), app mode and the group permissions. Fail closed.
export async function familyStatus(env, fam, now = Date.now()) {
  const c = liveCache.get(fam);
  if (c && now - c.at < (c.st.role === 'user' ? USER_LIVENESS_MS : LIVENESS_MS)) return c.st;
  const closed = { live: false, role: null, mode: 'normal', mode_message: null, permissions: [] };
  let st = closed;
  try {
    const r = await adminCall(env, '/api/service/family-status', { family_id: fam });
    if (!r.ok) return closed; // fail closed; not cached
    const d = await r.json();
    st = { live: d.live === true, role: d.role || null, mode: d.mode || 'normal', mode_message: d.mode_message || null,
      permissions: Array.isArray(d.permissions) ? d.permissions.filter((p) => typeof p === 'string') : [] };
  } catch {
    return closed;
  }
  if (liveCache.size > 500) liveCache.clear();
  liveCache.set(fam, { st, at: now });
  return st;
}

export async function familyLive(env, fam, now = Date.now()) {
  return (await familyStatus(env, fam, now)).live;
}

// Full check used for every API request.
export async function authorizeRequest(request, env, now = Date.now()) {
  const s = await readSession(request, env);
  if (!s) return { ok: false, reason: 'no_session' };
  if (now >= s.abs) return { ok: false, reason: 'absolute_expired', session: s };
  if (now >= s.exp) return { ok: false, reason: 'sliding_expired', session: s };
  const st = await familyStatus(env, s.fam, now);
  if (!st.live) return { ok: false, reason: 'revoked', session: s };
  // Regular users are stopped by maintenance / emergency mode (enforced here, not in the page).
  if (st.role === 'user' && st.mode !== 'normal') return { ok: false, reason: 'app_mode', mode: st.mode, mode_message: st.mode_message, session: s };
  return { ok: true, session: s, role: st.role, permissions: st.permissions || [] };
}

// Calls the Admin Center over the Service Binding. Never called from the browser.
export async function adminCall(env, path, body) {
  return env.SVC_ADMIN.fetch('https://admin.internal' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-service-token': env.SERVICE_TOKEN || '' },
    body: JSON.stringify(body),
  });
}

// Handoff: the browser sends the one-time code and its signature. The Worker exchanges them with the Admin.
// The Admin bearer token is discarded here and never sent to the browser.
export async function exchangeHandoff(env, body, now = Date.now()) {
  if (!body || typeof body.code !== 'string' || typeof body.signature !== 'string' || !body.public_key) return null;
  const r = await adminCall(env, '/api/handoff/token', { code: body.code, signature: body.signature, public_key: body.public_key });
  if (!r.ok) return null;
  const d = await r.json();
  // Only a dashboard family may open the dashboard. Device families (regular users, pending permission enforcement) are refused.
  if (typeof d?.family_id !== 'string' || d.kind !== 'dashboard') return null;
  return { fam: d.family_id, iat: now, abs: now + ABSOLUTE_MS };
}

// Renewal step 1: ask the Admin for a single-use nonce for this family.
export async function renewNonce(env, fam) {
  const r = await adminCall(env, '/api/handoff/renew', { family_id: fam });
  if (!r.ok) return null;
  const d = await r.json();
  return typeof d?.nonce === 'string' ? d.nonce : null;
}

// Renewal step 2: the browser proves the key with a signature over the nonce. The Admin's token is discarded.
export async function renewFinish(env, fam, nonce, signature) {
  const r = await adminCall(env, '/api/handoff/renew', { family_id: fam, nonce, signature });
  return r.ok;
}

// Logout on the server: revoke the family at the Admin (immediate there).
export async function revokeFamily(env, fam) {
  try {
    const r = await adminCall(env, '/api/service/family-revoke', { family_id: fam });
    forgetLiveness(fam);
    return r.ok;
  } catch {
    forgetLiveness(fam);
    return false;
  }
}
