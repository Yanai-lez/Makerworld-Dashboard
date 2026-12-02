import { parseCsv, sheetModels, compare } from '../scripts/compare-sheet-baseline.mjs';
let fails = 0; const check = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) fails++; };
const csv = 'banner,,,\nrow_num,name,likes,downloads,prints,boosts,tags\n1,"Model, One",5,10,4,0,"a, b"\n2,Model Two,3,,2,1,x\n3,SKÅDIS Box,1,1,1,1,y\nסה״כ,,9,11,7,2,\n';
check('parseCsv handles quoted commas', parseCsv(csv)[2][1] === 'Model, One' && parseCsv(csv)[2][6] === 'a, b');
const sheet = sheetModels(csv);
check('sheetModels skips banner and total rows (3 models)', sheet.length === 3);
check('empty sheet cell stays null, not 0', sheet[1].downloads === null);
const live = [
  { id: '1', title: 'Model, One', likes: 5, downloads: 12, prints: 4, boosts: 0, comments: 2 },
  { id: '2', title: 'model  two', likes: 3, downloads: 7, prints: null, boosts: 1, comments: null },
  { id: '4', title: 'New Live Model', likes: 1, downloads: 1, prints: 1, boosts: 0 },
  { id: '3', title: 'SKÅDIS Box', likes: 1, downloads: 1, prints: 1, boosts: 1 },
];
const r = compare(sheet, live);
check('matches names ignoring case, spacing and Unicode normalization (3 matched)', r.rows.length === 3 && r.rows[2].id === '3');
check('difference computed per metric', r.rows[0].downloads.diff === 2 && r.rows[0].likes.diff === 0);
check('a null on either side gives diff null, never a fake difference', r.rows[1].downloads.diff === null && r.rows[1].prints.diff === null);
check('model only in live is reported', r.onlyLive.join() === 'New Live Model' && r.onlyInSheet.length === 0);
check('totals use only models comparable on that metric', r.totals.downloads.compared === 2 && r.totals.downloads.not_comparable === 1 && r.totals.downloads.sheet === 11 && r.totals.downloads.live === 13);
check('live comments are passed through (sheet has none)', r.rows[0].comments_live === 2 && r.rows[1].comments_live === null);
const r2 = compare(sheet.concat([{ name: 'Gone', likes: 1, downloads: 1, prints: 1, boosts: 0 }]), live);
check('model only in sheet is reported', r2.onlyInSheet.join() === 'Gone');
console.log(fails ? `\ncompare: ${fails} FAILED` : '\ncompare: ALL PASSED'); process.exit(fails ? 1 : 0);
