// Tests google-sheets/Code.gs against an in-memory fake of the Apps Script spreadsheet API.
// This proves the receiver's LOGIC only. It is NOT a test against a real Google account or sheet.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const lockLog = []; const logLines = [];
import crypto from 'node:crypto';
const code = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'google-sheets', 'Code.gs'), 'utf8');

function makeEnv({ preset = {} } = {}) {
  const sheets = new Map(); const touched = new Set(); const props = {};
  const mk = (name, rows = []) => {
    const rowsArr = rows.map(r => [...r]);
    const sh = {
      name, rows: rowsArr, frozen: 0, clears: 0, formats: [],
      getLastRow: () => rowsArr.length,
      setFrozenRows: n => { sh.frozen = n; },
      getRange(r, c, nr = 1, nc = 1) {
        return {
          getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (rowsArr[r - 1 + i] || [])[c - 1 + j] ?? '')),
          getDisplayValues() { return this.getValues().map(row => row.map(v => String(v ?? ''))); },
          setValues: vals => vals.forEach((row, i) => { rowsArr[r - 1 + i] = rowsArr[r - 1 + i] || []; row.forEach((v, j) => { rowsArr[r - 1 + i][c - 1 + j] = v; }); }),
          setNumberFormat: f => { sh.formats.push([r, c, nr, nc, f]); },
          clearContent: () => { sh.clears++; for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (rowsArr[r - 1 + i]) rowsArr[r - 1 + i][c - 1 + j] = ''; },
        };
      },
      appendRow: row => { rowsArr.push([...row]); },
    };
    return sh;
  };
  for (const [n, rows] of Object.entries(preset)) sheets.set(n, mk(n, rows));
  const sandbox = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ({
      getSheetByName: n => { touched.add(n); return sheets.get(n) || null; },
      insertSheet: n => { touched.add(n); const s = mk(n); sheets.set(n, s); return s; } }) },
    Utilities: { getUuid: () => crypto.randomUUID() },
    Logger: { log: m => { logLines.push(String(m)); } },
    LockService: { getScriptLock: () => ({ waitLock() { lockLog.push('wait'); }, releaseLock() { lockLog.push('release'); } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    console,
  };
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  return { sandbox, sheets, touched, props,
    post: body => JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(body) } }).text) };
}

let fails = 0;
const check = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) fails++; };
const TOKEN = 'x'.repeat(30);
const model = (i, over = {}) => ({ id: String(i), title: 'M' + i, url: 'https://x', type: '3d', license: 'L', created_at: '2026-01-01',
  likes: i, downloads: i * 10, prints: i, boosts: 1, collections: 2, comments: 0, exclusive: false, featured: false, official: false, printable: true, contest: null, tags: ['a', 'b'], ...over });
const payload = (over = {}, models = [model(1), model(2), model(3)], extra = {}) => ({
  token: TOKEN, snapshot_id: 'P1|M1', fetched_at: '2026-11-30T10:00:00Z',
  profile: { followers: 5, following: 1, likes_received: 100, downloads_received: 999, boosts_received: 3, collections_received: 40, level: null, fetched_at: '2026-11-30T10:00:00Z' },
  models: { total: models.length, models, source: 'api.sh /x', creator_level: null, fetched_at: '2026-11-30T10:00:00Z' }, ...extra, ...over });
const hist = e => e.sheets.get('API_History').rows;
const col = (e, name) => hist(e)[0].indexOf(name);

