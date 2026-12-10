/**
 * MakerWorld Dashboard -> Google Sheets receiver (Apps Script Web App).
 *
 * Deploy as a Web App (execute as: Me; access: Anyone) and set the shared
 * secret once with setSyncToken(). Keep the token private.
 *
 * Safety rules:
 *  - Writes ONLY to the four dedicated API_* tabs (API_Models, API_History, API_Raw, API_Model_History). Any other tab is never read, cleared or written.
 *  - A snapshot that was already recorded changes nothing.
 *  - A snapshot older than the newest recorded one never overwrites API_Models (it is still logged in history).
 *  - If an API_* tab already exists with different headers, nothing is written (header_mismatch).
 *  - The sync token is never stored in the spreadsheet.
 *  - Unknown values stay blank. They are never written as 0.
 */

const API_TABS = { models: 'API_Models', history: 'API_History', raw: 'API_Raw', modelHistory: 'API_Model_History', comments: 'API_Comments' };

const MODEL_HEADERS = [
  'snapshot_id', 'fetched_at', 'model_id', 'title', 'url', 'type',
  'license', 'created_at', 'likes', 'downloads', 'prints', 'boosts',
  'collections', 'comments', 'exclusive', 'featured', 'official',
  'printable', 'contest', 'tags'
];

const METRICS = ['likes', 'downloads', 'prints', 'boosts', 'collections', 'comments'];

// *_sum = sum of KNOWN values only; *_missing = number of models with no value. Same rule as the dashboard.
const HISTORY_HEADERS = [
  'snapshot_id', 'fetched_at', 'upstream_fetched_at', 'upstream_cached', 'source', 'models_count',
  'profile_followers', 'profile_following', 'profile_likes', 'profile_downloads',
  'profile_boosts', 'profile_collections', 'profile_level', 'creator_level_from_models',
  'models_likes_sum', 'models_likes_missing', 'models_downloads_sum', 'models_downloads_missing',
  'models_prints_sum', 'models_prints_missing', 'models_boosts_sum', 'models_boosts_missing',
  'models_collections_sum', 'models_collections_missing', 'models_comments_sum', 'models_comments_missing'
];

// Per-model log in long format (like the sheet's existing History_Log). CHANGE-ONLY: a model gets a row
// the first time it is seen and afterwards only when one of its numbers differs from the previous snapshot.
const MODEL_HISTORY_HEADERS = [
  'snapshot_id', 'fetched_at', 'model_id', 'title', 'likes', 'downloads', 'prints', 'boosts',
  'collections', 'comments', 'change'
];
const MODEL_HISTORY_METRICS = ['likes', 'downloads', 'prints', 'boosts', 'collections', 'comments'];

// Explicit display format for date-time cells, same style as the sheet's existing History_Log.
const DATETIME_FORMAT = 'yyyy-mm-dd hh:mm:ss';

const RAW_HEADERS = ['snapshot_id', 'fetched_at', 'chunk_index', 'payload_json_chunk'];

// API_Comments holds the LATEST full-refresh result (rewritten each time): comments + ratings written by others, replies not counted.
// comments_others is blank when unknown. It is never written as 0 unless the API said 0.
const COMMENTS_HEADERS = [
  'snapshot_id', 'fetched_at', 'model_id', 'title', 'comments_others', 'api_comment_count', 'api_rating_count', 'complete', 'rule'
];

function setSyncToken(token) {
  if (!token || String(token).length < 24) {
    throw new Error('Use a randomly generated token with at least 24 characters.');
  }
  PropertiesService.getScriptProperties().setProperty('MW_SYNC_TOKEN', String(token));
}

// One-time helper: generates a random 64-character token INSIDE Apps Script, stores it in Script Properties and
// shows it once in the execution log, so it never has to be typed or pasted anywhere else except into the
// Cloudflare secret SHEETS_SYNC_TOKEN. Running it again replaces (rotates) the token.
function createSyncToken() {
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  setSyncToken(token);
  Logger.log('SYNC TOKEN (copy into the Cloudflare secret SHEETS_SYNC_TOKEN): ' + token);
}

