import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { accessLogFormat, safeAccessRoute } from './src/middleware/requestLogging.js';
import compression from 'compression';
import { apiErrorHandler } from './src/utils/httpError.js';
import { logInternalError } from './src/utils/httpError.js';

import authRoutes    from './src/routes/auth.routes.js';
import reportsRoutes from './src/routes/reports.routes.js';
import stockRoutes   from './src/routes/stock.routes.js';
import ledgerRoutes  from './src/routes/ledger.routes.js';
import orgRoutes     from './src/routes/org.routes.js';
import salesRoutes   from './src/routes/sales.routes.js';
import paymentsRoutes from './src/routes/payments.routes.js';
import crmRoutes     from './src/routes/crm.routes.js';
import occasionNotifications from './src/routes/occasionNotifications.routes.js';
import receptionVisitsRoutes from './src/routes/receptionVisits.routes.js';
import customerReferenceRoutes from './src/routes/customerReference.routes.js';
import googleReviewsRoutes from './src/routes/googleReviews.routes.js';
import targetsRoutes from './src/routes/targets.routes.js';
import collectionsRoutes from './src/routes/collections.routes.js';
import kittyRoutes   from './src/routes/kitty.routes.js';
import advanceOrdersRoutes from './src/routes/advanceOrders.routes.js';
import vendorRoutes  from './src/routes/vendor.routes.js';
import { vendorSelfRouter, vendorProductReviewRouter } from './src/routes/vendorProduct.routes.js';
import { managerOrdersRouter, vendorOrdersRouter }     from './src/routes/vendorOrder.routes.js';
import realtimeRoutes from './src/routes/realtime.routes.js';
import floorRoutes from './src/routes/floor.routes.js';
import masterRoutes   from './src/routes/master.routes.js';
import photoRoutes, { createLegacyUploadsRouter } from './src/routes/photo.routes.js';
import trainingRoutes from './src/routes/training.routes.js';
import whatsappAdminRoutes from './src/routes/whatsappAdmin.routes.js';
import whatsappWebhookRoutes from './src/routes/whatsappWebhook.routes.js';
import { startStockCron }        from './src/cron/stockDaily.js';
import { startStockHealingCron } from './src/cron/stockHealing.js';
import { startBranchRelinkCron } from './src/cron/branchRelinkDaily.js';
import { startSalesCron }        from './src/cron/salesDaily.js';
import { startSalesHealingCron } from './src/cron/salesHealing.js';
import { startPaymentsCron }        from './src/cron/paymentsDaily.js';
import { startPaymentsHealingCron } from './src/cron/paymentsHealing.js';
import { startCrmCron }              from './src/cron/crmDaily.js';
import { startCrmHealingCron }       from './src/cron/crmHealing.js';
import { startFloorNpLeadWorker } from './src/cron/floorNpLeadDelivery.js';
import { startLedgerCron }           from './src/cron/ledgerDaily.js';
import { startLedgerHealingCron }    from './src/cron/ledgerHealing.js';
import { startCollectionsCron }        from './src/cron/collectionsDaily.js';
import { startCollectionsHealingCron } from './src/cron/collectionsHealing.js';
import { startKittyCron }        from './src/cron/kittyDaily.js';
import { startKittyHealingCron } from './src/cron/kittyHealing.js';
import { startReportSyncControlCron, stopReportSyncControlCron } from './src/cron/reportSyncControl.js';
import { startObservedReportRecoveryCron, stopObservedReportRecoveryCron } from './src/cron/observedReportRecovery.js';
import { startVerifiedReportSyncCron, stopVerifiedReportSyncCron } from './src/cron/verifiedReportSync.js';
import { startReportSyncAlertsCron, stopReportSyncAlertsCron } from './src/cron/reportSyncAlerts.js';
import { verifiedReportPublicationEnabled } from './src/utils/reportPublicationMode.js';
import { startSchemeCallingCron } from './src/cron/schemeCalling.js';
import { startSchemeCallingHealingCron } from './src/cron/schemeCallingHealing.js';
import { startAdvanceOrdersCron } from './src/cron/advanceOrdersDaily.js';
import { startFulfilmentRemindersCron } from './src/cron/fulfilmentReminders.js';
import { startTrainingSessionCleanupCron } from './src/cron/trainingSessionCleanup.js';
import { pool as pgPool }        from './src/config/db.js';
// DISABLED 2026-05-26: drafts now persist until vendor acts (new approval workflow).
// import { startVendorDraftCleanupCron } from './src/cron/vendorDraftCleanup.js';

