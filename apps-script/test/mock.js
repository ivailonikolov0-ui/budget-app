// Minimal in-memory Google Sheets / Drive / Apps Script mock for testing Code.gs with Node.
// Formulas are evaluated (SUM, SUMIF, + -, cell and 'Sheet'!A1 references). Like the real
// Sheets, a spreadsheet in a comma-decimal locale (e.g. bg_BG) can't read a formula that uses
// "," as an argument separator or "." as a decimal point: it evaluates to #ERROR!.
const fs = require('fs');
const path = require('path');

const colNum = s => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colStr = c => { let s = ''; while (c > 0) { const r = (c - 1) % 26; s = String.fromCharCode(65 + r) + s; c = (c - r - 1) / 26; } return s; };

let idSeq = 1;
const files = []; // {id, name, ss}
const props = {};
const cache = {};
const formats = {}; // "sheetId:r,c" → number format
const counters = { reads: 0 };

class Sheet {
  constructor(ss, name) { this.ss = ss; this.name = name; this.id = idSeq++; this.cells = {}; this.merges = []; }
  key(r, c) { return r + ',' + c; }
  raw(r, c) { return this.cells[this.key(r, c)]; }
  setRaw(r, c, x) { if (x == null) delete this.cells[this.key(r, c)]; else this.cells[this.key(r, c)] = x; }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  getSheetId() { return this.id; }
  getParent() { return this.ss; }
  getLastRow() { let m = 0; for (const k in this.cells) m = Math.max(m, +k.split(',')[0]); return m; }
  getLastColumn() { let m = 0; for (const k in this.cells) m = Math.max(m, +k.split(',')[1]); for (const g of this.merges) m = Math.max(m, g.c + g.w - 1); return m; }
  getMaxRows() { return Math.max(1000, this.getLastRow()); }
  getDataRange() { counters.reads++; return new Range(this, 1, 1, this.getLastRow(), this.getLastColumn()); }
  getRange(r, c, nr, nc) {
    if (typeof r === 'string') { const m = r.match(/^([A-Z]+)(\d+)$/); return new Range(this, +m[2], colNum(m[1]), 1, 1); }
    return new Range(this, r, c, nr || 1, nc || 1);
  }
  value(r, c, depth = 0) { const x = this.raw(r, c); if (!x) return ''; if ('f' in x) return evalF(this, x.f, depth); return x.v; }
  copyTo(ss) {
    const s = new Sheet(ss, 'Copy of ' + this.name);
    s.cells = JSON.parse(JSON.stringify(this.cells));
    s.merges = JSON.parse(JSON.stringify(this.merges));
    ss.sheets.push(s);
    return s;
  }
  autoResizeColumn() {}
}

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getRow() { return this.r; }
  getColumn() { return this.c; }
  getNumColumns() { return this.nc; }
  each(fn) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) fn(this.r + i, this.c + j, i, j); }
  getValues() { const out = []; for (let i = 0; i < this.nr; i++) { out.push([]); for (let j = 0; j < this.nc; j++) out[i].push(this.sh.value(this.r + i, this.c + j)); } return out; }
  getValue() { return this.sh.value(this.r, this.c); }
  getFormula() { const x = this.sh.raw(this.r, this.c); return x && x.f ? x.f : ''; }
  setValue(v) { this.each((r, c) => this.sh.setRaw(r, c, typeof v === 'string' && v[0] === '=' ? { f: v } : { v })); return this; }
  setValues(vs) { this.each((r, c, i, j) => { const v = vs[i][j]; this.sh.setRaw(r, c, typeof v === 'string' && v[0] === '=' ? { f: v } : { v }); }); return this; }
  setFormula(f) { this.sh.setRaw(this.r, this.c, { f }); return this; }
  clearContent() { this.each((r, c) => this.sh.setRaw(r, c, null)); return this; }
  merge() { this.sh.merges.push({ r: this.r, c: this.c, w: this.nc, h: this.nr }); return this; }
  getMergedRanges() {
    return this.sh.merges.filter(g => g.r <= this.r + this.nr - 1 && g.r + g.h - 1 >= this.r)
      .map(g => new Range(this.sh, g.r, g.c, g.h, g.w));
  }
  setFontWeight() { return this; }
  setHorizontalAlignment() { return this; }
  setNumberFormat(f) { this.each((r, c) => { formats[this.sh.id + ':' + r + ',' + c] = f; }); return this; }
  insertCells() { // shift down within columns c..c+nc-1 from row r
    const sh = this.sh, last = sh.getLastRow();
    for (let r = last; r >= this.r; r--) for (let c = this.c; c < this.c + this.nc; c++) { sh.setRaw(r + 1, c, sh.raw(r, c)); sh.setRaw(r, c, null); }
  }
  deleteCells() {
    const sh = this.sh, last = sh.getLastRow();
    for (let r = this.r; r <= last; r++) for (let c = this.c; c < this.c + this.nc; c++) sh.setRaw(r, c, sh.raw(r + 1, c) || null);
  }
}

