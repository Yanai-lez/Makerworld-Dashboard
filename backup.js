// Local backup (ZIP built in the browser). Only the browser's own data is included:
// snapshots, manual models/trend/prefs and last-loaded data. No tokens, no secrets, no server data.
// Stored entries use the ZIP "store" method (no compression), which keeps the code small and checkable.
(function (root) {
  'use strict';

  const BACKUP_KEYS = ['mw_analytics_snapshots_v2', 'mw_dashboard_v1', 'mw_analytics_last', 'mw_analytics_lang'];
  const TEXT_KEYS = ['mw_analytics_lang'];   // plain-text values, not JSON
  const MAX_BYTES = 10 * 1024 * 1024; // browser localStorage is about 5-10 MB per site, so a real backup fits
  const FORMAT_VERSION = 1;

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function buildZip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = f.data;
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0, true);
      local.setUint16(8, 0, true); local.setUint16(10, 0, true); local.setUint16(12, 0, true);
      local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true);
      cd.setUint16(8, 0, true); cd.setUint16(10, 0, true); cd.setUint16(12, 0, true); cd.setUint16(14, 0, true);
      cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true); cd.setUint16(30, 0, true); cd.setUint16(32, 0, true);
      cd.setUint16(34, 0, true); cd.setUint16(36, 0, true); cd.setUint32(38, 0, true); cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
    end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const total = all.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of all) { out.set(p, pos); pos += p.length; }
    return out;
  }

  // Reads only "store" entries and checks every CRC. Anything else is refused.
  function readZip(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_BYTES) throw new Error('backup_too_large_or_invalid');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const dec = new TextDecoder();
    let eocd = -1;
    for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65535; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not_a_zip');
    const count = dv.getUint16(eocd + 10, true);
    let cp = dv.getUint32(eocd + 16, true);
    const files = [];
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(cp, true) !== 0x02014b50) throw new Error('bad_central_directory');
      const method = dv.getUint16(cp + 10, true);
      const crc = dv.getUint32(cp + 16, true);
      const size = dv.getUint32(cp + 24, true);
      const nlen = dv.getUint16(cp + 28, true);
      const lofs = dv.getUint32(cp + 42, true);
      const name = dec.decode(bytes.subarray(cp + 46, cp + 46 + nlen));
      cp += 46 + nlen;
      if (method !== 0) throw new Error('unsupported_compression');
      if (dv.getUint32(lofs, true) !== 0x04034b50) throw new Error('bad_local_header');
      const dstart = lofs + 30 + dv.getUint16(lofs + 26, true) + dv.getUint16(lofs + 28, true);
      const data = bytes.subarray(dstart, dstart + size);
      if (data.length !== size || crc32(data) !== crc) throw new Error('crc_mismatch:' + name);
      files.push({ name, data: new Uint8Array(data) });
    }
    return files;
  }

  // Export: one JSON entry per allowed key, plus a manifest. Missing keys are recorded as null.
  function collectBackup(storage, now) {
    const enc = new TextEncoder();
    const manifest = { format: 'mw-local-backup', version: FORMAT_VERSION, created: new Date(now || Date.now()).toISOString(), keys: BACKUP_KEYS.slice() };
    const files = [{ name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) }];
    for (const k of BACKUP_KEYS) {
      let v = null;
      try { v = storage.getItem(k); } catch { v = null; }
      if (v !== null && TEXT_KEYS.indexOf(k) < 0) {
        try { JSON.parse(v); } catch { v = null; }   // JSON keys: never export a value that is not valid JSON
      }
      // Every entry is wrapped as {"value": <stored string>} so plain-text keys (like language) round-trip too.
      files.push({ name: 'data/' + k + '.json', data: enc.encode(JSON.stringify({ value: v })) });
    }
    return buildZip(files);
  }

  // Restore: validates everything first, writes only after all checks pass.
  function restoreBackup(zipBytes, storage) {
    const files = readZip(zipBytes);
    const byName = Object.fromEntries(files.map(f => [f.name, f.data]));
    const dec = new TextDecoder();
    const m = byName['manifest.json'];
    if (!m) throw new Error('missing_manifest');
    const manifest = JSON.parse(dec.decode(m));
    if (manifest.format !== 'mw-local-backup' || manifest.version !== FORMAT_VERSION) throw new Error('unsupported_backup_version');
    const plan = [];
    for (const k of BACKUP_KEYS) {
      const f = byName['data/' + k + '.json'];
      if (!f) throw new Error('missing_entry:' + k);
      const wrapper = JSON.parse(dec.decode(f));    // throws on invalid JSON
      if (!wrapper || typeof wrapper !== 'object' || !('value' in wrapper)) throw new Error('bad_entry:' + k);
      const v = wrapper.value;
      if (v === null) continue;                     // key was empty when exported
      if (typeof v !== 'string') throw new Error('bad_value:' + k);
      if (TEXT_KEYS.indexOf(k) < 0) JSON.parse(v);  // JSON keys must hold valid JSON
      plan.push([k, v]);
    }
    for (const name of Object.keys(byName)) {
      if (name !== 'manifest.json' && !BACKUP_KEYS.some(k => name === 'data/' + k + '.json')) throw new Error('unexpected_entry:' + name);
    }
    for (const [k, text] of plan) storage.setItem(k, text);
    return { restored: plan.map(p => p[0]), created: manifest.created };
  }

  const api = { BACKUP_KEYS, crc32, buildZip, readZip, collectBackup, restoreBackup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MWBackup = api;
})(typeof window !== 'undefined' ? window : globalThis);