// Serialises concurrent syncs (e.g. two dashboard tabs refreshing at once) so the history is never duplicated.
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (err) {
    return output({ ok: false, error: 'busy_try_again' }, 503);
  }
  try {
    return handleSync_(e);
  } finally {
    lock.releaseLock();
  }
}

function handleSync_(e) {
  try {
    const expected = PropertiesService.getScriptProperties().getProperty('MW_SYNC_TOKEN');
    if (!expected) return output({ ok: false, error: 'sync_token_not_configured' }, 500);

    const body = JSON.parse(e && e.postData && e.postData.contents || '{}');
    if (body.token !== expected) return output({ ok: false, error: 'unauthorized' }, 401);
    if (body.action === 'comments') return handleComments_(body);

    const profile = body.profile;
    const models = body.models;
    if (!profile || !models || !Array.isArray(models.models) ||
        typeof models.total !== 'number' || models.total !== models.models.length) {
      return output({ ok: false, error: 'invalid_or_incomplete_payload' }, 400);
    }

    const fetchedAtRaw = body.fetched_at || models.fetched_at || profile.fetched_at;
    const fetchedAt = new Date(fetchedAtRaw);
    if (!fetchedAtRaw || isNaN(fetchedAt.getTime())) return output({ ok: false, error: 'missing_or_bad_fetched_at' }, 400);
    const snapshotId = String(body.snapshot_id || '');
    if (!snapshotId) return output({ ok: false, error: 'missing_snapshot_id' }, 400);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const historySheet = getSheet(ss, API_TABS.history, HISTORY_HEADERS);
    const modelSheet = getSheet(ss, API_TABS.models, MODEL_HEADERS);
    const rawSheet = getSheet(ss, API_TABS.raw, RAW_HEADERS);
    const modelHistorySheet = getSheet(ss, API_TABS.modelHistory, MODEL_HISTORY_HEADERS);
    if (!historySheet || !modelSheet || !rawSheet || !modelHistorySheet) return output({ ok: false, error: 'header_mismatch' }, 409);

    // 1. Duplicate check FIRST: a repeated snapshot must change nothing.
    const lastRow = historySheet.getLastRow();
    const priorIds = lastRow > 1 ? historySheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat() : [];
    const rawLast = rawSheet.getLastRow();
    const rawIds = rawLast > 1 ? rawSheet.getRange(2, 1, rawLast - 1, 1).getDisplayValues().flat() : [];
    if (priorIds.includes(snapshotId) || rawIds.includes(snapshotId)) {
      return output({ ok: true, already_recorded: true, snapshot_id: snapshotId }, 200);
    }

    // 2. Is this snapshot the newest one we have seen?
    let newestRecorded = 0;
    [[historySheet, lastRow], [rawSheet, rawLast]].forEach(([sheet, last]) => {
      if (last <= 1) return;
      sheet.getRange(2, 2, last - 1, 1).getValues().flat().forEach(v => {
        const t = v instanceof Date ? v.getTime() : Date.parse(v);
        if (!isNaN(t) && t > newestRecorded) newestRecorded = t;
      });
    });
    const isNewest = fetchedAt.getTime() >= newestRecorded;

    // 3. Replace only this integration's own current-model table, and only with the newest data.
    let modelHistoryRows = 0;
    if (isNewest) {
      // Previous values (before the table is replaced) -> change-only per-model log.
      const prev = {};
      if (modelSheet.getLastRow() > 1) {
        modelSheet.getRange(2, 1, modelSheet.getLastRow() - 1, MODEL_HEADERS.length).getValues().forEach(r => {
          if (r[2] !== '') prev[String(r[2])] = r;
        });
      }
      const metricCol = k => MODEL_HEADERS.indexOf(k);
      const logRows = [];
      models.models.forEach(m => {
        const old = prev[String(m.id)];
        const cur = MODEL_HISTORY_METRICS.map(k => numericOrBlank(m[k]));
        const changed = !old || MODEL_HISTORY_METRICS.some((k, i) => old[metricCol(k)] !== cur[i]);
        if (changed) logRows.push([snapshotId, fetchedAt, clean(m.id), clean(m.title)].concat(cur, [old ? 'changed' : 'first_seen']));
      });
      if (logRows.length) {
        const at = modelHistorySheet.getLastRow() + 1;
        modelHistorySheet.getRange(at, 1, logRows.length, MODEL_HISTORY_HEADERS.length).setValues(logRows);
        modelHistorySheet.getRange(at, 2, logRows.length, 1).setNumberFormat(DATETIME_FORMAT);
      }
      modelHistoryRows = logRows.length;

      const modelRows = models.models.map(m => [
        snapshotId, fetchedAt, clean(m.id), clean(m.title), clean(m.url),
        clean(m.type), clean(m.license), clean(m.created_at),
        numericOrBlank(m.likes), numericOrBlank(m.downloads), numericOrBlank(m.prints),
        numericOrBlank(m.boosts), numericOrBlank(m.collections), numericOrBlank(m.comments),
        booleanOrBlank(m.exclusive), booleanOrBlank(m.featured), booleanOrBlank(m.official),
        booleanOrBlank(m.printable), clean(m.contest), Array.isArray(m.tags) ? m.tags.join(' | ') : ''
      ]);
      if (modelSheet.getLastRow() > 1) {
        modelSheet.getRange(2, 1, modelSheet.getLastRow() - 1, MODEL_HEADERS.length).clearContent();
      }
      if (modelRows.length) {
        modelSheet.getRange(2, 1, modelRows.length, MODEL_HEADERS.length).setValues(modelRows);
        modelSheet.getRange(2, 2, modelRows.length, 1).setNumberFormat(DATETIME_FORMAT);
      }
    }

    // 4. History row (always appended for a new snapshot id).
    const agg = {};
    METRICS.forEach(k => {
      const known = models.models.map(m => m[k]).filter(v => typeof v === 'number' && Number.isFinite(v));
      agg[k] = { sum: known.reduce((a, b) => a + b, 0), missing: models.models.length - known.length };
    });
    // With no known value at all the sum is unknown (blank), not 0.
    const sumOf = k => models.models.length - agg[k].missing > 0 ? agg[k].sum : '';
    const p = profile;
    const row = [
      snapshotId, fetchedAt, parseDateOrBlank(body.upstream_fetched_at), booleanOrBlank(body.upstream_cached),
      clean(models.source), models.total,
      numericOrBlank(p.followers), numericOrBlank(p.following), numericOrBlank(p.likes_received),
      numericOrBlank(p.downloads_received), numericOrBlank(p.boosts_received),
      numericOrBlank(p.collections_received), numericOrBlank(p.level), numericOrBlank(models.creator_level),
      sumOf('likes'), agg.likes.missing, sumOf('downloads'), agg.downloads.missing,
      sumOf('prints'), agg.prints.missing, sumOf('boosts'), agg.boosts.missing,
      sumOf('collections'), agg.collections.missing, sumOf('comments'), agg.comments.missing
    ];
    // Append only when a number differs from the last row. Columns 1-5 (id, times, cache flag, source) are ignored.
    const FIRST = HISTORY_HEADERS.indexOf('models_count');
    const last = lastRow > 1 ? historySheet.getRange(lastRow, 1, 1, HISTORY_HEADERS.length).getValues()[0] : null;
    const historyChanged = !last || row.some((v, i) => i >= FIRST && !sameMetric_(v, last[i]));
    if (historyChanged) {
      historySheet.appendRow(row);
      historySheet.getRange(lastRow + 1, 2, 1, 2).setNumberFormat(DATETIME_FORMAT); // fetched_at, upstream_fetched_at
    }

    // 5. Raw backup WITHOUT the token.
    const { token, ...safeBody } = body;
    const chunks = JSON.stringify(safeBody).match(/[\s\S]{1,40000}/g) || [''];
    rawSheet.getRange(rawSheet.getLastRow() + 1, 1, chunks.length, 4)
      .setValues(chunks.map((chunk, i) => [snapshotId, fetchedAt, i + 1, chunk]));
    rawSheet.getRange(rawSheet.getLastRow() - chunks.length + 1, 2, chunks.length, 1).setNumberFormat(DATETIME_FORMAT);

    return output({
      ok: true, snapshot_id: snapshotId, models_written: isNewest ? models.models.length : 0,
      models_table_updated: isNewest, history_appended: historyChanged, model_history_rows: modelHistoryRows, history_rows: Math.max(0, historySheet.getLastRow() - 1)
    }, 200);
  } catch (err) {
    return output({ ok: false, error: 'server_error', message: String(err && err.message || err) }, 500);
  }
}

