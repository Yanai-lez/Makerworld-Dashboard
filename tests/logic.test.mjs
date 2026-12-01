// Unit tests for pure helpers in index.html (extracted from the real file, not re-implemented).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
const grab = (re) => { const m = html.match(re); if (!m) throw new Error('not found: ' + re); return m[0]; };
const code = [
  grab(/const isNum = [^\n]*/), grab(/const vals = [^\n]*/), grab(/const sumKnown = [^\n]*/),
  grab(/function snapAgo\([\s\S]*?\n\}/),
].join('\n');
const { isNum, vals, sumKnown, snapAgo } = new Function(code + '\nreturn { isNum, vals, sumKnown, snapAgo };')();

let fails = 0;
const check = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) fails++; };
const D = 86400000, now = 1_800_000_000_000;

// snapAgo
const at = (days, extra = {}) => ({ t: now - days * D, likes: 1, ...extra });
check('snapAgo: no snapshots -> null', snapAgo([], 1, now) === null);
check('snapAgo: 20-day-old snapshot is NOT used for "1 day ago"', snapAgo([at(20)], 1, now) === null);
check('snapAgo: 20-day-old snapshot is NOT used for "7 days ago"', snapAgo([at(20)], 7, now) === null);
check('snapAgo: 25-day-old snapshot is NOT used for "30 days ago" (too young)', snapAgo([at(25)], 30, now) === null);
check('snapAgo: ~1 day old snapshot is used for 1 day', snapAgo([at(1.2)], 1, now) !== null);
check('snapAgo: exactly 1 day old is used for 1 day', snapAgo([at(1)], 1, now) !== null);
check('snapAgo: 7.5-day-old is used for 7 days', snapAgo([at(7.5)], 7, now) !== null);
check('snapAgo: 50-day-old is NOT used for 30 days (beyond 1.5x)', snapAgo([at(50)], 30, now) === null);
check('snapAgo: picks the latest valid snapshot', snapAgo([at(1.4, { id: 'a' }), at(1.1, { id: 'b' })], 1, now).id === 'b');
check('snapAgo: ignores too-old when a valid one exists', snapAgo([at(30, { id: 'old' }), at(1.1, { id: 'ok' })], 1, now).id === 'ok');
check('snapAgo: a snapshot newer than the period is not used', snapAgo([at(0.2)], 1, now) === null);

// null / undefined / NaN / zero / missing key
check('isNum: 0 is a real value', isNum(0) === true);
check('isNum: null is not', isNum(null) === false);
check('isNum: undefined is not', isNum(undefined) === false);
check('isNum: NaN is not', isNum(NaN) === false);
check('isNum: numeric string is not', isNum('5') === false);
check('vals: keeps zeros, drops null/undefined/missing', JSON.stringify(vals([{ a: 0 }, { a: null }, {}, { a: undefined }, { a: 4 }], 'a')) === '[0,4]');
const s1 = sumKnown([{ a: 0 }, { a: null }, {}, { a: 4 }], 'a');
check('sumKnown: sum counts only known values', s1.sum === 4 && s1.known === 2);
check('sumKnown: missing counts null + undefined + absent key', s1.missing === 2);
const s2 = sumKnown([{ a: 0 }, { a: 0 }], 'a');
check('sumKnown: genuine zeros give sum 0 with nothing missing', s2.sum === 0 && s2.known === 2 && s2.missing === 0);
const s3 = sumKnown([{ a: null }, {}], 'a');
check('sumKnown: all unknown -> known 0 (caller shows "—")', s3.known === 0 && s3.missing === 2);

console.log(fails ? `\nlogic: ${fails} FAILED` : '\nlogic: ALL PASSED');
process.exit(fails ? 1 : 0);
