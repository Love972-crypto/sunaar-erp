import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';

import authRoutes    from './src/routes/auth.routes.js';
import reportsRoutes from './src/routes/reports.routes.js';
import stockRoutes   from './src/routes/stock.routes.js';
import orgRoutes     from './src/routes/org.routes.js';
import salesRoutes   from './src/routes/sales.routes.js';
import paymentsRoutes from './src/routes/payments.routes.js';
import crmRoutes     from './src/routes/crm.routes.js';
import vendorRoutes  from './src/routes/vendor.routes.js';
import { startStockCron }        from './src/cron/stockDaily.js';
import { startSalesCron }        from './src/cron/salesDaily.js';
import { startSalesHealingCron } from './src/cron/salesHealing.js';
import { startPaymentsCron }        from './src/cron/paymentsDaily.js';
import { startPaymentsHealingCron } from './src/cron/paymentsHealing.js';
import { startCrmCron }              from './src/cron/crmDaily.js';
import { startCrmHealingCron }       from './src/cron/crmHealing.js';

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
}));
app.use(express.json({ limit: '1mb' }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Sunaar ERP API' }));

app.use('/api/auth',    authRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/stock',   stockRoutes);
app.use('/api/org',     orgRoutes);
app.use('/api/sales',   salesRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/crm',     crmRoutes);
app.use('/api/vendors', vendorRoutes);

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
    if (code && TRANSIENT_DB_CODES.has(code)) {
        console.warn(`[server] DB transient ${code}: ${err.message}`);
        return res.status(503).json({
            message: 'Database temporarily unreachable — please retry in a moment.',
            code,
        });
    }
    console.error(err);
    res.status(err.status || 500).json({ message: err.message || 'Internal server error.' });
});

const PORT = Number(process.env.PORT || 5000);
const server = app.listen(PORT, () => {
    console.log(`\n  ⟡ Sunaar — The Jeweller  •  API on http://localhost:${PORT}\n`);
});

/* Allow long-running SP reports (up to 10 minutes) but cap per-request
 * time to prevent slow-loris exhaustion of the small PG/MSSQL pools. */
server.requestTimeout   = 11 * 60 * 1000;   // 11 min — covers the 10-min report cap with headroom
server.headersTimeout   = 605 * 1000;
server.keepAliveTimeout = 600 * 1000;
server.setTimeout(11 * 60 * 1000);

if (process.env.DISABLE_CRONS === '1') {
    console.log('Crons disabled for this process (DISABLE_CRONS=1).');
} else {
    // Start the daily stock snapshot cron (00:00 Asia/Kolkata).
    startStockCron();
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
}

// Graceful shutdown — so nodemon restarts (or Ctrl+C) release the port
// immediately instead of leaving it in TIME_WAIT, which causes the next
// boot to fail with EADDRINUSE.
const shutdown = (signal) => () => {
    console.log(`\n  ⟡ ${signal} received — closing server...`);
    server.close(() => process.exit(0));
    // Hard exit if close hangs
    setTimeout(() => process.exit(1), 4000).unref();
};
process.on('SIGTERM', shutdown('SIGTERM'));
process.on('SIGINT',  shutdown('SIGINT'));
