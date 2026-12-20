// Local backup ZIP: CRC, round trip, tamper refusal, unknown entries, invalid JSON, size guard.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
require('../backup.js'); const B = globalThis.MWBackup;

let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, detail ?? ''); } };
const tryErr = (fn) => { try { fn(); return null; } catch (e) { return String(e.message || e); } };

class MemStore {
  constructor(init = {}) { this.m = new Map(Object.entries(init)); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
}

// CRC check value from the standard test vector
check('crc32 of "123456789" is 0xCBF43926', B.crc32(new TextEncoder().encode('123456789')) === 0xCBF43926);

const snaps = JSON.stringify([{ at: 1, profile: { likes: 5 } }]);
const manual = JSON.stringify({ models: [{ id: 'm1', name: 'Clicker', likes: 3 }], trend: 'שלום ✓', prefs: 'x' });
const src = new MemStore({ mw_analytics_snapshots_v2: snaps, mw_dashboard_v1: manual, mw_analytics_lang: 'he' });

const zip = B.collectBackup(src, Date.UTC(2026, 11, 20));
check('export produces a ZIP (PK header)', zip[0] === 0x50 && zip[1] === 0x4b);

const dst = new MemStore();
const res = B.restoreBackup(zip, dst);
check('round trip restores snapshots', dst.getItem('mw_analytics_snapshots_v2') === snaps);
check('round trip restores manual data with Hebrew text', dst.getItem('mw_dashboard_v1') === manual);
check('round trip restores language', dst.getItem('mw_analytics_lang') === 'he');
check('missing optional key is not written', dst.getItem('mw_analytics_last') === null);
check('restore reports the restored keys', res.restored.length === 3, res.restored);


// No token or secret can end up in a backup
const names = B.readZip(zip).map(f => f.name);
check('backup contains only allowed entries', names.every(n => n === 'manifest.json' || B.BACKUP_KEYS.some(k => n === 'data/' + k + '.json')), names);
check('no token-like key is exported', !new TextDecoder().decode(zip).toLowerCase().includes('token'));

// Tampering: flip one byte inside stored data -> CRC must fail, nothing written
const tampered = zip.slice();
const at = tampered.findIndex((_, i) => tampered[i] === 0x31); // first "1" digit in the data
tampered[at] = 0x32;
const dst2 = new MemStore();
const e1 = tampered && tryErr(() => B.restoreBackup(tampered, dst2));
check('tampered backup is refused', e1 && e1.startsWith('crc_mismatch'), e1);
check('tampered backup writes nothing', dst2.m.size === 0);

// Unknown key injected as an extra entry -> refused
const enc = new TextEncoder();
const extra = B.buildZip([
  { name: 'manifest.json', data: enc.encode(JSON.stringify({ format: 'mw-local-backup', version: 1, created: 'x' })) },
  { name: 'data/mw_analytics_snapshots_v2.json', data: enc.encode(JSON.stringify({ value: '[]' })) },
  { name: 'data/mw_analytics_lang.json', data: enc.encode(JSON.stringify({ value: 'he' })) },
  { name: 'data/mw_dashboard_v1.json', data: enc.encode(JSON.stringify({ value: null })) },
  { name: 'data/mw_analytics_last.json', data: enc.encode(JSON.stringify({ value: null })) },
  { name: 'data/session_token.json', data: enc.encode(JSON.stringify({ value: 'nope' })) },
]);
const e2 = tryErr(() => B.restoreBackup(extra, new MemStore()));
check('unexpected entry is refused', e2 && e2.startsWith('unexpected_entry'), e2);

// Invalid JSON in a key -> refused before any write
const bad = B.buildZip([
  { name: 'manifest.json', data: enc.encode(JSON.stringify({ format: 'mw-local-backup', version: 1, created: 'x' })) },
  { name: 'data/mw_analytics_snapshots_v2.json', data: enc.encode('{not json') },
  { name: 'data/mw_analytics_lang.json', data: enc.encode('"he"') },
  { name: 'data/mw_dashboard_v1.json', data: enc.encode('null') },
  { name: 'data/mw_analytics_last.json', data: enc.encode('null') },
]);
const dst3 = new MemStore();
const e3 = tryErr(() => B.restoreBackup(bad, dst3));
check('invalid JSON is refused', !!e3);
check('invalid JSON writes nothing', dst3.m.size === 0);

// Wrong format or version -> refused
const wrong = B.buildZip([{ name: 'manifest.json', data: enc.encode(JSON.stringify({ format: 'other', version: 1 })) }]);
check('wrong format is refused', (tryErr(() => B.restoreBackup(wrong, new MemStore())) || '').includes('unsupported_backup_version'));

// Size guard
check('oversized input is refused', (tryErr(() => B.readZip(new Uint8Array(11 * 1024 * 1024))) || '').startsWith('backup_too_large'));

// Not a ZIP
check('non-ZIP input is refused', (tryErr(() => B.readZip(enc.encode('hello world'))) || '').startsWith('not_a_zip'));

console.log(`\nbackup: ${pass} passed, ${fail} failed`);
if (fail) { console.log('FAILED', fail); process.exit(1); }
console.log('backup: ALL PASSED');
