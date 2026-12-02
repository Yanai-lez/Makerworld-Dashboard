// Compare the sheet's Models_Data CSV export with live model data from the Worker (/models JSON).
// Read-only: it only reads two local files and prints a table. It never touches the spreadsheet.
// Usage: node scripts/compare-sheet-baseline.mjs models_data.csv models.json
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function parseCsv(text) { // RFC 4180 subset: quoted fields, "" escapes, CRLF/LF
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const norm = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const METRICS = ['likes', 'downloads', 'prints', 'boosts'];

export function sheetModels(csvText) {
  const rows = parseCsv(csvText);
  const hi = rows.findIndex(r => r.includes('name') && r.includes('likes'));
  if (hi < 0) throw new Error('header row with "name" and "likes" not found');
  const h = rows[hi];
  return rows.slice(hi + 1).filter(r => /^\d+$/.test(r[0])).map(r => {
    const d = Object.fromEntries(h.map((k, i) => [k, r[i]]));
    return { name: d.name, ...Object.fromEntries(METRICS.map(k => [k, d[k] === '' || d[k] == null ? null : Number(d[k])])) };
  });
}

// Returns { rows, onlyInSheet, onlyLive, totals, unmatchedDuplicates }. A missing value is never treated as 0.
export function compare(sheet, live) {
  const liveBy = new Map(); const dupLive = [];
  for (const m of live) { const k = norm(m.title); if (liveBy.has(k)) dupLive.push(m.title); else liveBy.set(k, m); }
  const used = new Set(), rows = [], onlyInSheet = [];
  for (const s of sheet) {
    const k = norm(s.name), m = liveBy.get(k);
    if (!m) { onlyInSheet.push(s.name); continue; }
    used.add(k);
    const cells = {};
    for (const key of METRICS) {
      const a = s[key], b = m[key];
      cells[key] = { sheet: a, live: b, diff: typeof a === 'number' && typeof b === 'number' ? b - a : null };
    }
    rows.push({ name: s.name, id: m.id ?? null, ...cells, comments_live: m.comments ?? null });
  }
  const onlyLive = [...liveBy.entries()].filter(([k]) => !used.has(k)).map(([, m]) => m.title);
  const totals = {};
  for (const key of METRICS) {
    const both = rows.filter(r => r[key].diff !== null);
    totals[key] = { sheet: both.reduce((a, r) => a + r[key].sheet, 0), live: both.reduce((a, r) => a + r[key].live, 0), compared: both.length, not_comparable: rows.length - both.length };
  }
  return { rows, onlyInSheet, onlyLive, totals, duplicateLiveTitles: dupLive };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [csvPath, jsonPath] = process.argv.slice(2);
  if (!csvPath || !jsonPath) { console.error('usage: node scripts/compare-sheet-baseline.mjs models_data.csv models.json'); process.exit(2); }
  const live = JSON.parse(readFileSync(jsonPath, 'utf8')); const list = Array.isArray(live) ? live : live.models;
  const r = compare(sheetModels(readFileSync(csvPath, 'utf8')), list);
  console.log(['name', 'id', ...METRICS.flatMap(k => [k + '_sheet', k + '_live', k + '_diff']), 'comments_live'].join('\t'));
  for (const x of r.rows) console.log([x.name, x.id ?? '', ...METRICS.flatMap(k => [x[k].sheet ?? '—', x[k].live ?? '—', x[k].diff ?? '—']), x.comments_live ?? '—'].join('\t'));
  console.log('\nTOTALS (only models comparable on that metric):', JSON.stringify(r.totals));
  console.log('Only in sheet:', r.onlyInSheet.length ? r.onlyInSheet.join(' | ') : 'none');
  console.log('Only live:', r.onlyLive.length ? r.onlyLive.join(' | ') : 'none');
}
