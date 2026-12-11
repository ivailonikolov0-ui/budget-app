// Tests for Code.gs against an in-memory copy of the real sheet layout.
// Run: node apps-script/test/test.js
const fs = require('fs');
const path = require('path');
const M = require('./mock.js');
const CODE = path.join(__dirname, '..', 'Code.gs');

const ss = M.buildOctober();
eval(fs.readFileSync(CODE, 'utf8'));

let fail = 0, pass = 0;
const eq = (a, b, msg) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) pass++; else fail++;
  if (!ok || process.env.VERBOSE) console.log((ok ? 'PASS ' : 'FAIL ') + msg + (ok ? '' : `\n     got  ${JSON.stringify(a)}\n     want ${JSON.stringify(b)}`));
};
const call = b => JSON.parse(doPost({ postData: { contents: JSON.stringify(Object.assign({ secret: 'aabb' }, b)) } }));
const oct = ss.getSheetByName('Октомври 2026');
const AB = (sh, r) => sh.value(r, 28);
const balance = sh => [2, 3, 4, 5].map(r => AB(sh, r));
const round = x => Math.round(x * 100) / 100;

// ---------------------------------------------------------------------------
// 1. The state the user had on 11.12.2026: Bulgarian locale, Баланс formulas written with
//    "," separators by the previous script version → #ERROR!. No setup is run again.
M.props.SECRET = 'aabb';
M.props.SCHEMA = '4';
oct.getRange(1, 27, 1, 2).merge().setValue('Баланс');
oct.getRange(2, 28).setValue(3); // leftover typed by hand
oct.getRange(3, 28).setFormula('=SUMIF(V:V,"Общо*",W:W)+SUMIF(X:X,"Общо*",Y:Y)');
oct.getRange(4, 28).setFormula('=SUM(B2:B,D2:D,F2:F,H2:H,I2:I,K2:K,M2:M,O2:O,Q2:Q,R2:R,S2:S,T2:T)');
oct.getRange(5, 28).setFormula('=AB2+AB3-AB4');
eq([AB(oct, 3), AB(oct, 4), AB(oct, 5)], ['#ERROR!', '#ERROR!', '#ERROR!'], 'reproduces the #ERROR! the user saw');

let r = call({ action: 'sync', today: '2026-10-28' });
eq(r.ok, true, 'first request after the update works ' + (r.error || ''));
eq(ss.getSpreadsheetLocale(), 'en_GB', 'sheet switched to English (UK): decimal point');
eq(balance(oct), [3, 1240.27, 974.96, 268.31], 'Приходи, Разходи, Остатък calculate (leftover typed by hand kept)');
eq(oct.raw(4, 28).f.indexOf(','), -1, 'Разходи formula has no argument separator');
eq([M.formats[oct.id + ':2,20'], M.formats[oct.id + ':4,25'], M.formats[oct.id + ':5,28']], ['0.00', '0.00', '0.00'], 'amounts formatted 0.00 (974.96)');
eq(M.props.SCHEMA, '5', 'migration recorded, runs only once');
eq(r.data['Октомври 2026'].balance, { previous: 3, income: 1240.27, bills: 974.96, leftover: 268.31 }, 'app receives the fixed numbers');

// ---------------------------------------------------------------------------
// 2. Reading the layout
r = call({ action: 'load', today: '2026-10-28' });
eq(r.month.sections.map(s => s.name).join('|'), 'Сметки дом|Сметки Дружба|Сметки Ади|Сметки Иво|Пазар|Кола|Лични разходи Иво|Лични разходи Ади|Общи разходи|Лего|Мъри|Кредит', 'sections parsed');
eq(r.month.sections.find(s => s.name === 'Пазар').amountOnly, true, 'Пазар is amount-only');
eq(r.month.persons.map(p => p.name + ':' + p.total), ['Ади:0', 'Иво:1240.27'], 'income persons');

