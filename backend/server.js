import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import multer from 'multer';

import authRoutes    from './src/routes/auth.routes.js';
import aiRoutes from './src/routes/ai.routes.js';
import reportsRoutes from './src/routes/reports.routes.js';
import stockRoutes   from './src/routes/stock.routes.js';
import ledgerRoutes  from './src/routes/ledger.routes.js';
import orgRoutes     from './src/routes/org.routes.js';
import salesRoutes   from './src/routes/sales.routes.js';
import paymentsRoutes from './src/routes/payments.routes.js';
import crmRoutes     from './src/routes/crm.routes.js';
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
import masterRoutes   from './src/routes/master.routes.js';
import photoRoutes    from './src/routes/photo.routes.js';
import trainingRoutes from './src/routes/training.routes.js';
import whatsappAdminRoutes from './src/routes/whatsappAdmin.routes.js';
import whatsappWebhookRoutes from './src/routes/whatsappWebhook.routes.js';
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_ROOT, normalizeUploadPath } from './src/utils/imagePipeline.js';
import { skipSensitiveRequestLog } from './src/utils/requestLogPrivacy.js';
import { startStockCron }        from './src/cron/stockDaily.js';
import { startStockHealingCron } from './src/cron/stockHealing.js';
import { startBranchRelinkCron } from './src/cron/branchRelinkDaily.js';
import { startSalesCron }        from './src/cron/salesDaily.js';
import { startSalesHealingCron } from './src/cron/salesHealing.js';
import { startPaymentsCron }        from './src/cron/paymentsDaily.js';
import { startPaymentsHealingCron } from './src/cron/paymentsHealing.js';
import { startCrmCron }              from './src/cron/crmDaily.js';
import { startCrmHealingCron }       from './src/cron/crmHealing.js';
import { startLedgerCron }           from './src/cron/ledgerDaily.js';
import { startLedgerHealingCron }    from './src/cron/ledgerHealing.js';
import { startCollectionsCron }        from './src/cron/collectionsDaily.js';
import { startCollectionsHealingCron } from './src/cron/collectionsHealing.js';
import { startKittyCron }        from './src/cron/kittyDaily.js';
import { startKittyHealingCron } from './src/cron/kittyHealing.js';
import { startSchemeCallingCron } from './src/cron/schemeCalling.js';
import { startSchemeCallingHealingCron } from './src/cron/schemeCallingHealing.js';
import { startAdvanceOrdersCron } from './src/cron/advanceOrdersDaily.js';
import { startFulfilmentRemindersCron } from './src/cron/fulfilmentReminders.js';
import { startTrainingSessionCleanupCron } from './src/cron/trainingSessionCleanup.js';
import { startAiConversationCleanupCron } from './src/cron/aiConversationCleanup.js';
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
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', {
    // Media paths carry bearer tickets; AI and customer read URLs can carry
    // private context, searches and customer/bill identities. Keep these out
    // of application access logs, including failed/unauthorised requests.
    skip: skipSensitiveRequestLog,
}));

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Sunaar ERP API' }));

const uploadStaticOptions = {
    fallthrough: true,    // let the fallback middleware see the request when the file is missing
    maxAge: '7d',
    etag: true,
};

/* When UPLOAD_FALLBACK_URL is set (local dev pointing at production), any
   /uploads/* request that doesn't have a matching file on local disk is
   302-redirected to <UPLOAD_FALLBACK_URL>/uploads/<path>. This is what
   makes vendor product photos visible on the developer machine without
   syncing the whole uploads/ folder from the VPS. Leave the env unset in
   production — production has its own files. */
const UPLOAD_FALLBACK_URL = (process.env.UPLOAD_FALLBACK_URL || '').trim().replace(/\/+$/, '');

const uploadFallback = (req, res, _next) => {
    /* Anything that reaches this middleware means express.static did not
       find a file (or the request method isn't GET/HEAD). Decide between
       "redirect to fallback" and "send a 404". */
    const rel = normalizeUploadPath(decodeURIComponent(req.path || ''));
    if (rel) {
        const abs = path.resolve(UPLOAD_ROOT, ...rel.split('/'));
        try {
            if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
                /* express.static already declined (likely a non-GET). Don't
                   over-reach — just 404 it. */
                return res.status(404).end();
            }
        } catch { /* swallow */ }
        if (UPLOAD_FALLBACK_URL && (req.method === 'GET' || req.method === 'HEAD')) {
            const target = `${UPLOAD_FALLBACK_URL}/uploads/${rel.split('/').map(encodeURIComponent).join('/')}`;
            return res.redirect(302, target);
        }
    }
    return res.status(404).end();
};

/* Serve uploads under /api too, so production deployments that already
   proxy /api to Node do not need a separate nginx /uploads rule. */
app.use('/api/uploads', express.static(UPLOAD_ROOT, uploadStaticOptions), uploadFallback);

