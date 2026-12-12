/**
 * Sunaar Fine Register - CRM file
 * Columns: A Date | B Emp Code | C Emp Name | D Fine Reason | E Fine Amount | F Status
 * Setup (owner, once): Run > installTrigger
 */
var CFG = {
  sheet: 'CRM', dept: 'CRM', localMaster: false,
  code: 2, name: 3, cat: null, reason: 4, amount: 5, status: 6,
  lockTabs: ['Lists', 'Employees']
};