// ---------------------------------------------------------------------------
// 3. Writing entries
eq(call({ action: 'add', opId: 'o1', date: '2026-10-28', kind: 'expense', section: 'Сметки Дружба', label: 'Ток', amount: 45.2 }).sheet, 'Октомври 2026', 'add to an existing reason');
eq(oct.value(2, 4), 45.2, 'D2 = 45.2');
call({ action: 'add', opId: 'o2', date: '2026-10-28', kind: 'expense', section: 'Сметки Дружба', label: 'Ток', amount: 4.8 });
eq([oct.raw(2, 4).f, oct.value(2, 4)], ['=45.2+4.8', 50], 'second amount on the same reason: =45.2+4.8 works in en_GB');
call({ action: 'add', opId: 'o2', date: '2026-10-28', kind: 'expense', section: 'Сметки Дружба', label: 'Ток', amount: 4.8 });
eq(oct.value(2, 4), 50, 'repeated opId ignored');
call({ action: 'add', opId: 'o3', date: '2026-10-28', kind: 'expense', section: 'Сметки Дружба', label: 'Нова сметка', amount: 10 });
eq([oct.value(6, 3), oct.value(6, 4)], ['Нова сметка', 10], 'new reason on the first free row');
call({ action: 'add', opId: 'o4', date: '2026-10-28', kind: 'expense', section: 'Пазар', amount: 30 });
call({ action: 'add', opId: 'o5', date: '2026-10-28', kind: 'expense', section: 'Пазар', amount: 12.5 });
eq([oct.value(2, 9), oct.value(3, 9)], [30, 12.5], 'Пазар appends I2, I3');
call({ action: 'add', opId: 'o6', date: '2026-10-28', kind: 'income', person: 'Ади', label: 'Заплата', amount: 1500 });
call({ action: 'add', opId: 'o7', date: '2026-10-28', kind: 'income', person: 'Ади', label: 'Наем', amount: 200 });
eq([oct.value(4, 23), oct.value(6, 22), oct.value(6, 23), oct.value(10, 23)], [1500, 'Наем', 200, 1700], 'income: salary, new source, total');
eq(balance(oct), [3, 2940.27, 1077.46, 1865.81], 'October balance after entries');

['a', 'b', 'c'].forEach((x, i) => call({ action: 'add', opId: 'i' + i, date: '2026-10-28', kind: 'income', person: 'Иво', label: 'Extra ' + x, amount: 1 }));
eq([oct.value(10, 24), oct.value(11, 24), oct.value(11, 25)], ['Extra c', 'Общо Иво', 1243.27], 'income block grows: total moves to row 11');
eq(oct.value(11, 23), 1700, 'Ади total moved too');
eq(AB(oct, 3), 2943.27, 'Приходи follows the moved totals');

// ---------------------------------------------------------------------------
// 4. Editing
r = call({ action: 'load', today: '2026-10-28' });
const pazar = r.month.sections.find(s => s.name === 'Пазар');
eq(call({ action: 'edit', opId: 'e1', sheet: 'Октомври 2026', kind: 'expense', section: 'Пазар', row: pazar.items[0].row, label: '', oldAmount: 30, amount: 33 }).ok, true, 'edit an amount');
eq(oct.value(2, 9), 33, 'I2 = 33');
eq(call({ action: 'edit', opId: 'e2', sheet: 'Октомври 2026', kind: 'expense', section: 'Пазар', row: 2, label: '', oldAmount: 33, amount: null }).ok, true, 'remove an amount-only entry');
eq([oct.value(2, 9), oct.value(3, 9)], [12.5, ''], 'the Пазар list closes the gap');
eq(call({ action: 'edit', opId: 'e3', sheet: 'Октомври 2026', kind: 'expense', section: 'Сметки Дружба', row: 2, label: 'Вода', oldAmount: 50, amount: 1 }).error, 'The sheet was changed meanwhile. Refresh and try again.', 'stale edit refused');

// ---------------------------------------------------------------------------
// 5. New month
call({ action: 'add', opId: 'n1', date: '2026-11-02', kind: 'expense', section: 'Кола', label: 'Гориво', amount: 80 });
const nov = ss.getSheetByName('Ноември 2026');
eq(!!nov, true, 'November tab created');
eq(ss.getSheets().map(s => s.name), ['Октомври 2026', 'Ноември 2026'], 'tab order');
eq([nov.value(2, 3), nov.value(2, 4), nov.value(6, 3)], ['Ток', '', 'Нова сметка'], 'reasons copied, amounts cleared');
eq([nov.value(2, 9), nov.value(2, 20)], ['', 974.96], 'Пазар cleared, Кредит carried');
eq([nov.value(4, 24), nov.value(4, 25), nov.value(11, 25)], ['Заплата', '', 0], 'income sources kept, amounts cleared');
eq(nov.raw(2, 28).f, "='Октомври 2026'!AB5", 'previous leftover linked to October');
const octLeft = AB(oct, 5);
eq(balance(nov), [octLeft, 0, 1054.96, round(octLeft - 1054.96)], 'November balance');

// ---------------------------------------------------------------------------
// 6. New year: new file, English (UK) from the start
call({ action: 'add', opId: 'd1', date: '2026-12-05', kind: 'expense', section: 'Пазар', amount: 20 });
call({ action: 'add', opId: 'j1', date: '2027-01-03', kind: 'income', person: 'Иво', label: 'Заплата', amount: 1200.5 });
const f27 = M.files.find(f => f.name === 'Бюджет / Budget 2027');
eq(!!f27, true, '2027 file created in the folder');
eq(f27.ss.getSpreadsheetLocale(), 'en_GB', '2027 file uses English (UK)');
eq(f27.ss.getSheets().map(s => s.name), ['Януари 2027'], '2027 file has only Януари 2027');
const jan = f27.ss.getSheetByName('Януари 2027'), dec = ss.getSheetByName('Декември 2026');
eq(AB(jan, 2), AB(dec, 5), 'January carries the December leftover');
eq(typeof AB(jan, 5), 'number', 'January leftover calculates');
call({ action: 'add', opId: 'd2', date: '2026-12-06', kind: 'expense', section: 'Пазар', amount: 10 });
eq(AB(jan, 2), AB(dec, 5), 'January carry-over refreshed after a December change');

