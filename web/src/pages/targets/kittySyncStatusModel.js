const STATUS_LABELS = Object.freeze({
  success: 'Success', failed: 'Failed', error: 'Failed', running: 'Running',
  partial: 'Partial', verified: 'Verified branch',
});

/** Only fixed labels reach the screen. SQL driver text can contain private
 * server details; it is used for classification, never interpolated. */
export const kittySyncRunStatus = (run = {}) => {
  const status = String(run.status || '').toLowerCase();
  const label = STATUS_LABELS[status] || 'Unknown';
  if (status === 'success') return { label, tone: 'success', reason: '' };
  if (status === 'verified') return { label, tone: 'success', reason: 'This branch window was verified by the source.' };
  if (status === 'running') return { label, tone: 'neutral', reason: 'Source sync is running.' };
  if (status === 'partial') return { label, tone: 'warning', reason: 'Rows stored; completeness is not verified.' };
  if (status !== 'failed' && status !== 'error') return { label, tone: 'neutral', reason: 'Sync details are not available.' };
  const error = String(run.error || '');
  let reason = 'Sync failed. Check Report Sync Health for details.';
  if (/SOURCE_REPORT_INCOMPLETE|source report.*incomplete|empty source report/i.test(error))
    reason = /login|network/i.test(error)
      ? 'Source login or network failed. Saved data kept; retry pending.'
      : 'Source incomplete. Saved data kept; retry pending.';
  else if (/REPORT_LEGACY_PUBLICATION_DISABLED|REPORT_SCOPE_PROTECTED/i.test(error))
    reason = 'Protected data is managed by verified sync. Check Report Sync Health.';
  else if (/KITTY_PERIOD_CONFIG_INVALID|configuration.*invalid/i.test(error))
    reason = 'Sync settings need review. Ask an admin to check them.';
  else if (/ETIMEOUT|ETIMEDOUT|ESOCKET|ECONN|login.*(?:timeout|failed)|network.*(?:error|failure)/i.test(error))
    reason = 'Source unavailable. Ask IT to check connectivity; retry pending.';
  else if (String(run.month_key || '').endsWith('#cycle'))
    reason = 'Some windows failed. Saved data kept; retry pending.';
  return { label, tone: 'danger', reason };
};

/** A bounded recent history cannot prove that no successful sync exists.
 * Prefer the selected month's independent lookup, with an honest fallback
 * during a backend/frontend rolling deployment. */
export const kittyMonthSyncSummary = (status, month) => {
  if (!status) return { lastSync: null, missing: 'Loading' };
  const exact = status.monthStatus;
  if (exact?.month === month && exact.lastSuccessfulSync === null)
    return { lastSync: null, missing: 'No full-month sync recorded' };
  if (exact?.month === month && exact.lastSuccessfulSync?.month_key === month)
    return { lastSync: exact.lastSuccessfulSync, missing: null };
  const lastSync = (Array.isArray(status.syncLog) ? status.syncLog : []).find((run) =>
    run.month_key === month && run.status === 'success' && (!run.sync_kind || run.sync_kind === 'month')) || null;
  return { lastSync, missing: lastSync ? null : 'Not recorded in recent history' };
};
