/**
 * Sunaar Fine Register - CCTV file
 * Columns: A Date | B Emp Code | C Emp Name | D Category | E Fine Reason | F Fine Amount | G Status
 * Setup (owner, once): Run > installTrigger
 */
var CFG = {
  sheet: 'CCTV', dept: 'CCTV', localMaster: false,
  code: 2, name: 3, cat: 4, reason: 5, amount: 6, status: 7,
  lockTabs: ['Fine List', 'Employees']
};

// Category -> Fine Reason dropdown; picking a reason first fills its category
function categoryLogic_(sh, row, edited, ctx, v) {
  var C = CFG, cat = v[C.cat - 1], res = v[C.reason - 1];
  if (edited(C.reason) && res && !cat && ctx.catOf[res]) {
    cat = ctx.catOf[res];
    v[C.cat - 1] = cat;
    sh.getRange(row, C.cat).setValue(cat);
  }
  if (edited(C.cat)) {
    var list = ctx.list.filter(function (x) { return !cat || x[0] === cat; })
      .map(function (x) { return x[1]; });
    var rc = sh.getRange(row, C.reason);
    rc.setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(list, true).setAllowInvalid(false).build());
    if (res && list.indexOf(res) < 0) { rc.clearContent(); v[C.reason - 1] = ''; }
  }
}

// ---------------------------------------------------------------------------
// Shared engine (same in every file). Runs from an INSTALLABLE edit trigger
// created by installTrigger(), so it runs as the owner (sunaarmis@gmail.com):
//  - Emp Name fills from the Employees tab, Date fills automatically
//  - When a row is complete (Code, Name, Reason, Amount) it is copied ONCE to
//    the Master tab of "Sunaar Fine - Master (MD)" and the row is locked so
//    only the owner can edit it. Deleting the fine later never touches Master.
// ---------------------------------------------------------------------------
var MASTER_ID = '1AkhnW0fq-IBN4eLccTLyWaBZP9WuDr4lTkxFmTzlatA';
var LOCKED = '🔒 Locked';

/** Run once from the editor (Run > installTrigger). Safe to run again. */
function installTrigger() {
  var ss = SpreadsheetApp.getActive();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'fineEdit') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('fineEdit').forSpreadsheet(ss).onEdit().create();
  if (CFG.localMaster) setupMaster_(ss);
  else SpreadsheetApp.openById(MASTER_ID).getName(); // checks access to the Master file
  setupSheet_(ss);
  scanAll();
}

/** Re-checks every row (posts and locks any complete row not yet locked). */
function scanAll() {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(CFG.sheet);
  var last = sh.getLastRow();
  if (last < 2) return;
  var ctx = context_(ss);
  var vals = sh.getRange(2, 1, last - 1, CFG.status).getValues();
  for (var i = 0; i < vals.length; i++) processRow_(ss, sh, i + 2, 0, 0, ctx, vals[i]);
}

function fineEdit(e) {
  if (!e || !e.range) return;
  var r = e.range, sh = r.getSheet();
  if (sh.getName() !== CFG.sheet || r.getLastRow() < 2 || r.getColumn() > CFG.status) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return;
  try {
    var ss = e.source, c1 = r.getColumn(), c2 = r.getLastColumn();
    var first = Math.max(2, r.getRow()), n = r.getLastRow() - first + 1;
    var vals = sh.getRange(first, 1, n, CFG.status).getValues();
    var ctx = context_(ss);
    for (var i = 0; i < n; i++) processRow_(ss, sh, first + i, c1, c2, ctx, vals[i]);
  } finally {
    lock.releaseLock();
  }
}