/* ─── Boot-time secret validation ──────────────────────────────────────
 * Refuse to start if JWT_SECRET is missing, too short, or still the
 * .env.example placeholder. A weak/placeholder secret means anyone with
 * the source can forge tokens. */
const SECRET_PLACEHOLDERS = new Set([
    'change-this-to-a-long-random-string',
    'changeme', 'secret', 'your-secret-here',
]);
{
    const s = process.env.JWT_SECRET;
    if (!s || s.length < 32 || SECRET_PLACEHOLDERS.has(s.trim().toLowerCase())) {
        console.error('\n  ✗ JWT_SECRET is missing, too short (< 32 chars), or still the example placeholder.');
        console.error('    Set a strong random secret in .env before booting.\n');
        process.exit(1);
    }
}

const app = express();

app.set('trust proxy', 1);
app.use(helmet());
app.use(compression({ threshold: 1024 }));   // gzip JSON > 1 KB

// CORS — in dev, allow any localhost/127.0.0.1 port (Vite may pick 5173, 5174 …).
// In prod, restrict to the explicit comma-separated list in CORS_ORIGIN.
const isDev      = process.env.NODE_ENV !== 'production';
const allowList  = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
const localhostRe = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
app.use(cors({
    origin(origin, cb) {
        if (!origin)                          return cb(null, true);   // curl, native apps
        if (isDev && localhostRe.test(origin)) return cb(null, true);
        if (allowList.includes(origin))        return cb(null, true);
        /* Reject cleanly (browser sees a CORS denial) instead of throwing —
         * throwing turns into a 500 with a stack trace exposed to clients. */
        return cb(null, false);
    },
    credentials: true,
    exposedHeaders: ['Accept-Ranges', 'Content-Length', 'Content-Range'],
}));
/* Meta signs the exact webhook bytes. Mount this public endpoint before the
   JSON parser and access logger so signature verification receives the raw
   body and the verification token in GET query params is never persisted. */
app.use('/api/integrations/whatsapp/webhook', whatsappWebhookRoutes);
app.use(express.json({ limit: '1mb' }));
morgan.token('safe-route', safeAccessRoute);
app.use(morgan(accessLogFormat, {
    // The native video player carries a short-lived bearer ticket in this
    // path. Never persist it in application access logs.
    skip: (req) => String(req.originalUrl || req.url || '').startsWith('/api/training/media/'),
}));

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Sunaar ERP API' }));

/* Legacy on-disk vendor photos (vendor-products/<vendor>/<product>/img-n.webp).
   Since U244 a request needs a valid signed photo link (?exp=&sig=), and even
   then the product must be approved or ordered; every other path under
   UPLOAD_ROOT is 404 (see createLegacyUploadsRouter).

   When UPLOAD_FALLBACK_URL is set (local dev pointing at production), a
   permitted photo missing on local disk is 302-redirected to
   <UPLOAD_FALLBACK_URL>/uploads/<path>. Leave the env unset in production —
   production has its own files. */
const UPLOAD_FALLBACK_URL = (process.env.UPLOAD_FALLBACK_URL || '').trim().replace(/\/+$/, '');
const legacyUploads = createLegacyUploadsRouter({ fallbackUrl: UPLOAD_FALLBACK_URL });

/* Serve uploads under /api too, so production deployments that already
   proxy /api to Node do not need a separate nginx /uploads rule. */
app.use('/api/uploads', legacyUploads);

app.use('/api/auth',    authRoutes);
app.use('/api/reports', reportsRoutes);
/* /daily-ledger MUST be mounted BEFORE /api/stock — Express resolves
   mounts in order, and the parent /api/stock router doesn't carry the
   ledger paths, so /api/stock/daily-ledger would otherwise 404. */