class SS {
  constructor(name, locale) { this.name = name; this.id = 'ss' + idSeq++; this.sheets = []; this.locale = locale || 'bg'; }
  getName() { return this.name; }
  getId() { return this.id; }
  getSheets() { return this.sheets; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(this, n); this.sheets.push(s); return s; }
  setActiveSheet(s) { this.active = s; }
  moveActiveSheet(i) { this.sheets = this.sheets.filter(s => s !== this.active); this.sheets.splice(i - 1, 0, this.active); }
  getNumSheets() { return this.sheets.length; }
  deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }
  getSpreadsheetLocale() { return this.locale; }
  setSpreadsheetLocale(l) { this.locale = l; }
}

// ---- formula evaluator ----
function commaDecimalLocale(sh) { return /^(bg|de|fr|ru|es|it)/.test(sh.ss.locale); }

function evalF(sh, f, depth) {
  if (depth > 60) throw new Error('cycle');
  const body = f.replace(/^=/, '');
  if (commaDecimalLocale(sh)) {
    const outsideQuotes = body.replace(/"[^"]*"/g, '');
    if (/,/.test(outsideQuotes) || /\d\.\d/.test(outsideQuotes)) return '#ERROR!';
  }
  let s = body, pos = 0;
  const ws = () => { while (s[pos] === ' ') pos++; };
  const isNum = v => typeof v === 'number';
  function rangeVals(sheet, a, b) {
    const ma = a.match(/^([A-Z]+)(\d*)$/), mb = b.match(/^([A-Z]+)(\d*)$/);
    const r1 = ma[2] ? +ma[2] : 1, r2 = mb[2] ? +mb[2] : sheet.getLastRow();
    const out = [];
    for (let r = r1; r <= r2; r++) for (let c = colNum(ma[1]); c <= colNum(mb[1]); c++) out.push(sheet.value(r, c, depth + 1));
    return out;
  }
  function term() {
    ws();
    let m;
    if ((m = s.slice(pos).match(/^(SUMIF|SUM)\(/i))) {
      pos += m[0].length;
      const fn = m[1].toUpperCase();
      const args = []; let depthP = 0, start = pos;
      for (; pos < s.length; pos++) {
        if (s[pos] === '(') depthP++;
        if (s[pos] === ')') { if (depthP === 0) break; depthP--; }
        if (s[pos] === ',' && depthP === 0) { args.push(s.slice(start, pos)); start = pos + 1; }
      }
      args.push(s.slice(start, pos)); pos++;
      if (fn === 'SUM') {
        return args.reduce((t, a) => {
          const mm = a.trim().match(/^([A-Z]+\d*):([A-Z]+\d*)$/);
          if (mm) {
            const vals = rangeVals(sh, mm[1], mm[2]);
            if (vals.some(v => typeof v === 'string' && v.startsWith('#'))) return NaN;
            return t + vals.reduce((x, v) => x + (isNum(v) ? v : 0), 0);
          }
          return t + evalF(sh, a, depth + 1);
        }, 0);
      }
      const [cr, crit, sr] = args.map(a => a.trim());
      const c1 = cr.split(':'), s1 = sr.split(':');
      const keys = rangeVals(sh, c1[0], c1[1]), vals = rangeVals(sh, s1[0], s1[1]);
      const pre = crit.replace(/"/g, '').replace('*', '');
      return keys.reduce((t, k, i) => {
        if (!String(k).startsWith(pre)) return t;
        if (typeof vals[i] === 'string' && vals[i].startsWith('#')) return NaN;
        return t + (isNum(vals[i]) ? vals[i] : 0);
      }, 0);
    }
    if ((m = s.slice(pos).match(/^'([^']+)'!([A-Z]+)(\d+)/))) {
      pos += m[0].length;
      const other = sh.ss.getSheetByName(m[1]);
      if (!other) return NaN;
      const v = other.value(+m[3], colNum(m[2]), depth + 1);
      return isNum(v) ? v : (typeof v === 'string' && v.startsWith('#') ? NaN : 0);
    }
    if ((m = s.slice(pos).match(/^([A-Z]+)(\d+)/))) {
      pos += m[0].length;
      const v = sh.value(+m[2], colNum(m[1]), depth + 1);
      return isNum(v) ? v : (typeof v === 'string' && v.startsWith('#') ? NaN : 0);
    }
    if ((m = s.slice(pos).match(/^\d+(\.\d+)?/))) { pos += m[0].length; return +m[0]; }
    throw new Error('parse ' + s.slice(pos));
  }
  let v = term(); ws();
  while (pos < s.length) { const op = s[pos++]; const t = term(); v = op === '+' ? v + t : v - t; ws(); }
  if (Number.isNaN(v)) return '#ERROR!';
  return Math.round(v * 100) / 100;
}

// ---- Apps Script services ----
let active = null;
const folderObj = {
  getId: () => 'folder1',
  getFilesByName: n => { const l = files.filter(f => f.name === n); let i = 0; return { hasNext: () => i < l.length, next: () => fileObj(l[i++]) }; },
  getFiles: () => { let i = 0; const l = files.slice(); return { hasNext: () => i < l.length, next: () => fileObj(l[i++]) }; },
};
const fileObj = f => ({
  getId: () => f.id, getName: () => f.name, getMimeType: () => 'sheets',
  getParents: () => ({ next: () => folderObj }), moveTo: () => {},
});
function addFile(ss) { files.push({ id: ss.id, name: ss.name, ss }); }

Object.assign(global, {
  SpreadsheetApp: {
    getActiveSpreadsheet: () => active,
    flush() {},
    openById: id => files.find(f => f.id === id).ss,
    create: n => { const ss = new SS(n, 'bg'); ss.insertSheet('Лист1'); addFile(ss); return ss; },
    Dimension: { ROWS: 'ROWS' },
  },
  DriveApp: { getFileById: id => fileObj(files.find(f => f.id === id)), getFolderById: () => folderObj },
  MimeType: { GOOGLE_SHEETS: 'sheets' },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
  CacheService: {
    getScriptCache: () => ({
      get: k => cache[k] || null,
      put: (k, v) => { cache[k] = v; },
      getAll: ks => { const o = {}; ks.forEach(k => { if (k in cache) o[k] = cache[k]; }); return o; },
      putAll: o => Object.assign(cache, o),
      removeAll: ks => ks.forEach(k => delete cache[k]),
    }),
  },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: 1 }, createTextOutput: t => ({ t, setMimeType: () => t }) },
  Utilities: { getUuid: () => 'aa-bb' },
  Logger: { log: () => {} },
  ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => ({ timeBased: () => ({ onMonthDay: () => ({ atHour: () => ({ create() {} }) }) }) }) },
});

