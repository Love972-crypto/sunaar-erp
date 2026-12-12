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

