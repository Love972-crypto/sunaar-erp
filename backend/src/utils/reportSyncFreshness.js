import { shiftReportDay } from './reportSyncPlanning.js';

// Scheduling targets, not source completeness or a promise of source uptime.
export const OBSERVED_RECENT_DAYS = 3;
export const OBSERVED_RETRY_SECONDS = 300;
export const OBSERVED_HISTORY_RETRY_SECONDS = 21600;
// A small margin prevents a one-minute cron tick missing its persisted gate
// merely because the preceding tick started a few milliseconds later.
export const OBSERVED_BATCH_INTERVAL_SECONDS = 55;
export const REPORT_SYNC_FRESHNESS_TARGET_SECONDS = 600;

export const recentFromDate = today => shiftReportDay(today, -(OBSERVED_RECENT_DAYS - 1));
export const observedRetrySeconds = (date, today) => date >= recentFromDate(today) && date <= today
    ? OBSERVED_RETRY_SECONDS : OBSERVED_HISTORY_RETRY_SECONDS;