/** The user's real 2026 file: October tab, Bulgarian locale. */
function buildOctober() {
  const ss = new SS('Бюджет / Budget 2026', 'bg');
  addFile(ss);
  active = ss;
  const sh = ss.insertSheet('Октомври 2026');
  const cells = JSON.parse(fs.readFileSync(path.join(__dirname, 'october.json'), 'utf8'));
  for (const [ref, val, f] of cells) {
    const m = ref.match(/^([A-Z]+)(\d+)$/);
    sh.setRaw(+m[2], colNum(m[1]), f ? { f } : { v: isNaN(+val) || val === '' ? val : +val });
  }
  for (const ref of ['P1:Q1', 'V1:Y2', 'V3:W3', 'X3:Y3', 'A1:B1', 'C1:D1', 'E1:F1', 'G1:H1', 'J1:K1', 'L1:M1', 'N1:O1']) {
    const [a, b] = ref.split(':');
    const ma = a.match(/^([A-Z]+)(\d+)$/), mb = b.match(/^([A-Z]+)(\d+)$/);
    sh.merges.push({ r: +ma[2], c: colNum(ma[1]), w: colNum(mb[1]) - colNum(ma[1]) + 1, h: +mb[2] - +ma[2] + 1 });
  }
  return ss;
}

module.exports = { buildOctober, files, props, cache, formats, counters, colNum, colStr };