// Comments-only write. Touches ONLY the API_Comments tab; the four snapshot tabs are never read or written here.
function handleComments_(body) {
  const rows = body.rows;
  const fetchedAt = new Date(body.fetched_at);
  const snapshotId = String(body.snapshot_id || '');
  if (!Array.isArray(rows) || !rows.length || !snapshotId || isNaN(fetchedAt.getTime()))
    return output({ ok: false, error: 'invalid_comments_payload' }, 400);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheet(ss, API_TABS.comments, COMMENTS_HEADERS);
  if (!sheet) return output({ ok: false, error: 'header_mismatch' }, 409);

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const first = sheet.getRange(2, 1, 1, 2).getDisplayValues()[0];
    if (first[0] === snapshotId) return output({ ok: true, already_recorded: true, snapshot_id: snapshotId }, 200);
    const prev = sheet.getRange(2, 2, 1, 1).getValues()[0][0];
    const prevT = prev instanceof Date ? prev.getTime() : Date.parse(prev);
    if (!isNaN(prevT) && prevT > fetchedAt.getTime()) return output({ ok: true, ignored_older: true, snapshot_id: snapshotId }, 200);
    sheet.getRange(2, 1, lastRow - 1, COMMENTS_HEADERS.length).clearContent();
  }
  const out = rows.map(r => [
    snapshotId, fetchedAt, clean(r.model_id), clean(r.title),
    numericOrBlank(r.comments_others), numericOrBlank(r.api_comment_count), numericOrBlank(r.api_rating_count),
    body.complete === true, clean(body.rule)
  ]);
  sheet.getRange(2, 1, out.length, COMMENTS_HEADERS.length).setValues(out);
  sheet.getRange(2, 2, out.length, 1).setNumberFormat(DATETIME_FORMAT);
  return output({ ok: true, snapshot_id: snapshotId, rows_written: out.length }, 200);
}