// auth + validation
{ const e = makeEnv(); const r = e.post(payload());
  check('no token configured -> sync_token_not_configured', r.error === 'sync_token_not_configured' && e.touched.size === 0); }
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); const r = e.post(payload({ token: 'wrong' }));
  check('wrong token -> unauthorized, no sheet touched', r.error === 'unauthorized' && e.touched.size === 0); }
{ const e = makeEnv(); let threw = false; try { e.sandbox.setSyncToken('short'); } catch { threw = true; }
  check('short token rejected by setSyncToken', threw); }
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN);
  const bad = payload(); bad.models.total = 99;
  check('total != models.length -> invalid_or_incomplete_payload, nothing written', e.post(bad).error === 'invalid_or_incomplete_payload' && e.touched.size === 0); }
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN);
  check('missing snapshot_id rejected', e.post(payload({ snapshot_id: '' })).error === 'missing_snapshot_id');
  check('bad fetched_at rejected', e.post(payload({ fetched_at: 'nope', models: { ...payload().models, fetched_at: undefined }, profile: { ...payload().profile, fetched_at: undefined } })).error === 'missing_or_bad_fetched_at'); }

// first sync
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); const r = e.post(payload());
  check('first sync ok', r.ok === true && r.models_table_updated === true);
  check('only the four API_* tabs were touched', [...e.touched].sort().join() === 'API_History,API_Model_History,API_Models,API_Raw');
  check('model rows written (3)', e.sheets.get('API_Models').rows.length === 4);
  check('history row written', hist(e).length === 2);
  check('profile downloads is the profile value (999), not a model sum', hist(e)[1][col(e, 'profile_downloads')] === 999);
  check('model downloads sum = 60 (10+20+30)', hist(e)[1][col(e, 'models_downloads_sum')] === 60);
  check('level null stays blank, not 0', hist(e)[1][col(e, 'profile_level')] === '');
  check('fetched_at stored as a real Date', Object.prototype.toString.call(hist(e)[1][col(e, 'fetched_at')]) === '[object Date]');
  const raw = e.sheets.get('API_Raw').rows.slice(1).map(r => r[3]).join('');
  check('sync token is NOT stored in API_Raw', !raw.includes(TOKEN) && !raw.includes('"token"'));
  check('API_Raw chunks re-join to valid JSON', JSON.parse(raw).snapshot_id === 'P1|M1'); }

// duplicates
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); e.post(payload());
  const clears = e.sheets.get('API_Models').clears, modelsBefore = JSON.stringify(e.sheets.get('API_Models').rows), histBefore = hist(e).length, rawBefore = e.sheets.get('API_Raw').rows.length;
  const r = e.post(payload({}, [model(9)]));
  check('duplicate snapshot -> already_recorded', r.already_recorded === true);
  check('duplicate changes nothing (models, history, raw)', e.sheets.get('API_Models').clears === clears && JSON.stringify(e.sheets.get('API_Models').rows) === modelsBefore && hist(e).length === histBefore && e.sheets.get('API_Raw').rows.length === rawBefore); }

// out-of-order
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); e.post(payload({ snapshot_id: 'NEW', fetched_at: '2026-11-30T12:00:00Z' }));
  const r = e.post(payload({ snapshot_id: 'OLD', fetched_at: '2026-11-30T09:00:00Z' }, [model(7)]));
  check('older snapshot does NOT overwrite API_Models', r.ok && r.models_table_updated === false && e.sheets.get('API_Models').rows.length === 4);
  check('older snapshot is still logged in history', hist(e).length === 3);
  const r2 = e.post(payload({ snapshot_id: 'NEWER', fetched_at: '2026-11-30T13:00:00Z' }, [model(1), model(2)]));
  check('newer snapshot replaces API_Models', r2.models_table_updated === true && e.sheets.get('API_Models').rows.slice(1).filter(r => r[0] !== '').length === 2); }

// missing values never become 0
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN);
  const ms = [model(1, { downloads: null }), model(2, { downloads: undefined, prints: 0 }), model(3, { downloads: 30 })];
  const r = e.post(payload({}, ms));
  check('sum counts only known values (30)', hist(e)[1][col(e, 'models_downloads_sum')] === 30);
  check('missing count reported (2)', hist(e)[1][col(e, 'models_downloads_missing')] === 2);
  check('genuine zero prints counted as known (1+0+3=4, missing 0)', hist(e)[1][col(e, 'models_prints_sum')] === 4 && hist(e)[1][col(e, 'models_prints_missing')] === 0);
  check('null model cell stays blank in API_Models', e.sheets.get('API_Models').rows[1][9] === '' && e.sheets.get('API_Models').rows[2][9] === '');
  const e2 = makeEnv(); e2.sandbox.setSyncToken(TOKEN);
  e2.post(payload({}, [model(1, { comments: null }), model(2, { comments: null })]));
  check('all-unknown metric -> blank sum (not 0) and missing = 2', hist(e2)[1][col(e2, 'models_comments_sum')] === '' && hist(e2)[1][col(e2, 'models_comments_missing')] === 2); }