app.use('/api/auth',    authRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/reports', reportsRoutes);
/* /daily-ledger MUST be mounted BEFORE /api/stock — Express resolves
   mounts in order, and the parent /api/stock router doesn't carry the
   ledger paths, so /api/stock/daily-ledger would otherwise 404. */
app.use('/api/stock/daily-ledger', ledgerRoutes);
app.use('/api/stock',   stockRoutes);
app.use('/api/org',     orgRoutes);
app.use('/api/sales',   salesRoutes);
app.use('/api/payments', paymentsRoutes);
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
   vendors.product_photos.file_data. Public (no auth) to match how the
   /api/uploads/* legacy route was served. */
app.use('/api/photos',           photoRoutes);
app.use('/api/vendors/products', vendorProductReviewRouter);
app.use('/api/vendors/orders',   managerOrdersRouter);
app.use('/api/vendors',          vendorRoutes);
app.use('/api/vendor/products',  vendorSelfRouter);
app.use('/api/vendor/orders',    vendorOrdersRouter);

/* Server-Sent Events stream for live UI updates (vendor approval flow,
   order status pushes, etc.). Auth via Bearer header OR ?token= query
   param because EventSource cannot set custom headers. */
app.use('/api/events', realtimeRoutes);

/* Static serve for uploaded vendor product photos. In production nginx
   handles this directly at /uploads/ — but Express also serves it so
   local dev (and the APK pointing to localhost) works without nginx.
   Same fallthrough + UPLOAD_FALLBACK_URL redirect chain as /api/uploads. */
app.use('/uploads', express.static(UPLOAD_ROOT, uploadStaticOptions), uploadFallback);

// 404
app.use((req, res) => res.status(404).json({ message: 'Route not found.' }));

// Error handler — also catches transient DB network errors and returns
// 503 (Service Unavailable) so the client can retry instead of a
// generic 500 / opaque crash. Without this any async route handler
// without try/catch would bubble up to uncaughtException → process exit.
const TRANSIENT_DB_CODES = new Set([
    'ENETUNREACH', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED',
    'EAI_AGAIN', 'EHOSTUNREACH', 'ENOTFOUND',
]);
app.use((err, _req, res, _next) => {
    const code = err?.code;
    if (err instanceof multer.MulterError) {
        const limitMessages = {
            LIMIT_FILE_SIZE: 'One image is larger than the 20 MB limit.',
            LIMIT_FILE_COUNT: 'Too many files in one batch. Try fewer images at a time.',
            LIMIT_UNEXPECTED_FILE: 'Too many files in one batch. Try fewer images at a time.',
            LIMIT_PART_COUNT: 'Upload batch is too large. Try fewer images at a time.',
            LIMIT_FIELD_VALUE: 'Upload batch is too large. Try fewer images at a time.',
        };
        const status = code?.startsWith('LIMIT_') ? 413 : 422;
        return res.status(status).json({
            message: limitMessages[code] || 'Upload could not be processed. Check the selected files and try again.',
            code,
        });
    }
    if (err?.type === 'entity.too.large' || err?.status === 413) {
        return res.status(413).json({
            message: 'Upload is too large. Try fewer files at a time.',
            code: code || 'PAYLOAD_TOO_LARGE',
        });
    }
    if (code && TRANSIENT_DB_CODES.has(code)) {
        console.warn(`[server] DB transient ${code}: ${err.message}`);
        return res.status(503).json({
            message: 'Database temporarily unreachable — please retry in a moment.',
            code,
        });
    }
    // body-parser attaches the raw payload to parse failures. Logging the error
    // object whole would print the request body, which on /api/ai/chat is the
    // user's question. Never log request content.
    if (err && typeof err === 'object' && 'body' in err) {
        const { body: _body, ...safe } = err;
        console.error(`[server] ${err.type || err.name || 'Error'}: ${err.message}`, safe);
    } else {
        console.error(err);
    }
    res.status(err.status || 500).json({ message: err.message || 'Internal server error.' });
});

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

const startBackgroundJobs = async () => {
    if (process.env.DISABLE_CRONS === '1') {
        console.log('Crons disabled for this process (DISABLE_CRONS=1).');
        return;
    }

    let ownsCronLock = false;
    try {
        ownsCronLock = await acquireCronLeaderLock();
    } catch (err) {
        console.error(`Crons not started: could not acquire cron leader lock (${err.message}).`);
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
    startSalesCron();
    // Start auto-heal: every 5 min, detect + retry missing per-branch cells.
    if (process.env.DISABLE_HEAL_CRON !== '1') startSalesHealingCron();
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
    if (process.env.DISABLE_KITTY_CRON !== '1') startKittyCron();
    if (process.env.DISABLE_KITTY_HEAL_CRON !== '1') startKittyHealingCron();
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
    // Fixed seven-day chat retention also runs when the Gemini provider is disabled.
    startAiConversationCleanupCron();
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
