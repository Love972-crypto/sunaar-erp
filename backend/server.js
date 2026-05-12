import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';

import authRoutes    from './src/routes/auth.routes.js';
import reportsRoutes from './src/routes/reports.routes.js';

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
        return cb(new Error(`CORS: origin ${origin} not allowed`));
    },
    credentials: true,
}));
app.use(express.json({ limit: '1mb' }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'Sunaar ERP API' }));

app.use('/api/auth',    authRoutes);
app.use('/api/reports', reportsRoutes);

// 404
app.use((req, res) => res.status(404).json({ message: 'Route not found.' }));

// Error handler
app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(err.status || 500).json({ message: err.message || 'Internal server error.' });
});

const PORT = Number(process.env.PORT || 5000);
const server = app.listen(PORT, () => {
    console.log(`\n  ⟡ Sunaar — The Jeweller  •  API on http://localhost:${PORT}\n`);
});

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
