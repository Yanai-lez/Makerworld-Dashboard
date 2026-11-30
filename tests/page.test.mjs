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

async function boot({ storageThrows = false, profileFails = false } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.message || e)));
  const calls = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://yanai-lez.github.io/Makerworld-Dashboard/', virtualConsole: vc,
    beforeParse(w) {
      w.alert = () => {}; w.confirm = () => true; w.URL.createObjectURL = () => 'blob:test';
      w.fetch = async (url) => {
        calls.push(url);
        if (url.includes('/profile')) return profileFails
          ? { ok: false, status: 502, json: async () => ({ error: 'upstream_error' }) }
          : { ok: true, status: 200, json: async () => profile };
        if (url.includes('/models')) return { ok: true, status: 200, json: async () => models };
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
  check('reconciliation table present', d.getElementById('recon').querySelectorAll('tr').length >= 5);
  check('patterns show license table', /Exclusive License/.test(d.getElementById('patterns').textContent));
  check('insights include estimate label', /Estimate|הערכה/.test(d.getElementById('insights').textContent));
  check('scope note: Creator Center range and removed models mentioned', /Creator Center/.test(d.getElementById('recon').textContent) && /removed|\u05d4\u05d5\u05e1\u05e8\u05d5/.test(d.getElementById('recon').textContent));
  check('unavailable list has 5 items', d.getElementById('unavail').querySelectorAll('li').length === 5);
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

for (const [n, c] of results) console.log((c ? 'PASS ' : 'FAIL ') + n);
console.log(fails ? `\npage: ${fails} FAILED` : `\npage: ALL PASSED (${results.length} checks)`);
process.exit(fails ? 1 : 0);