function processRow_(ss, sh, row, c1, c2, ctx, v) {
  var C = CFG;
  var edited = function (col) { return c1 <= col && c2 >= col; };
  if (v[C.status - 1] === LOCKED) return;

  var code = String(v[C.code - 1]).trim();
  if (edited(C.code) && code && ctx.emp[code]) {
    v[C.name - 1] = ctx.emp[code];
    sh.getRange(row, C.name).setValue(ctx.emp[code]);
  }
  if (C.cat) categoryLogic_(sh, row, edited, ctx, v);

  var keyCols = [C.code, C.name, C.reason, C.cat ? C.cat : C.amount];
  var has = keyCols.some(function (c) { return String(v[c - 1]).trim() !== ''; });
  if (!has) { // row emptied -> clear auto date and status
    if (v[0] !== '' && c1 > 1) sh.getRange(row, 1).clearContent();
    if (v[C.status - 1] !== '') sh.getRange(row, C.status).clearContent();
    return;
  }
  if (v[0] === '') { v[0] = new Date(); sh.getRange(row, 1).setValue(v[0]); }

  var name = String(v[C.name - 1]).trim(), reason = String(v[C.reason - 1]).trim();
  var amount = C.cat ? Number(ctx.amt[reason] || 0)
                     : Number(String(v[C.amount - 1]).replace(/[^\d.]/g, '')) || 0;
  var miss = [];
  if (!code) miss.push('Emp Code');
  if (!name) miss.push('Emp Name');
  if (!reason) miss.push('Fine Reason');
  if (!(amount > 0)) miss.push('Fine Amount');
  var statusCell = sh.getRange(row, C.status);
  if (miss.length) { statusCell.setValue('⏳ Pending: ' + miss.join(', ')); return; }

  // ---- complete: copy to Master once, then lock the row ----
  var tz = ss.getSpreadsheetTimeZone(), now = new Date();
  var d = v[0] instanceof Date ? v[0] : now;
  var id = C.dept + '-' + Utilities.formatDate(now, tz, 'yyMMdd-HHmmss') + '-R' + row;
  var month = Utilities.formatDate(d, tz, 'yyyy-MM');
  try {
    var m = masterSheet_(ss, ctx);
    m.appendRow([C.dept, d, code, name, reason, amount, month, id, now]);
    var hit = m.getRange('H:H').createTextFinder(id).matchEntireCell(true).findNext();
    if (hit) { // keep code / month as plain text
      var rr = hit.getRow();
      m.getRange(rr, 3).setNumberFormat('@').setValue(code);
      m.getRange(rr, 7).setNumberFormat('@').setValue(month);
      m.getRange(rr, 2).setNumberFormat('dd-mmm-yyyy');
      m.getRange(rr, 9).setNumberFormat('dd-mmm-yyyy hh:mm');
    }
  } catch (err) {
    statusCell.setValue('⚠ Not saved to Master: ' + err.message);
    return;
  }
  if (C.cat) sh.getRange(row, C.amount).setValue(amount); // freeze amount
  statusCell.setValue(LOCKED);
  try { protectRow_(sh, row); } catch (err2) { console.error('protect row ' + row + ': ' + err2); }
}

function masterSheet_(ss, ctx) {
  if (!ctx.master) {
    var book = CFG.localMaster ? ss : SpreadsheetApp.openById(MASTER_ID);
    ctx.master = book.getSheetByName('Master');
  }
  return ctx.master;
}

function context_(ss) {
  var ctx = { emp: {}, list: [], amt: {}, catOf: {} };
  var es = ss.getSheetByName('Employees');
  if (es && es.getLastRow() > 1) {
    es.getRange(2, 1, es.getLastRow() - 1, 2).getValues().forEach(function (x) {
      var k = String(x[0]).trim();
      if (k && x[1]) ctx.emp[k] = x[1];
    });
  }
  if (CFG.cat) {
    var fl = ss.getSheetByName('Fine List');
    fl.getRange(2, 1, Math.max(fl.getLastRow() - 1, 1), 3).getValues().forEach(function (x) {
      if (!x[0] || !x[1]) return;
      ctx.list.push(x);
      ctx.amt[x[1]] = x[2];
      ctx.catOf[x[1]] = x[0];
    });
  }
  return ctx;
}

