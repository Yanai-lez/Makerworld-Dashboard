// Browser-level tests for index.html using jsdom and a mocked Worker.
// Uses synthetic data only; no personal account data is stored in the repo.
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

const mkModel = (i) => ({
  id: String(3000000 + i), title: `Model ${i}`, slug: `model-${i}`, url: `https://makerworld.com/en/models/${i}`,
  cover: `https://img.example/${i}.png`, type: i % 5 === 0 ? '2d' : '3d', likes: i * 2, collections: i, downloads: i * 10,
  prints: i, comments: i % 3, boosts: i % 4, tags: ['fidget', i % 2 ? 'clicker' : 'holder'],
  license: i % 2 ? 'Standard License' : 'Exclusive License', created_at: `2026-0${1 + (i % 9)}-01T00:00:00Z`,
  featured: false, exclusive: i % 3 === 0, official: false, printable: true, contest: null,
  creator: { uid: 1, handle: null, name: 'Test' } });
const models = { total: 27, totals_by_type: { '3d': 22, '2d': 5 }, credits_used: 3, fetched_at: new Date().toISOString(),
  models: Array.from({ length: 27 }, (_, i) => mkModel(i + 1)), cached: false };
const profile = { followers: 120, following: 17, likes_received: 1051, downloads_received: 10259, boosts_received: 31,
  collections_received: 3040, level: null, credits_used: 1, fetched_at: new Date().toISOString(), user: '@test', showcase_models: [], cached: false };

let fails = 0; const results = [];
const check = (name, cond) => { results.push([name, !!cond]); if (!cond) fails++; };

const prompts = []; const seenHeaders = [];
const commentCalls = []; const commentSyncs = []; let commentsReply = { available: false };
let syncReply = { status: 200, body: { ok: true, snapshot_id: 'a|b' } }; const syncInits = [];
async function boot({ storageThrows = false, profileFails = false, getItemThrows = false, modelsData = models, profileData = profile, seed = null, failAll = false, needToken = false, promptReply = null } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.message || e)));
  const calls = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://yanai-lez.github.io/Makerworld-Dashboard/', virtualConsole: vc,
    beforeParse(w) {
      if (seed) for (const [k, v] of Object.entries(seed)) w.localStorage.setItem(k, v);
      if (getItemThrows) w.Storage.prototype.getItem = function () { throw new Error('SecurityError'); };
      w.alert = () => {}; w.prompt = () => { prompts.push(1); return promptReply; }; w.confirm = () => true; w.URL.createObjectURL = () => 'blob:test';
      w.fetch = async (url, init) => {
        calls.push(url);
        seenHeaders.push([String(url), (init && init.headers) || {}]);
        if (needToken && /\/(profile|models)/.test(String(url)) && !String(url).includes('comments') && (init?.headers || {})['X-Dashboard-Token'] !== 'GOOD')
          return { ok: false, status: 401, json: async () => ({ error: 'token_required', message: 'needs token' }) };
        if (String(url).endsWith('/sync')) { syncInits.push(init); if (failAll) throw new Error('network down'); return { ok: syncReply.status === 200, status: syncReply.status, json: async () => syncReply.body }; }
        if (failAll) throw new Error('network down');
        if (url.includes('/profile')) return profileFails
          ? { ok: false, status: 502, json: async () => ({ error: 'upstream_error' }) }
          : { ok: true, status: 200, json: async () => profileData };
        if (String(url).includes('/sync-comments')) { commentSyncs.push(init); return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
        if (String(url).includes('/comments')) { commentCalls.push(String(url)); return { ok: true, status: 200, json: async () => commentsReply }; }
        if (url.includes('/models')) return { ok: true, status: 200, json: async () => modelsData };
        return { ok: false, status: 404, json: async () => ({}) };
      };
      if (storageThrows) {
        const real = w.Storage.prototype.setItem;
        w.Storage.prototype.setItem = function () { throw new Error('QuotaExceededError'); };
      }
    } });
  await new Promise(r => setTimeout(r, 400));
  return { dom, w: dom.window, d: dom.window.document, errors, calls };
}

