import test from 'node:test';
import assert from 'node:assert/strict';
import { kittyMonthSyncSummary, kittySyncRunStatus } from '../src/pages/targets/kittySyncStatusModel.js';

const month = '2026-11';
const success = { id: 1, month_key: month, status: 'success', started_at: '2026-11-01T07:50:35.293Z' };

test('selected-month success stays visible after more than fifty newer failures', () => {
  const syncLog = Array.from({ length: 50 }, (_, id) => ({ id: id + 2, month_key: month, status: 'failed' }));
  assert.equal(kittyMonthSyncSummary({ syncLog, monthStatus: { month, lastSuccessfulSync: success } }, month).lastSync, success);
});
test('only an explicit matching-month empty lookup says no full-month sync is recorded', () => {
  assert.equal(kittyMonthSyncSummary({ syncLog: [], monthStatus: { month, lastSuccessfulSync: null } }, month).missing, 'No full-month sync recorded');
  for (const monthStatus of [undefined, { month: '2026-10', lastSuccessfulSync: null }, { month }])
    assert.equal(kittyMonthSyncSummary({ syncLog: [], monthStatus }, month).missing, 'Not recorded in recent history');
});
test('legacy status response can show a matching successful month but cannot claim no older success', () => {
  assert.equal(kittyMonthSyncSummary({ syncLog: [success] }, month).lastSync, success);
  assert.equal(kittyMonthSyncSummary({ syncLog: [] }, month).missing, 'Not recorded in recent history');
});
test('day/branch verification and other-month successes never become a full-month success', () => {
  assert.equal(kittyMonthSyncSummary({ syncLog: [
    { ...success, month_key: `${month}-01` }, { ...success, month_key: '2026-10' },
    { ...success, status: 'verified' }, { ...success, sync_kind: 'day' },
  ] }, month).lastSync, null);
  assert.equal(kittyMonthSyncSummary(undefined, month).missing, 'Loading');
});
test('source failure details become fixed safe copy and are never echoed', () => {
  const result = kittySyncRunStatus({ status: 'failed', error: 'SOURCE_REPORT_INCOMPLETE: source report is incomplete login failed password=private-fixture-token server=private-host' });
  assert.deepEqual(result, { label: 'Failed', tone: 'danger', reason: 'Source login or network failed. Saved data kept; retry pending.' });
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(kittySyncRunStatus({ status: 'failed', error: 'SOURCE_REPORT_INCOMPLETE: empty source report' }).reason,
    'Source incomplete. Saved data kept; retry pending.');
});
test('cycle, connectivity, configuration and unknown failures retain distinct fixed reasons', () => {
  assert.match(kittySyncRunStatus({ status: 'failed', month_key: `${month}-02#cycle` }).reason, /^Some windows failed/);
  assert.match(kittySyncRunStatus({ status: 'failed', error: 'ETIMEOUT private-host' }).reason, /^Source unavailable/);
  assert.match(kittySyncRunStatus({ status: 'failed', error: 'KITTY_PERIOD_CONFIG_INVALID' }).reason, /^Sync settings need review/);
  assert.match(kittySyncRunStatus({ status: 'failed', error: 'REPORT_LEGACY_PUBLICATION_DISABLED' }).reason, /^Protected data/);
  assert.equal(kittySyncRunStatus({ status: 'failed', error: 'private-host arbitrary SQL' }).reason, 'Sync failed. Check Report Sync Health for details.');
});
test('partial observations remain explicitly unverified, and unknown status text is not printed', () => {
  assert.deepEqual(kittySyncRunStatus({ status: 'partial' }), { label: 'Partial', tone: 'warning', reason: 'Rows stored; completeness is not verified.' });
  assert.equal(kittySyncRunStatus({ status: 'private-status' }).label, 'Unknown');
  assert.equal(kittySyncRunStatus({ status: 'verified' }).label, 'Verified branch');
  assert.equal(kittySyncRunStatus({ status: 'success' }).tone, 'success');
  assert.equal(kittySyncRunStatus({ status: 'running' }).tone, 'neutral');
});
