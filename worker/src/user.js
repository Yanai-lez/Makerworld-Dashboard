// Regular user area (Test). The Worker only relays to the Admin, which checks the user's dashboard session again.
// Owner sessions get 403 here. Regular users never reach the owner's data (MakerWorld account) in this file.
import { adminCall, clearCookieHeader, forgetLiveness } from './auth.js';

const PATHS = { 'GET /me': '/api/service/me', 'POST /me/rename': '/api/service/me/rename', 'POST /me/disconnect': '/api/service/me/disconnect', 'POST /me/ack': '/api/service/me/ack' };

export async function userRoute(env, request, route, auth, cors) {
  const key = request.method + ' ' + route;
  const path = PATHS[key];
  if (!path) return null;
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  const r = await adminCall(env, path, { ...body, family_id: auth.session.fam });
  const text = await r.text();
  const headers = { ...cors, 'content-type': 'application/json' };
  // A self-disconnect ends this browser's session too.
  if (route === '/me/disconnect' && r.ok) {
    forgetLiveness(auth.session.fam); // no stale 'live' answer from the cache in this isolate
    headers['Set-Cookie'] = clearCookieHeader();
  }
  return new Response(text, { status: r.status, headers });
}