// pre-existing tabs and headers
{ const e = makeEnv({ preset: { Dashboard: [['Total models'], [27]], Models_Data: [['x'], [1]], History_Log: [['d'], ['v']], Raw_Backup: [['r']] } });
  e.sandbox.setSyncToken(TOKEN); e.post(payload());
  check('existing user tabs are never read or written', !['Dashboard', 'Models_Data', 'History_Log', 'Raw_Backup'].some(n => e.touched.has(n)));
  check('existing user tab contents unchanged', JSON.stringify(e.sheets.get('Dashboard').rows) === JSON.stringify([['Total models'], [27]])); }
{ const e = makeEnv({ preset: { API_History: [['old', 'layout']], API_Models: [['a']] } }); e.sandbox.setSyncToken(TOKEN);
  const r = e.post(payload());
  check('API_* tab with different headers -> header_mismatch, nothing overwritten', r.error === 'header_mismatch' && JSON.stringify(e.sheets.get('API_History').rows) === JSON.stringify([['old', 'layout']])); }


// per-model change-only history
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN);
  const mh = () => e.sheets.get('API_Model_History').rows;
  const r1 = e.post(payload({ snapshot_id: 'S1', fetched_at: '2026-11-30T10:00:00Z' }));
  check('first sync logs every model as first_seen (3)', r1.model_history_rows === 3 && mh().length === 4 && mh().slice(1).every(r => r[10] === 'first_seen'));
  const r2 = e.post(payload({ snapshot_id: 'S2', fetched_at: '2026-11-30T11:00:00Z' }));
  check('new snapshot with identical numbers logs nothing', r2.model_history_rows === 0 && mh().length === 4);
  const changed = [model(1), model(2, { downloads: 25 }), model(3)];
  const r3 = e.post(payload({ snapshot_id: 'S3', fetched_at: '2026-11-30T12:00:00Z' }, changed));
  check('only the changed model is logged', r3.model_history_rows === 1 && mh().length === 5 && mh()[4][2] === '2' && mh()[4][5] === 25 && mh()[4][10] === 'changed');
  const r4 = e.post(payload({ snapshot_id: 'S4', fetched_at: '2026-11-30T13:00:00Z' }, [model(1, { comments: 3 }), model(2, { downloads: 25 }), model(3)]));
  check('null -> number (comments) counts as a change', r4.model_history_rows === 1 && mh()[5][9] === 3);
  const r5 = e.post(payload({ snapshot_id: 'S5', fetched_at: '2026-11-30T14:00:00Z' }, [model(1, { comments: 3 }), model(2, { downloads: 25 }), model(3), model(4)]));
  check('a newly appearing model is logged as first_seen', r5.model_history_rows === 1 && mh()[6][2] === '4' && mh()[6][10] === 'first_seen');
  const r6 = e.post(payload({ snapshot_id: 'OLD', fetched_at: '2026-11-30T08:00:00Z' }, [model(1, { likes: 999 })]));
  check('stale snapshot adds no per-model history rows', r6.model_history_rows === 0 && mh().length === 7);
  const r7 = e.post(payload({ snapshot_id: 'S5', fetched_at: '2026-11-30T14:00:00Z' }));
  check('duplicate snapshot adds no per-model history rows', r7.already_recorded === true && mh().length === 7);
  check('genuine zero comments is stored as 0 (not blank)', mh()[4][9] === 0 && mh()[1][9] === 0); }
{ const e = makeEnv({ preset: { API_Model_History: [['not', 'the', 'right', 'headers']] } }); e.sandbox.setSyncToken(TOKEN);
  const r = e.post(payload());
  check('API_Model_History with different headers -> header_mismatch, nothing written', r.error === 'header_mismatch' && JSON.stringify(e.sheets.get('API_Model_History').rows) === JSON.stringify([['not', 'the', 'right', 'headers']])); }


