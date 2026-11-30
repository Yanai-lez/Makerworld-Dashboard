/**
 * MakerWorld Dashboard -> Google Sheets receiver.
 *
 * Deploy as a Web App (execute as: Me; access: Anyone) and set the
 * shared secret once with setSyncToken(). Keep the token private.
 *
 * Writes only to dedicated API_* tabs. Existing tabs are never cleared.
 */

const API_TABS = {
  models: 'API_Models',
  history: 'API_History',
  raw: 'API_Raw'
};

const MODEL_HEADERS = [
  'snapshot_id', 'fetched_at', 'model_id', 'title', 'url', 'type',
  'license', 'created_at', 'likes', 'downloads', 'prints', 'boosts',
  'collections', 'comments', 'exclusive', 'featured', 'official',
  'printable', 'contest', 'tags'
];

const HISTORY_HEADERS = [
  'snapshot_id', 'fetched_at', 'source', 'models_count',
  'profile_followers', 'profile_following', 'profile_likes',
  'profile_downloads', 'profile_boosts', 'profile_collections',
  'models_likes_sum', 'models_downloads_sum', 'models_prints_sum',
  'models_boosts_sum', 'models_collections_sum'
];

function setSyncToken(token) {
  if (!token || String(token).length < 24) {
    throw new Error('Use a randomly generated token with at least 24 characters.');
  }
  PropertiesService.getScriptProperties().setProperty('MW_SYNC_TOKEN', String(token));
}

function doPost(e) {
  try {
    const expected = PropertiesService.getScriptProperties().getProperty('MW_SYNC_TOKEN');
    if (!expected) return output({ ok: false, error: 'sync_token_not_configured' }, 500);

    const body = JSON.parse(e && e.postData && e.postData.contents || '{}');
    if (body.token !== expected) return output({ ok: false, error: 'unauthorized' }, 401);

    const profile = body.profile;
    const models = body.models;
    if (!profile || !models || !Array.isArray(models.models) ||
        typeof models.total !== 'number' || models.total !== models.models.length) {
      return output({ ok: false, error: 'invalid_or_incomplete_payload' }, 400);
    }

    const fetchedAt = body.fetched_at || models.fetched_at || profile.fetched_at || new Date().toISOString();
    const snapshotId = String(body.snapshot_id || Utilities.getUuid());
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const modelSheet = getSheet(ss, API_TABS.models, MODEL_HEADERS);
    const historySheet = getSheet(ss, API_TABS.history, HISTORY_HEADERS);
    const rawSheet = getSheet(ss, API_TABS.raw, ['snapshot_id', 'fetched_at', 'chunk_index', 'payload_json_chunk']);

    const modelRows = models.models.map(m => [
      snapshotId, fetchedAt, clean(m.id), clean(m.title), clean(m.url),
      clean(m.type), clean(m.license), clean(m.created_at),
      numericOrBlank(m.likes), numericOrBlank(m.downloads), numericOrBlank(m.prints),
      numericOrBlank(m.boosts), numericOrBlank(m.collections), numericOrBlank(m.comments),
      booleanOrBlank(m.exclusive), booleanOrBlank(m.featured), booleanOrBlank(m.official),
      booleanOrBlank(m.printable), clean(m.contest), Array.isArray(m.tags) ? m.tags.join(' | ') : ''
    ]);

    // Replace only this integration's current model table; preserve other tabs/data.
    if (modelSheet.getLastRow() > 1) {
      modelSheet.getRange(2, 1, modelSheet.getLastRow() - 1, MODEL_HEADERS.length).clearContent();
    }
    if (modelRows.length) {
      modelSheet.getRange(2, 1, modelRows.length, MODEL_HEADERS.length).setValues(modelRows);
    }

    const sumKnown = key => models.models.reduce((sum, m) =>
      sum + (typeof m[key] === 'number' && Number.isFinite(m[key]) ? m[key] : 0), 0);
    const hasAll = key => models.models.every(m => typeof m[key] === 'number' && Number.isFinite(m[key]));
    const totals = key => hasAll(key) ? sumKnown(key) : '';
    const p = profile;
    const priorIds = historySheet.getLastRow() > 1
      ? historySheet.getRange(2, 1, historySheet.getLastRow() - 1, 1).getDisplayValues().flat()
      : [];
    if (priorIds.includes(snapshotId)) {
      return output({ ok: true, already_recorded: true, snapshot_id: snapshotId, models_written: modelRows.length }, 200);
    }

    historySheet.appendRow([
      snapshotId, fetchedAt, clean(models.source), models.total,
      numericOrBlank(p.followers), numericOrBlank(p.following),
      numericOrBlank(p.likes_received), numericOrBlank(p.downloads_received),
      numericOrBlank(p.boosts_received), numericOrBlank(p.collections_received),
      totals('likes'), totals('downloads'), totals('prints'), totals('boosts'), totals('collections')
    ]);

    const rawJson = JSON.stringify(body);
    const chunks = rawJson.match(/[\\s\\S]{1,40000}/g) || [''];
    rawSheet.getRange(rawSheet.getLastRow() + 1, 1, chunks.length, 4)
      .setValues(chunks.map((chunk, i) => [snapshotId, fetchedAt, i + 1, chunk]));
    return output({
      ok: true, snapshot_id: snapshotId, models_written: modelRows.length,
      history_rows: Math.max(0, historySheet.getLastRow() - 1)
    }, 200);
  } catch (err) {
    return output({ ok: false, error: 'server_error', message: String(err && err.message || err) }, 500);
  }
}

function getSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function numericOrBlank(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : '';
}

function booleanOrBlank(value) {
  return typeof value === 'boolean' ? value : '';
}

function clean(value) {
  return value == null ? '' : String(value);
}

function output(data, status) {
  // Apps Script ContentService does not expose arbitrary HTTP status codes;
  // callers must inspect the JSON "ok" and "error" fields.
  return ContentService.createTextOutput(JSON.stringify({ ...data, status }))
    .setMimeType(ContentService.MimeType.JSON);
}