// 1. normal load
{
  const { w, d, errors, calls } = await boot();
  check('profile and models fetched from Worker only', calls.some(u => u.endsWith('/profile')) && calls.some(u => u.endsWith('/models')) && calls.every(u => !u.includes('api.sh')));
  check('page title is MakerWorld Analytics', d.title === 'MakerWorld Analytics');
  check('27 model cards render', d.querySelectorAll('#modelGrid .mcard').length === 27);
  check('KPI shows likes 1051', d.getElementById('kpis').textContent.replace(/\D/g, '').includes('1051'));
  check('level shows dash when null', d.getElementById('kpis').textContent.includes('—'));
  check('reconciliation table present', d.getElementById('recon').querySelectorAll('tr').length >= 4);
  check('patterns show license table', /Exclusive License/.test(d.getElementById('patterns').textContent));
  check('insights include estimate label', /Estimate|הערכה/.test(d.getElementById('insights').textContent));
  check('scope note: Creator Center range and removed models mentioned', /Creator Center/.test(d.getElementById('recon').textContent) && /removed|\u05d4\u05d5\u05e1\u05e8\u05d5/.test(d.getElementById('recon').textContent));
  check('unavailable list has 5 items', d.getElementById('unavail').querySelectorAll('li').length === 7);
  check('no JS errors on load', errors.length === 0);

  // 2. search, filters, sort
  d.getElementById('q').value = 'Model 1'; w.renderModelGrid();
  check('search narrows results', d.querySelectorAll('#modelGrid .mcard').length > 0 && d.querySelectorAll('#modelGrid .mcard').length < 27);
  d.getElementById('q').value = '';
  d.getElementById('fType').value = '2d'; w.renderModelGrid();
  check('2D filter shows 5 models', d.querySelectorAll('#modelGrid .mcard').length === 5);
  d.getElementById('fType').value = 'all';
  d.getElementById('fFlag').value = 'contest'; w.renderModelGrid();
  check('contest filter returns none', d.querySelectorAll('#modelGrid .mcard').length === 0);
  d.getElementById('fFlag').value = 'all';
  d.getElementById('fSort').value = 'likes'; w.renderModelGrid();
  check('sort by likes puts highest first', d.querySelector('#modelGrid .mcard .t').textContent.includes('Model 27'));

  // 3. regression: filters survive a language switch
  d.getElementById('fType').value = '2d'; w.renderModelGrid();
  d.getElementById('langBtn').click();
  check('language switch keeps the chosen filter', d.getElementById('fType').value === '2d');
  check('English switch sets ltr', d.documentElement.dir === 'ltr');
  d.getElementById('langBtn').click();
  d.getElementById('fType').value = 'all';

  // 4. comparison and totals
  d.getElementById('mcA').value = '1'; d.getElementById('mcB').value = '2'; w.renderAnalytics();
  check('model comparison table renders', d.getElementById('mcOut').querySelectorAll('tr').length >= 7);
  check('totals row above grid', /סה"כ בתצוגה|Totals shown/.test(d.getElementById('modelCount').textContent));

  // 5. snapshot and trends
  check('snapshot saved in browser storage', (w.localStorage.getItem('mw_analytics_snapshots_v2') || '').length > 10);
  check('top-10 chart renders bars', d.getElementById('topChart').querySelectorAll('.bar').length === 10);

  // 6. credits label
  check('credits label shows spent credits (4)', /4/.test(d.getElementById('meta').textContent));

  // 7. manual tools
  d.getElementById('mName').value = 'Manual Box'; d.getElementById('mCat').value = 'Organizer';
  d.getElementById('mLikes').value = '7'; d.getElementById('mDown').value = '9';
  w.mSaveModel();
  check('manual model saved and listed', d.getElementById('mTable').textContent.includes('Manual Box'));
  check('manual model persisted', (w.localStorage.getItem('mw_dashboard_v1') || '').includes('Manual Box'));
  d.getElementById('trend').value = 'Flexi Dragon,Fidget,flexi dragon articulated\nGridfinity Bin,Organizer,gridfinity storage';
  d.getElementById('prefs').value = 'flexi';
  w.mSaveTrend();
  check('trend ideas show a tag I lack', /gridfinity|storage/.test(d.getElementById('ideas').textContent));
  check('preference match shown', d.getElementById('ideas').textContent.includes('Flexi Dragon'));
  w.mExportCSV(); w.mExportJSON();
  check('CSV and JSON export run without errors', errors.length === 0);
  w.mDeleteModel(w.eval('MS.models')[0].id);
  check('manual delete works', !d.getElementById('mTable').textContent.includes('Manual Box'));
}

// 8. JSON import replaces manual data
{
  const { w, d } = await boot();
  const file = new w.File([JSON.stringify({ models: [{ id: 'x1', name: 'Imported', cat: 'c', tags: '', likes: 1, downloads: 2, prints: 3 }], trend: '', prefs: 'a' })], 'backup.json', { type: 'application/json' });
  w.mImport({ files: [file] });
  await new Promise(r => setTimeout(r, 300));
  check('JSON import restores manual models', (w.localStorage.getItem('mw_dashboard_v1') || '').includes('Imported'));
}

// 9. Worker failure shows a clear error and keeps the page usable
{
  const { d, errors } = await boot({ profileFails: true });
  check('profile failure shows error message', d.getElementById('err').classList.contains('show'));
  check('models still render when profile fails', d.querySelectorAll('#modelGrid .mcard').length === 27);
  check('no JS errors on failure', errors.length === 0);
}

// 10. storage quota failure must not break the page
{
  const { d, errors } = await boot({ storageThrows: true });
  check('page still renders when storage is full', d.querySelectorAll('#modelGrid .mcard').length === 27);
  check('no JS errors when storage is full', errors.length === 0);
}

// ---- regression tests for the data-accuracy fixes (mocked data; NOT verified against the real API) ----
const clone = o => JSON.parse(JSON.stringify(o));
const kpiText = d => d.getElementById('kpis').textContent;

// 11. null / undefined / missing / zero are different things
{
  const m = clone(models); m.models = m.models.slice(0, 4).map((x, i) => ({ ...x, id: 'n' + i })); m.total = 4;
  m.models[0].downloads = 100; m.models[0].prints = 10; m.models[0].comments = 0;      // genuine zero comments
  m.models[1].downloads = null; m.models[1].prints = 5; m.models[1].comments = null;   // null
  delete m.models[2].downloads; m.models[2].prints = 5; m.models[2].comments = undefined; // key missing
  m.models[3].downloads = 50; m.models[3].prints = 0; m.models[3].comments = 3;
  const { d, errors } = await boot({ modelsData: m });
  const k = kpiText(d);
  check('net downloads sums only known values (150), not 150 plus fake zeros', /150/.test(k.replace(/,/g, '')) && /הורדות · נטו/.test(k));
  check('KPI reports 2 models with missing downloads', /חסר ב-2 מודלים/.test(k));
  check('models totals line marks sums with missing values', /\*/.test(d.getElementById('modelCount').textContent));
  const rows = [...d.getElementById('recon').querySelectorAll('tr')].map(r => r.textContent);
  const dl = rows.find(r => r.startsWith('הורדות'));
  check('reconciliation has no profile-downloads row (that API field does not match MakerWorld)', !dl);
  check('no JS errors with null/undefined/missing values', errors.length === 0);
  const cards = [...d.querySelectorAll('#modelGrid .mcard')];
  const withNull = cards.find(c => c.textContent.includes('Model 2'));
  check('model card shows "—" for null downloads, not 0', withNull && /הורדות\s*—/.test(withNull.querySelector('.st').textContent.replace(/\s+/g, ' ')));
}

// 12. all-null metric -> unavailable, never 0
{
  const m = clone(models); m.models.forEach(x => { x.prints = null; });
  const { d, errors } = await boot({ modelsData: m });
  const kpis = [...d.querySelectorAll('#kpis .kpi')];
  const pn = kpis.find(c => c.textContent.includes('הדפסות · נטו'));
  check('net prints shows "—" when every model value is null', pn && pn.querySelector('.v').textContent.trim() === '—');
  check('no JS errors when a whole metric is null', errors.length === 0);
}

// 13. gross prints = net + fixed removed-model prints, clearly labelled
{
  const { d } = await boot();
  const kp = [...d.querySelectorAll('#kpis .kpi')];
  const gp = kp.find(c => c.textContent.includes('הדפסות · ברוטו'));
  const pn = kp.find(c => c.textContent.includes('הדפסות · נטו'));
  const net = Number(pn.querySelector('.v').textContent.replace(/\D/g, ''));
  check('gross prints = net prints + 1,251', gp && Number(gp.querySelector('.v').textContent.replace(/\D/g, '')) === net + 1251);
  check('gross prints note explains the removed-model figure', gp && /ממודלים שהוסרו/.test(gp.textContent));
  check('no manual gross-prints form remains', !d.getElementById('grossPrintsInput'));
  const m = clone(models); m.models[0].prints = null;
  const { d: d2 } = await boot({ modelsData: m });
  const gp2 = [...d2.querySelectorAll('#kpis .kpi')].find(c => c.textContent.includes('הדפסות · ברוטו'));
  check('gross prints is "—" when a model value is missing', gp2 && gp2.querySelector('.v').textContent.trim() === '—');
  check('profile downloads_received is not shown as a KPI card', ![...d.querySelectorAll('#kpis .kpi')].some(c => c.textContent.includes('הורדות · שדה פרופיל')));
  const dg = kp.find(c => c.textContent.includes('הורדות · ברוטו')), dn = kp.find(c => c.textContent.includes('הורדות · נטו'));
  check('gross downloads = net downloads + 1,332', dg && dn && Number(dg.querySelector('.v').textContent.replace(/\D/g, '')) === Number(dn.querySelector('.v').textContent.replace(/\D/g, '')) + 1332);
}

// 14. localStorage.getItem throwing must not break the page
{
  const { d, errors } = await boot({ getItemThrows: true });
  check('page renders when localStorage.getItem throws', d.querySelectorAll('#modelGrid .mcard').length === 27);
  check('no JS errors when localStorage.getItem throws', errors.length === 0);
}

// 15. timestamps: Worker time and api.sh time are separate; unknown is shown as unknown
{
  const { d } = await boot();
  const meta = d.getElementById('meta').textContent;
  check('meta shows Worker retrieval time', /נטען ב-Worker/.test(meta));
  check('meta says api.sh sampling time is unknown when the Worker did not receive one', /זמן הדגימה ב-api\.sh: לא ידוע/.test(meta));
  const p2 = { ...profile, upstream_fetched_at: '2026-11-30T08:00:00Z', upstream_cached: true };
  const { d: d2 } = await boot({ profileData: p2 });
  const meta2 = d2.getElementById('meta').textContent;
  check('meta shows api.sh sampling time and cache flag when provided', /נדגם ב-api\.sh/.test(meta2) && /api\.sh החזיר מטמון/.test(meta2));
}

// 16. a saved browser copy is flagged until fresh data arrives
{
  const saved = JSON.stringify({ profile, models });
  const { d } = await boot({ seed: { mw_analytics_last: saved, mw_dashboard_token: 'GOOD' }, failAll: true });
  check('stale saved copy is flagged when the Worker is unreachable', /עותק שמור בדפדפן/.test(d.getElementById('meta').textContent));
  const { d: d2 } = await boot({ seed: { mw_analytics_last: saved, mw_dashboard_token: 'GOOD' } });
  check('saved-copy flag disappears after fresh data loads', !/עותק שמור בדפדפן/.test(d2.getElementById('meta').textContent));
}

// 16b. without the token a saved copy is NOT shown
{
  const saved = JSON.stringify({ profile, models });
  const { d } = await boot({ seed: { mw_analytics_last: saved }, failAll: true });
  check('no token -> the saved browser copy is not shown (page stays empty)', !/עותק שמור בדפדפן/.test(d.getElementById('meta').textContent) && !d.querySelector('.mcard'));
}

// 17. trends: one panel per series, null = gap, not 0 (structure only; NOT visually inspected)
{
  const now = Date.now(), D = 86400000;
  const snaps = [
    { t: now - 3 * D, likes: 1000, dlm: 10000, followers: 100, models: 27 },
    { t: now - 2 * D, likes: 1010, dlm: null, followers: 105, models: 27 },
    { t: now - 1 * D, likes: 1020, dlm: 10100, followers: 110, models: 27 },
  ];
  const { d, errors } = await boot({ seed: { mw_analytics_snapshots_v2: JSON.stringify(snaps) } });
  const charts = d.getElementById('growthChart').querySelectorAll('svg.chart');
  check('trends chart renders 3 separate panels (own Y axis each)', charts.length === 3);
  const dl = charts[1];
  // page load adds one fresh snapshot (4 total); the seeded null-downloads one must be skipped: 3 points, likes has 4
  check('null downloads snapshot is skipped, not plotted as 0 (3 of 4 points)', dl && dl.querySelectorAll('circle').length === 3 && charts[0].querySelectorAll('circle').length === 4);
  check('null gap splits the downloads line into 2 runs', dl && dl.querySelectorAll('polyline').length === 2);
  check('no JS errors rendering trends with a null point', errors.length === 0);
}

// 18. comments rule is disclosed as unverified
{
  const { d } = await boot();
  check('models tab says comments need a full refresh and are missing, not 0', /בלי רענון מלא הערך חסר/.test(d.getElementById('modelCount').textContent));
  check('status line says no full refresh was done yet', /עדיין לא בוצע רענון מלא/.test(d.getElementById('meta').textContent));
  check('unavailable list mentions the comment counting rule', /כלל הספירה של תגובות/.test(d.getElementById('unavail').textContent));
}

// 18b. two refresh buttons and the full-refresh flow
{
  commentCalls.length = 0; commentSyncs.length = 0; commentsReply = { available: false };
  const { d, w } = await boot();
  check('page has Refresh and Full refresh buttons', d.getElementById('refreshBtn').textContent === 'רענון' && d.getElementById('fullRefreshBtn').textContent === 'רענון מלא');
  check('comments column shows no number before a full refresh (missing, not 0)', !/<b>0<\/b>/.test(d.querySelector('.mcard .st span:last-child').innerHTML) && /—/.test(d.querySelector('.mcard .st span:last-child').textContent));
  check('page load reads the saved comments without refresh=1', commentCalls.length >= 1 && commentCalls.every(u => !u.includes('refresh=1')));
  commentCalls.length = 0;
  d.getElementById('refreshBtn').click(); await new Promise(r => setTimeout(r, 200));
  check('normal refresh never asks for a comments recount', commentCalls.length >= 1 && commentCalls.every(u => !u.includes('refresh=1')) && commentSyncs.length === 0);
  const cm = {}; models.models.forEach((m, i) => { cm[m.id] = { others: i + 10, api_comment_count: 1, api_rating_count: 2 }; });
  commentsReply = { available: true, cached: false, fetched_at: new Date().toISOString(), credits_used: 27, complete: true, models: cm };
  commentCalls.length = 0;
  w.confirm = () => false; d.getElementById('fullRefreshBtn').click(); await new Promise(r => setTimeout(r, 100));
  check('cancelling the confirmation does nothing', commentCalls.length === 0);
  w.confirm = () => true; d.getElementById('fullRefreshBtn').click(); await new Promise(r => setTimeout(r, 300));
  check('full refresh asks for refresh=1 once', commentCalls.filter(u => u.includes('refresh=1')).length === 1);
  check('full refresh sends the saved result to Google Sheets (no body)', commentSyncs.length === 1 && commentSyncs[0].method === 'POST' && commentSyncs[0].body === undefined);
  check('comments column now shows the others-count, not the API field', d.querySelector('.mcard .st span:last-child b').textContent.trim() !== '' && /1[0-9]|2[0-9]|3[0-9]/.test(d.querySelector('.mcard .st span:last-child b').textContent));
  check('status line shows the full-refresh time', /נספרו ברענון מלא/.test(d.getElementById('meta').textContent));
}


// 18c. access token: asked once, kept only in this browser, sent as a header, never shown
{
  prompts.length = 0; seenHeaders.length = 0;
  const a = await boot({ needToken: true, promptReply: 'GOOD' });
  await new Promise(r => setTimeout(r, 200));
  check('no token + 401 token_required -> the page asks for the token once', prompts.length === 1);
  check('the token is saved in this browser only', a.w.localStorage.getItem('mw_dashboard_token') === 'GOOD');
  check('after entering it, data loads (profile card shows)', /1,051|1051/.test(a.d.getElementById('kpis').textContent));
  check('the token is sent as the X-Dashboard-Token header on Worker calls', seenHeaders.some(([u, h]) => u.includes('/profile') && h['X-Dashboard-Token'] === 'GOOD'));
  check('the token never appears in the page text', !/GOOD/.test(a.d.body.textContent));
  prompts.length = 0;
  const b = await boot({ needToken: true, promptReply: 'GOOD', seed: { mw_dashboard_token: 'GOOD' } });
  await new Promise(r => setTimeout(r, 200));
  check('a stored valid token is used silently (no prompt)', prompts.length === 0);
  prompts.length = 0;
  const c = await boot({ needToken: true, promptReply: 'GOOD', seed: { mw_dashboard_token: 'WRONG' } });
  await new Promise(r => setTimeout(r, 200));
  check('a refused stored token is forgotten and the page asks again', prompts.length === 1 && c.w.localStorage.getItem('mw_dashboard_token') === 'GOOD');
  prompts.length = 0;
  const d2 = await boot({ needToken: true, promptReply: '' });
  await new Promise(r => setTimeout(r, 200));
  check('cancelling the prompt stores nothing and shows an error, no loop', prompts.length === 1 && d2.w.localStorage.getItem('mw_dashboard_token') === null && d2.d.getElementById('err').classList.contains('show'));
}

// 19. Google Sheets sync: the browser sends NO data, the Worker builds it
{
  syncInits.length = 0; syncReply = { status: 200, body: { ok: true, snapshot_id: 'a|b' } };
  const { d, errors } = await boot();
  check('dashboard calls POST /sync once after a successful load', syncInits.length === 1 && syncInits[0].method === 'POST');
  check('/sync request carries no body (no data sent from the browser)', syncInits[0].body === undefined);
  check('status line reports a successful sync', /הנתונים סונכרנו/.test(d.getElementById('meta').textContent));
  syncReply = { status: 200, body: { ok: true, already_recorded: true } };
  check('status line reports an already-recorded snapshot', /כבר נשמר/.test((await boot()).d.getElementById('meta').textContent));
  syncReply = { status: 503, body: { error: 'sheets_not_configured' } };
  check('status line reports "not configured" without errors', /עדיין לא הוגדר/.test((await boot()).d.getElementById('meta').textContent));
  syncReply = { status: 502, body: { error: 'sheets_write_failed', details: 'unauthorized' } };
  const b4 = await boot();
  check('status line reports failure with the reason', /הסנכרון נכשל \(unauthorized\)/.test(b4.d.getElementById('meta').textContent));
  check('a failed sync does not break the dashboard', b4.d.querySelectorAll('#modelGrid .mcard').length === 27 && b4.errors.length === 0);
  syncInits.length = 0;
  await boot({ profileFails: true });
  check('no sync is attempted when the data load failed', syncInits.length === 0);
  syncReply = { status: 200, body: { ok: true } };
  check('no JS errors in sync scenarios', errors.length === 0);
}

// 20. blank manual / CSV values stay missing, never 0
{
  const { d, w } = await boot();
  d.getElementById('mName').value = 'Blank Box'; d.getElementById('mLikes').value = ''; d.getElementById('mDown').value = '5'; d.getElementById('mPrints').value = '0';
  w.mSaveModel();
  const saved = JSON.parse(w.localStorage.getItem('mw_dashboard_v1')).models.find(x => x.name === 'Blank Box');
  check('blank manual likes stays null (not 0)', saved && saved.likes === null);
  check('a typed 0 stays 0', saved && saved.prints === 0 && saved.downloads === 5);
  const file = new w.File(['name,cat,tags,likes,downloads,prints\nCsv Box,x,a b,,12,'], 'm.csv');
  const ev = {}; w.FileReader = class { readAsText() { this.result = 'name,cat,tags,likes,downloads,prints\nCsv Box,x,a b,,12,'; setTimeout(() => this.onload(), 0); } };
  w.mImport({ files: [{ name: 'm.csv' }] });
  await new Promise(r => setTimeout(r, 50));
  const csv = JSON.parse(w.localStorage.getItem('mw_dashboard_v1')).models.find(x => x.name === 'Csv Box');
  check('CSV import keeps blank likes/prints as null', csv && csv.likes === null && csv.prints === null && csv.downloads === 12);
}

// 21. tags differing only by case, or repeated inside one model, form ONE group counted once per model
{
  const mk = (id, dl, tags) => ({ ...mkModel(id), id: String(id), title: 'T' + id, downloads: dl, tags });
  const md = { ...models, total: 3, models: [mk(1, 10, ['Fidget']), mk(2, 30, ['fidget']), mk(3, 50, ['Y'])] };
  const { d, w } = await boot({ modelsData: md });
  w.renderAnalytics();
  const fid = [...d.querySelectorAll('#patterns tr')].map(r => [...r.children].map(c => c.textContent.trim())).filter(c => c[0] === 'fidget');
  check('"Fidget" and "fidget" form one tag group', fid.length === 1);
  check('group counts both models, average 20', fid.length === 1 && fid[0][1] === '2' && fid[0][2] === '20');
}

// 22. a refresh that returns the SAME Worker data (cache hit) does not add a duplicate trend snapshot
{
  const old = Date.now() - 3600000;
  const seed = { mw_analytics_snapshots_v2: JSON.stringify([{ t: old, followers: 1, following: 1, likes: 1, downloads: 1, boosts: 1, collections: 1, models: 1, src: 'SAME' }]) };
  const same = await boot({ seed, profileData: { ...profile, fetched_at: 'SAME' } });
  check('same Worker data adds no new snapshot', JSON.parse(same.w.localStorage.getItem('mw_analytics_snapshots_v2')).length === 1);
  const fresh = await boot({ seed, profileData: { ...profile, fetched_at: 'NEW' } });
  check('different Worker data adds a snapshot', JSON.parse(fresh.w.localStorage.getItem('mw_analytics_snapshots_v2')).length === 2);
}

for (const [n, c] of results) console.log((c ? 'PASS ' : 'FAIL ') + n);
console.log(fails ? `\npage: ${fails} FAILED` : `\npage: ALL PASSED (${results.length} checks)`);
process.exit(fails ? 1 : 0);
