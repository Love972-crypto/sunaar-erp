import { getReportSyncHealth } from '../services/reportSyncHealth.service.js';
import { getSyncControlStatus } from '../services/reportSyncJobs.service.js';
import { shiftReportDay } from '../utils/reportSyncPlanning.js';
import { sendError } from '../utils/httpError.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';
import { loadReportSourceConfiguration } from '../utils/reportSourceConfig.js';
import { getReportSyncAlertConfiguration, getReportSyncAlertDeliveryStatus } from '../services/reportSyncAlerts.service.js';

/** Both route mounts require authentication and admin role. This is an
 * aggregate diagnostic, never an alternate public health or sync trigger. */
export const reportSyncHealth = async (req, res) => {
    try {
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        const to = today;
        const range = req.query.from == null && req.query.to == null
            ? { from: shiftReportDay(to, -29), to }
            : { from: req.query.from, to: req.query.to };
        const health = await getReportSyncHealth(range);
        let control;
        try { control = { configured: true, ...(await getSyncControlStatus()) }; }
        catch (error) {
            if (error.code !== '42P01') throw error;
            control = { configured: false, rows: [] };
        }
        const authoritativeMode=verifiedReportPublicationEnabled();
        let authoritativeConfigured=false;
        try{loadReportSourceConfiguration();authoritativeConfigured=true;}catch{/* Configuration diagnostics do not reveal secret fields. */}
        const verifiedWorkerEnabled=authoritativeMode&&process.env.DISABLE_CRONS!=='1';
        const observedRecoveryEnabled=!authoritativeMode&&process.env.DISABLE_CRONS!=='1'&&process.env.DISABLE_OBSERVED_REPORT_RECOVERY!=='1';
        let deliveryStatus;
        try { deliveryStatus = await getReportSyncAlertDeliveryStatus(); }
        catch { deliveryStatus = { state: 'unavailable', pending: null, failed: null, delivered: null, lastDeliveredAt: null, oldestPendingAt: null }; }
        res.json({ ...health, control, alerts: {
            ...getReportSyncAlertConfiguration(), schedulerEnabled: process.env.DISABLE_CRONS !== '1', deliveryStatus,
        }, sourceAdapter: {
            state:authoritativeMode?(authoritativeConfigured?'authoritative_configured':'authoritative_configuration_missing')
                :observedRecoveryEnabled?'legacy_observed_only':'not_configured',
            livePublicationEnabled:verifiedWorkerEnabled&&authoritativeConfigured,
            verifiedPublicationEnabled:verifiedWorkerEnabled&&authoritativeConfigured,
            authoritativeConfigured,observedRecoveryEnabled,
            recoveryScope:authoritativeMode?'daily_and_kitty_month_period_snapshots':observedRecoveryEnabled?'current_and_closed_daily_windows':null,
        }, verificationState:authoritativeMode?'per_window_proof_required':'unverified',
        actionRequired:authoritativeMode?'Use each window proof and retry state to assess completeness; current windows are snapshots as of the reported time.'
            :'Source completeness and correction/deletion reconciliation still require an authoritative source interface.' });
    } catch (error) {
        sendError(res, error, 'Could not load report sync health.', '[report-sync-health]');
    }
};