// date-time display format is set explicitly (simulated; real Sheets display is NOT verified)
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); e.post(payload());
  const fmts = n => e.sheets.get(n).formats;
  check('API_History fetched_at + upstream columns get an explicit date-time format', fmts('API_History').some(f => f[1] === 2 && f[3] === 2 && f[4] === 'yyyy-mm-dd hh:mm:ss'));
  check('API_Models fetched_at column formatted', fmts('API_Models').some(f => f[1] === 2 && f[4] === 'yyyy-mm-dd hh:mm:ss'));
  check('API_Raw fetched_at column formatted', fmts('API_Raw').some(f => f[1] === 2 && f[4] === 'yyyy-mm-dd hh:mm:ss'));
  check('API_Model_History fetched_at column formatted', fmts('API_Model_History').some(f => f[1] === 2 && f[4] === 'yyyy-mm-dd hh:mm:ss')); }

// every sync takes the script lock and always releases it
{ lockLog.length = 0; const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); e.post(payload());
  check('doPost waits for the script lock and releases it', lockLog.join() === 'wait,release');
  lockLog.length = 0; e.post(payload({ token: 'wrong-token-wrong-token-xx' }));
  check('lock is released even on an unauthorized request', lockLog.join() === 'wait,release'); }

// createSyncToken: random, long, stored, never written to a sheet
{ const e = makeEnv(); logLines.length = 0; e.sandbox.createSyncToken();
  const tok = (logLines[0] || '').split(': ')[1] || '';
  check('createSyncToken makes a 64-char token and logs it once', /^[0-9a-f]{64}$/.test(tok) && logLines.length === 1);
  check('the generated token authorizes a sync', e.post(payload({ token: tok })).ok === true);
  check('the generated token is not written to any sheet', ![...e.sheets.values()].some(sh => JSON.stringify(sh.rows).includes(tok))); }


// comments tab (full refresh)
const cpayload = (over = {}) => ({ action: 'comments', token: TOKEN, snapshot_id: 'C|1', fetched_at: '2026-12-09T10:00:00Z', complete: true, rule: 'r',
  rows: [{ model_id: '1', title: 'M1', comments_others: 3, api_comment_count: 2, api_rating_count: 4 }, { model_id: '2', title: 'M2', comments_others: null, api_comment_count: null, api_rating_count: null }], ...over });
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN);
  check('comments: wrong token -> unauthorized, nothing touched', e.post(cpayload({ token: 'x' })).error === 'unauthorized' && e.touched.size === 0);
  const r = e.post(cpayload());
  check('comments: written to API_Comments only', r.ok === true && [...e.touched].join() === 'API_Comments');
  const rows = e.sheets.get('API_Comments').rows;
  check('comments: header + 2 rows, count 3 kept', rows.length === 3 && rows[1][4] === 3);
  check('comments: unknown count stays blank, not 0', rows[2][4] === '' && rows[2][5] === '');
  check('comments: same snapshot again changes nothing', e.post(cpayload()).already_recorded === true && e.sheets.get('API_Comments').rows.length === 3);
  check('comments: an older result never overwrites a newer one', e.post(cpayload({ snapshot_id: 'C|0', fetched_at: '2026-12-01T10:00:00Z' })).ignored_older === true && e.sheets.get('API_Comments').rows[1][0] === 'C|1');
  const r2 = e.post(cpayload({ snapshot_id: 'C|2', fetched_at: '2026-12-10T10:00:00Z', rows: [{ model_id: '1', title: 'M1', comments_others: 5 }] }));
  check('comments: a newer result replaces the old rows', r2.ok === true && e.sheets.get('API_Comments').rows[1][4] === 5 && e.sheets.get('API_Comments').rows[2][4] === ''); }
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN);
  check('comments: empty rows rejected', e.post(cpayload({ rows: [] })).error === 'invalid_comments_payload' && e.touched.size === 0);
  const e2 = makeEnv({ preset: { API_Comments: [['wrong']] } }); e2.sandbox.setSyncToken(TOKEN);
  check('comments: different headers -> header_mismatch, nothing written', e2.post(cpayload()).error === 'header_mismatch' && e2.sheets.get('API_Comments').rows.length === 1); }
{ const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); e.post(payload()); e.post(cpayload());
  check('comments sync leaves the four snapshot tabs untouched', e.sheets.get('API_Models').rows.length === 4 && e.sheets.get('API_History').rows.length === 2); }