// ---- protection helpers -------------------------------------------------
function restrict_(p) {
  var me = Session.getEffectiveUser();
  p.addEditor(me);
  var others = p.getEditors().filter(function (u) { return u.getEmail() !== me.getEmail(); });
  if (others.length) p.removeEditors(others);
  if (p.canDomainEdit()) p.setDomainEdit(false);
  return p;
}

// Locked rows that sit together from row 2 share ONE protection (FINE_LOCK_BLOCK);
// a row locked out of order gets its own (FINE_LOCK_ROW) until the gap fills.
function protectRow_(sh, row) {
  var w = CFG.status;
  var prots = sh.getProtections(SpreadsheetApp.ProtectionType.RANGE);
  var block = null;
  prots.forEach(function (p) { if (p.getDescription() === 'FINE_LOCK_BLOCK') block = p; });
  var end = block ? block.getRange().getLastRow() : 1;
  if (row <= end) return;
  if (row === end + 1) {
    var newEnd = row;
    if (row < sh.getMaxRows()) {
      var st = sh.getRange(row + 1, w, sh.getMaxRows() - row, 1).getValues();
      for (var i = 0; i < st.length && st[i][0] === LOCKED; i++) newEnd++;
    }
    var rng = sh.getRange(2, 1, newEnd - 1, w);
    if (block) block.setRange(rng);
    else restrict_(rng.protect().setDescription('FINE_LOCK_BLOCK'));
    prots.forEach(function (p) {
      if (p.getDescription() === 'FINE_LOCK_ROW' && p.getRange().getRow() <= newEnd) p.remove();
    });
  } else {
    restrict_(sh.getRange(row, 1, 1, w).protect().setDescription('FINE_LOCK_ROW'));
  }
}

function setupSheet_(ss) {
  var sh = ss.getSheetByName(CFG.sheet), w = CFG.status;
  if (sh.getRange(1, w).getValue() !== 'Status') {
    sh.getRange(1, w - 1).copyTo(sh.getRange(1, w), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    sh.getRange(1, w).setValue('Status');
    sh.setColumnWidth(w, 260);
    sh.getRange(2, w, sh.getMaxRows() - 1, 1).clearDataValidations().setFontColor('#555555');
  }
  ss.getProtections(SpreadsheetApp.ProtectionType.RANGE).concat(
    ss.getProtections(SpreadsheetApp.ProtectionType.SHEET)).forEach(function (p) {
    var d = p.getDescription() || '';
    if (d === 'FINE_HEADER' || d === 'FINE_STATUS' || d.indexOf('FINE_TAB') === 0) p.remove();
  });
  restrict_(sh.getRange(1, 1, 1, w).protect().setDescription('FINE_HEADER'));
  restrict_(sh.getRange(2, w, sh.getMaxRows() - 1, 1).protect().setDescription('FINE_STATUS'));
  CFG.lockTabs.forEach(function (n) {
    var t = ss.getSheetByName(n);
    if (t) restrict_(t.protect().setDescription('FINE_TAB ' + n));
  });
}

function setupMaster_(ss) {
  var m = ss.getSheetByName('Master');
  if (m.getRange('A2').getFormula()) m.getRange('A2:I').clearContent(); // live formula -> permanent log
  if (m.getRange('H1').getValue() !== 'Fine ID') {
    m.getRange('G1').copyTo(m.getRange('H1:I1'), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    m.getRange('H1:I1').setValues([['Fine ID', 'Logged At']]);
    m.setColumnWidth(8, 190);
    m.setColumnWidth(9, 150);
  }
  m.getRange('B2:B').setNumberFormat('dd-mmm-yyyy');
  m.getRange('C2:C').setNumberFormat('@');
  m.getRange('G2:G').setNumberFormat('@');
  m.getRange('I2:I').setNumberFormat('dd-mmm-yyyy hh:mm');
}