app.use('/api/stock/daily-ledger', ledgerRoutes);
app.use('/api/stock',   stockRoutes);
app.use('/api/org',     orgRoutes);
app.use('/api/sales',   salesRoutes);
app.use('/api/payments', paymentsRoutes);
/* Reception register imports (W11-01) MUST be mounted BEFORE /api/crm:
   Express resolves mounts in order, and the /api/crm router authenticates
   every request before finding it has no /visits route. */
app.use('/api', occasionNotifications);
app.use('/api/crm/visits', receptionVisitsRoutes);
app.use('/api/crm',     crmRoutes);
app.use('/api/integrations/whatsapp', whatsappAdminRoutes);
app.use('/api/customer-references', customerReferenceRoutes);
app.use('/api/google-reviews', googleReviewsRoutes);
app.use('/api/targets', targetsRoutes);
app.use('/api/collections', collectionsRoutes);
app.use('/api/kitty',       kittyRoutes);
app.use('/api/advance-orders', advanceOrdersRoutes);
app.use('/api/training',       trainingRoutes);
/* More-specific paths must be mounted BEFORE the catch-all /api/vendors
   router — Express resolves in mount order. Otherwise `/api/vendors/products`
   would be swallowed by the `/api/vendors/:id` GET route in vendorRoutes. */
app.use('/api/master',           masterRoutes);
/* Vendor product photo BYTEA serve — pull image bytes from
   vendors.product_photos.file_data. Since U244 (owner decision OQ-17) it needs
   a valid signed photo link, and even then only for an approved or ordered
   product; other statuses are served by the signed-in
   /api/vendors/products/photos/:id and /api/vendor/products/photos/:id. */
app.use('/api/photos',           photoRoutes);
app.use('/api/vendors/products', vendorProductReviewRouter);
app.use('/api/vendors/orders',   managerOrdersRouter);
app.use('/api/vendors',          vendorRoutes);
app.use('/api/vendor/products',  vendorSelfRouter);
app.use('/api/vendor/orders',    vendorOrdersRouter);

/* Server-Sent Events stream for live UI updates (vendor approval flow,
   order status pushes, etc.). Auth via Bearer header or a 60s ticket from
   POST /api/events/ticket; the legacy ?token= query parameter works only
   while ALLOW_SSE_QUERY_TOKEN=1 and is removed next release. */
app.use('/api/floor', floorRoutes);
app.use('/api/events', realtimeRoutes);

/* Static serve for uploaded vendor product photos, for local dev and the APK
   pointing at localhost. Same signed-link and status gate, and the same
   fallback chain, as /api/uploads. An nginx /uploads passthrough in front of
   Node would bypass both, so production must proxy /uploads to Node rather
   than serve it from disk. */
app.use('/uploads', legacyUploads);

// 404
app.use((req, res) => res.status(404).json({ message: 'Route not found.' }));

// Error handler — upload limits keep their specific copy; transient DB
// network errors return 503 so the client can retry; every other error
// shows its message only when it carries a deliberate 4xx status, and is
// otherwise answered with 'Internal server error.' and logged as tag + code
// (never the SQL / provider text). See src/utils/httpError.js.
app.use(apiErrorHandler);

const PORT = Number(process.env.PORT || 5000);
let devDuplicateKeepAlive = null;

/* Allow long-running SP reports (up to 10 minutes) but cap per-request
 * time to prevent slow-loris exhaustion of the small PG/MSSQL pools. */
const server = http.createServer(app);
server.requestTimeout   = 11 * 60 * 1000;   // 11 min — covers the 10-min report cap with headroom
server.headersTimeout   = 605 * 1000;
server.keepAliveTimeout = 600 * 1000;
server.setTimeout(11 * 60 * 1000);

const existingApiIsHealthy = (port) => new Promise((resolve) => {
    const req = http.get({
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        timeout: 1000,
    }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
            body += chunk;
            if (body.length > 4096) req.destroy();
        });
        res.on('end', () => {
            if (res.statusCode !== 200) return resolve(false);
            try {
                const payload = JSON.parse(body);
                return resolve(payload?.status === 'ok' && payload?.service === 'Sunaar ERP API');
            } catch {
                return resolve(false);
            }
        });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
});

const CRON_LOCK_KEY_A = 731917;
const CRON_LOCK_KEY_B = 20260614;
let cronLeaderClient = null;