// history: one row per change in numbers
const rows = (e, n) => e.sheets.get(n).rows.length - 1;
const T = h => `2026-12-01T${h}:00:00Z`;
const at = (id, hour, models) => { const p = payload({ snapshot_id: id, fetched_at: T(hour) }, models); p.profile.fetched_at = T(hour); p.models.fetched_at = T(hour); return p; };
const fresh = () => { const e = makeEnv(); e.sandbox.setSyncToken(TOKEN); return e; };
const state = e => JSON.stringify([...e.sheets].map(([n, s]) => [n, s.rows]));

// 1. the same snapshot sent again (including one whose history row was skipped)
{ const e = fresh(); e.post(at('A', '10')); e.post(at('B', '11'));
  const before = state(e);
  const r1 = e.post(at('A', '10')), r2 = e.post(at('B', '11'));
  check('resend of a recorded snapshot -> already_recorded', r1.already_recorded === true);
  check('resend of a SKIPPED snapshot -> already_recorded', r2.already_recorded === true);
  check('resend changes nothing in any tab', state(e) === before); }

// 2. new snapshot, same numbers, different time
{ const e = fresh(); e.post(at('A', '10')); const r = e.post(at('B', '11'));
  check('same numbers -> no new history row', r.ok === true && r.history_appended === false && rows(e, 'API_History') === 1);
  check('same numbers -> still logged in API_Raw', rows(e, 'API_Raw') === 2);
  check('same numbers -> API_Models refreshed to the new snapshot', e.sheets.get('API_Models').rows[1][0] === 'B');
  check('same numbers -> no new per-model rows', rows(e, 'API_Model_History') === 3);
  const h = e.sheets.get('API_History').rows;
  h[1] = h[1].map((v, i) => i >= h[0].indexOf('models_count') && typeof v === 'number' ? String(v) : v);
  check('number stored as text is not a change', e.post(at('C', '12')).history_appended === false);
  h[1][h[0].indexOf('profile_level')] = 0;
  check('0 and blank (unknown) ARE different', e.post(at('D', '13')).history_appended === true); }

// 3. old snapshot arriving late
{ const e = fresh(); e.post(at('A', '10')); e.post(at('C', '12'));   // C is skipped in history
  const models = JSON.stringify(e.sheets.get('API_Models').rows);
  const r = e.post(at('B', '11', [model(7)]));                        // older than C, newer than the last history row
  check('late snapshot does not overwrite API_Models', r.models_table_updated === false && JSON.stringify(e.sheets.get('API_Models').rows) === models);
  check('late snapshot adds no per-model rows', r.model_history_rows === 0);
  check('late snapshot with different numbers is still logged', r.history_appended === true && rows(e, 'API_History') === 2 && rows(e, 'API_Raw') === 3); }
{ const e = fresh(); e.post(at('B', '11')); const r = e.post(at('A', '10'));
  check('late snapshot with identical numbers adds no history row', r.history_appended === false && rows(e, 'API_History') === 1 && rows(e, 'API_Raw') === 2); }

console.log(fails ? `\nsheets: ${fails} FAILED` : '\nsheets: ALL PASSED');
process.exit(fails ? 1 : 0);