// ---------------------------------------------------------------------------
// 7. Sync, cache and invalidation
let s1 = call({ action: 'sync', today: '2027-02-02' });
eq([s1.ok, s1.current, Object.keys(s1.data)], [true, 'Февруари 2027', ['Октомври 2026', 'Ноември 2026', 'Декември 2026', 'Януари 2027', 'Февруари 2027']], 'sync sends all recent months');
eq(s1.data['Ноември 2026'].balance.previous, AB(oct, 5), 'balance chain in sync data');
M.counters.reads = 0;
let s2 = call({ action: 'sync', today: '2027-02-02' });
eq(M.counters.reads, 1, 'second sync reads only the current month');
eq(JSON.stringify(s2.data), JSON.stringify(s1.data), 'cached data identical');
call({ action: 'add', opId: 'sp1', date: '2026-11-03', kind: 'expense', section: 'Пазар', amount: 7 });
M.counters.reads = 0;
let s3 = call({ action: 'sync', today: '2027-02-02' });
eq(M.counters.reads, 4, 'after a November change: November..February re-read');
eq(s3.data['Ноември 2026'].sections.find(x => x.name === 'Пазар').total, 7, 'November change visible');
eq(s3.data['Декември 2026'].balance.previous, s3.data['Ноември 2026'].balance.leftover, 'December previous follows November');
onEdit({ range: { getSheet: () => oct } });
M.counters.reads = 0;
call({ action: 'sync', today: '2027-02-02' });
eq(M.counters.reads, 5, 'manual edit of October clears October and later');
M.counters.reads = 0;
call({ action: 'sync', today: '2027-02-02', fresh: true });
eq(M.counters.reads, 5, 'fresh sync re-reads everything');
const m1 = call({ action: 'month', sheet: 'Октомври 2026' });
eq([m1.ok, m1.sheet, !!m1.data.balance], [true, 'Октомври 2026', true], 'month action');

// a tab renamed by hand
ss.getSheetByName('Декември 2026').setName('Декември 2026 стар');
eq(call({ action: 'sync', today: '2027-02-02' }).ok, true, 'renamed tab: cached sync still works');
const s5 = call({ action: 'sync', today: '2027-02-02', fresh: true });
eq([s5.ok, s5.months.indexOf('Декември 2026')], [true, -1], 'full refresh drops the renamed tab');
ss.getSheetByName('Декември 2026 стар').setName('Декември 2026');
call({ action: 'sync', today: '2027-02-02', fresh: true });
ss.getSheetByName('Декември 2026').setName('Дек X');
Object.keys(M.cache).filter(k => k.startsWith('md_')).forEach(k => delete M.cache[k]);
eval(fs.readFileSync(CODE, 'utf8')); // a new execution starts with empty memory
const s6 = call({ action: 'sync', today: '2027-02-02' });
eq([s6.ok, s6.months.indexOf('Декември 2026')], [true, -1], 'uncached renamed tab: index heals itself ' + (s6.error || ''));
ss.getSheetByName('Дек X').setName('Декември 2026');
call({ action: 'sync', today: '2027-02-02', fresh: true });

// ---------------------------------------------------------------------------
// 8. Transport
const lg = call({ action: 'load', today: '2027-02-02' });
eq([lg.ok, lg.sheet, lg.trend.length > 1], [true, 'Февруари 2027', true], 'old "load" request still works');
const viaGet = JSON.parse(doGet({ parameter: { p: JSON.stringify({ action: 'sync', today: '2027-02-02', secret: 'aabb' }) } }));
eq([viaGet.ok, viaGet.current], [true, 'Февруари 2027'], 'GET ?p= works like POST');
eq(doGet({ parameter: {} }).t, 'Budget backend is running.', 'plain GET health text');
eq(JSON.parse(doPost({})).ok, false, 'empty POST answers a JSON error');
eq(call({ action: 'sync', secret: 'bad' }).error, 'Wrong secret key', 'wrong secret rejected');

// no #ERROR! anywhere in any Баланс block
const errors = [];
M.files.forEach(f => f.ss.getSheets().forEach(sh => { for (let r = 2; r <= 20; r++) if (String(sh.value(r, 28)).startsWith('#')) errors.push(sh.name + '!AB' + r); }));
eq(errors, [], 'no errors in any Баланс block');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
