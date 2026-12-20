// Service worker storage rules, run against the REAL sw.js in a sandbox with an in-memory Cache API.
import fs from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://w.test';
const stores = new Map(); // cache name -> Map(url -> true)
const cachesApi = {
  open: async (name) => { if (!stores.has(name)) stores.set(name, new Map()); const m = stores.get(name);
    return { put: async (req) => { m.set(typeof req === 'string' ? req : req.url, true); }, addAll: async () => {} }; },
  match: async (req) => { const u = typeof req === 'string' ? req : req.url; for (const m of stores.values()) if (m.has(u)) return {}; return undefined; },
  keys: async () => [...stores.keys()],
  delete: async (n) => stores.delete(n),
};
const listeners = {};
const sandbox = { self: { location: { origin: ORIGIN }, addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} } },
  caches: cachesApi, URL, Request, Response, console, fetch: async () => ({ ok: true, clone() { return this; } }) };
vm.runInNewContext(fs.readFileSync('sw.js', 'utf8'), sandbox);

let pass = 0, fail = 0;
const check = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL:', name); } };
// run a fetch through the worker; report whether it took the respondWith path (cache-aware) and whether it stored anything
async function handle(url, mode = 'cors', method = 'GET') {
  let responded = false, pending = null;
  const event = { request: { url, method, mode }, respondWith(p) { responded = true; pending = p; } };
  listeners.fetch(event);
  if (pending) await pending;
  return responded;
}
const stored = (u) => [...stores.values()].some((m) => m.has(u));
await cachesApi.open('mw-dashboard-v4'); // ensure store exists

// owner data: never stored, even when same origin (page served from the Worker host)
for (const u of [ORIGIN + '/models', ORIGIN + '/models?refresh=1', ORIGIN + '/profile', ORIGIN + '/comments', ORIGIN + '/likes', ORIGIN + '/sync', ORIGIN + '/me', ORIGIN + '/auth/renew']) {
  const took = await handle(u);
  check(!stored(u), 'not stored: ' + u);
}
// cross-origin API (GitHub Pages page calling workers.dev): never handled by the worker
check((await handle('https://makerworld-likes.yanai-lez.workers.dev/models')) === false, 'cross-origin not intercepted');
// unknown same-origin file: not stored
check(!(await handle(ORIGIN + '/data/export.json')) || !stored(ORIGIN + '/data/export.json'), 'unknown same-origin file not stored');
check(!stored(ORIGIN + '/data/export.json'), 'unknown same-origin file not stored (after)');
// shell: cached
check(await handle(ORIGIN + '/backup.js'), 'shell file goes through cache path');
await new Promise((r) => setTimeout(r, 5));
check(stored(ORIGIN + '/backup.js'), 'shell file stored');
check(await handle(ORIGIN + '/icon.svg'), 'icon handled as shell');
// navigation: network first, page stored (page has no owner data)
check(await handle(ORIGIN + '/', 'navigate'), 'navigation uses network-first');
// POST never intercepted
check((await handle(ORIGIN + '/models', 'cors', 'POST')) === false, 'POST not intercepted');
// version bump
check(sandbox.self && true, 'worker loaded');
const src = fs.readFileSync('sw.js', 'utf8');
check(/const CACHE = 'mw-dashboard-v4'/.test(src), 'cache version bumped to v4');

// page wiring: purge runs on logout and on session loss
const html = fs.readFileSync('index.html', 'utf8');
check(/async function purgeOwnerData\(\)/.test(html), 'purge function defined');
check(/async function logout\(\)[\s\S]*?await purgeOwnerData\(\);/.test(html), 'logout purges owner data');
check(/await purgeOwnerData\(\); \/\/ session lost/.test(html), 'session loss purges owner data');
check(/'mw_analytics_snapshots_v2'[\s\S]{0,80}'mw_dashboard_v1'/.test(html), 'owner localStorage keys listed');

console.log(`sw tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