// Returns the sheet, creating it (with headers) if missing. Returns null if it exists with different headers.
function getSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    return sheet;
  }
  const existing = sheet.getRange(1, 1, 1, headers.length).getValues()[0].map(String);
  return existing.join('\u0001') === headers.join('\u0001') ? sheet : null;
}

// Blank (unknown) equals only blank, never 0. A number stored as text equals the same number.
// Anything else (e.g. a Date from a hand-formatted cell) counts as different, so a row is added rather than lost.
function sameMetric_(a, b) {
  const norm = v => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) ? Number(v) : v;
  return norm(a) === norm(b);
}

function numericOrBlank(value) { return typeof value === 'number' && Number.isFinite(value) ? value : ''; }
function booleanOrBlank(value) { return typeof value === 'boolean' ? value : ''; }
function clean(value) { return value == null ? '' : String(value); }
function parseDateOrBlank(value) {
  if (typeof value !== 'string') return '';
  const d = new Date(value);
  return isNaN(d.getTime()) ? '' : d;
}

function output(data, status) {
  // Apps Script ContentService cannot set HTTP status codes; callers must read the JSON "ok"/"error"/"status".
  return ContentService.createTextOutput(JSON.stringify({ ...data, status }))
    .setMimeType(ContentService.MimeType.JSON);
}
