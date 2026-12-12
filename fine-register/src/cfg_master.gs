/**
 * Sunaar Fine Register - Master (MD) file
 * MD tab columns: A Date | B Emp Code | C Emp Name | D Fine Reason | E Fine Amount | F Status
 * Master tab is a permanent log written by the scripts of all three files.
 * Setup (owner, once): Run > installTrigger
 */
var CFG = {
  sheet: 'MD', dept: 'MD', localMaster: true,
  code: 2, name: 3, cat: null, reason: 4, amount: 5, status: 6,
  lockTabs: ['Master', 'Summary', 'Employees']
};