const acquireCronLeaderLock = async () => {
    if (process.env.DISABLE_CRON_LEADER_LOCK === '1') return true;

    cronLeaderClient = await pgPool.connect();
    const { rows } = await cronLeaderClient.query(
        'SELECT pg_try_advisory_lock($1, $2) AS locked',
        [CRON_LOCK_KEY_A, CRON_LOCK_KEY_B],
    );

    if (rows[0]?.locked) {
        console.log('Cron leader lock acquired for this API process.');
        return true;
    }

    cronLeaderClient.release();
    cronLeaderClient = null;
    return false;
};

const releaseCronLeaderLock = async () => {
    if (!cronLeaderClient) return;
    try {
        await cronLeaderClient.query(
            'SELECT pg_advisory_unlock($1, $2)',
            [CRON_LOCK_KEY_A, CRON_LOCK_KEY_B],
        );
    } catch {
        /* Connection close also releases the advisory lock. */
    } finally {
        cronLeaderClient.release();
        cronLeaderClient = null;
    }
};

let stopFloorNpLeadWorker;
const startBackgroundJobs = async () => {
    if (process.env.DISABLE_CRONS === '1') {
        console.log('Crons disabled for this process (DISABLE_CRONS=1).');
        return;
    }

    // Discovery owns a short, per-cycle database lock and is safe on every
    // replica. It must not depend on the legacy startup-only cron leadership.
    // Shadow control records never run a source query or publish business data.
    if (!verifiedReportPublicationEnabled()) startReportSyncControlCron();
    startObservedReportRecoveryCron();
    startVerifiedReportSyncCron();
    startReportSyncAlertsCron();
    stopFloorNpLeadWorker = startFloorNpLeadWorker(pgPool);

    let ownsCronLock = false;
    try {
        ownsCronLock = await acquireCronLeaderLock();
    } catch (err) {
        /* Tag + code only: the driver message can carry connection details. */
        logInternalError('Crons not started: could not acquire cron leader lock.', err);
        return;
    }

    if (!ownsCronLock) {
        console.warn('Crons skipped for this process; another API process holds the cron leader lock.');
        return;
    }

    // Start the daily stock snapshot cron (00:00 Asia/Kolkata).
    startStockCron();
    // Start stock auto-heal: every 15 min, detects (snapshot_date, _branch_id)
    // cells with rows_count=0 while peers have data, queues a re-fetch.
    // Historical cells go straight to 'stuck' because SP_StockReportsAllBranchsInHo
    // has no date param.
    if (process.env.DISABLE_STOCK_HEAL_CRON !== '1') startStockHealingCron();

    /* Adopts rows whose branch was registered after their data arrived.
       Idempotent; a night with nothing to fix does nothing. This — not the
       createBranch hook — is what makes a new showroom appear without any
       manual step, including one added straight through SQL. */
    if (process.env.DISABLE_BRANCH_RELINK_CRON !== '1') startBranchRelinkCron();
    // Start sales sync: midnight month refresh + 10-minute intraday refresh.
    if (!verifiedReportPublicationEnabled()) startSalesCron();
    // Start auto-heal: every 5 min, detect + retry missing per-branch cells.
    if (!verifiedReportPublicationEnabled() && process.env.DISABLE_HEAL_CRON !== '1') startSalesHealingCron();
    // Start payments sync (mirrors sales schedule, offset by 5 min).
    startPaymentsCron();
    // Payments auto-heal — same as sales healing pattern, every 5 min.
    if (process.env.DISABLE_PAYMENTS_HEAL_CRON !== '1') startPaymentsHealingCron();
    // CRM customer master — boot-time 2022→prev-month backfill + daily/intraday refresh.
    startCrmCron();
    // CRM auto-heal — every 15 min, detect missing (month, branch) cells + retry.
    if (process.env.DISABLE_CRM_HEAL_CRON !== '1') startCrmHealingCron();
    // Daily Stock Movement Ledger — 00:35 IST cron, 35 min grace after midnight
    // for upstream stock + sales retries. Builds analytics.daily_stock_ledger
    // by diffing yesterday's vs today's snapshot + matching to sales.
    if (process.env.DISABLE_LEDGER_CRON !== '1') startLedgerCron();
    // Ledger auto-heal — every 30 min, picks up missing ledger dates and
    // re-runs computeLedgerForDate. Today is guarded (daily cron owns it).
    if (process.env.DISABLE_LEDGER_HEAL_CRON !== '1') startLedgerHealingCron();
    // Collections (RSO daily-performance COLLECTION) — current-month re-sync
    // (midnight 00:10 + every 30 min) mirroring sales, feeds the Collection target head.
    startCollectionsCron();
    if (process.env.DISABLE_COLLECTIONS_HEAL_CRON !== '1') startCollectionsHealingCron();
    // Kitty (RSO-wise New + Pre-matured saving schemes) — current-month re-sync
    // (midnight 00:15 + every 10 min) mirroring sales, feeds the Kitty target head.
    if (!verifiedReportPublicationEnabled() && process.env.DISABLE_KITTY_CRON !== '1') startKittyCron();
    if (!verifiedReportPublicationEnabled() && process.env.DISABLE_KITTY_HEAL_CRON !== '1') startKittyHealingCron();
    // Scheme Calling CRM — full active-account source snapshot plus roster-aware healing.
    if (process.env.DISABLE_SCHEME_CALLING_CRON !== '1') startSchemeCallingCron();
    if (process.env.DISABLE_SCHEME_CALLING_HEAL_CRON !== '1') startSchemeCallingHealingCron();
    // Advance orders (SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo) — full open-order
    // snapshot reconcile (midnight 00:15 + every 20 min), feeds the Advance Orders page.
    if (process.env.DISABLE_ORDERS_CRON !== '1') startAdvanceOrdersCron();
    // Daily vendor reminder digest (09:30 IST) for orders pending confirm/dispatch.
    if (process.env.DISABLE_FULFILMENT_CRON !== '1') startFulfilmentRemindersCron();
    // Close abandoned training sessions at their last heartbeat after 60 seconds.
    startTrainingSessionCleanupCron();
    // DISABLED 2026-05-26: drafts now persist until vendor acts (new approval workflow).
    // The cleanup logic still lives in src/cron/vendorDraftCleanup.js in case we
    // need to re-enable later — just uncomment the import and the line below.
    // startVendorDraftCleanupCron();
};

