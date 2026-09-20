import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/* Browser fixtures (web/test/*.browser.mjs) must never reach a real API.
   SUNAAR_QA_FIXTURE=1 ignores VITE_PROXY_TARGET from every source (.env.local
   points it at the live API) and forces both proxies at a dead port, so a
   request a fixture does not intercept (for example the training viewer's
   keepalive /end beacon) fails locally instead of reaching the live API. */
const QA_DEAD_PROXY_TARGET = 'http://127.0.0.1:9';
const QA_MODE_PATH = '/__sunaar_qa_mode';

/* Answers GET /__sunaar_qa_mode so a fixture can prove, before it launches a
   browser, that this server runs in fixture mode. It never probes /api. */
const qaModePlugin = (proxyTarget) => ({
    name: 'sunaar-qa-mode',
    configureServer(server) {
        server.middlewares.use((req, res, next) => {
            if (req.method !== 'GET' || req.url?.split('?')[0] !== QA_MODE_PATH) return next();
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ fixture: true, proxyTarget }));
        });
    },
});

export default defineConfig(({ mode }) => {
    /* Dev proxy target. Defaults to the local backend, but can point at the
       LIVE API for visual UI work by setting VITE_PROXY_TARGET in .env.local
       (see reference: dev-against-live). We strip Origin/Referer on the
       forwarded request so the production CORS allowlist treats the call as a
       native (originless) request instead of a localhost cross-origin one. */
    const env = loadEnv(mode, process.cwd(), '');
    const fixtureMode = process.env.SUNAAR_QA_FIXTURE === '1';
    const proxyTarget = fixtureMode
        ? QA_DEAD_PROXY_TARGET
        : (env.VITE_PROXY_TARGET || process.env.VITE_PROXY_TARGET || 'http://localhost:5000');
    /* SUNAAR_QA_NO_HMR=1: a server that never hot-reloads, so another
       engineer's edit on a shared tree cannot reload a page mid-fixture. */
    const noHmr = process.env.SUNAAR_QA_NO_HMR === '1';

    const stripBrowserOrigin = (proxy) => {
        proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('origin');
            proxyReq.removeHeader('referer');
        });
    };

    return {
        plugins: [react(), ...(fixtureMode ? [qaModePlugin(proxyTarget)] : [])],
        /* Fixture mode keeps its own dependency cache. Servers started by
           several agents on one tree have different configs, and they would
           otherwise share node_modules/.vite and re-optimise it ('vite config
           has changed'), which breaks a lazy import in a running NO_HMR
           fixture server. */
        cacheDir: fixtureMode ? 'node_modules/.vite-qa' : undefined,
        server: {
            port: 5173,
            host: true,
            ...(noHmr ? { hmr: false, watch: { ignored: ['**/*'] } } : {}),
            proxy: {
                '/api': {
                    target: proxyTarget,
                    changeOrigin: true,
                    configure: stripBrowserOrigin,
                },
                /* Vendor product photos live under <backend>/uploads/...
                   Proxy this so img src works on the vite dev origin. */
                '/uploads': {
                    target: proxyTarget,
                    changeOrigin: true,
                    configure: stripBrowserOrigin,
                },
            },
        },
        build: {
            outDir: 'dist',
            sourcemap: false,
            target: 'es2018',
        },
    };
});