const handleListenError = async (err) => {
    if (err?.code !== 'EADDRINUSE') {
        console.error(err);
        process.exit(1);
        return;
    }

    if (isDev && await existingApiIsHealthy(PORT)) {
        console.warn(`\n  Port ${PORT} already has a healthy Sunaar API running.`);
        console.warn('  This duplicate dev process will stay idle instead of crashing nodemon.\n');
        devDuplicateKeepAlive = setInterval(() => {}, 1 << 30);
        return;
    }

    console.error(`\n  Port ${PORT} is already in use, and it is not a healthy Sunaar API.`);
    console.error('  Stop the process using that port, or start this backend with a different PORT.\n');
    process.exit(1);
    return;
};

server.on('error', (err) => {
    void handleListenError(err);
});

server.listen(PORT, () => {
    console.log(`\n  ⟡ Sunaar — The Jeweller  •  API on http://localhost:${PORT}\n`);
    void startBackgroundJobs();
});

// Graceful shutdown — so nodemon restarts (or Ctrl+C) release the port
// immediately instead of leaving it in TIME_WAIT, which causes the next
// boot to fail with EADDRINUSE.
const shutdown = (signal) => async () => {
    stopFloorNpLeadWorker?.();
    stopReportSyncControlCron();
    stopObservedReportRecoveryCron();
    stopVerifiedReportSyncCron();
    stopReportSyncAlertsCron();
    console.log(`\n  ⟡ ${signal} received — closing server...`);
    await releaseCronLeaderLock();
    if (devDuplicateKeepAlive) {
        clearInterval(devDuplicateKeepAlive);
        process.exit(0);
        return;
    }
    if (!server.listening) {
        process.exit(0);
        return;
    }
    server.close(() => process.exit(0));
    // Hard exit if close hangs
    setTimeout(() => process.exit(1), 4000).unref();
};
process.on('SIGTERM', shutdown('SIGTERM'));
process.on('SIGINT',  shutdown('SIGINT'));
