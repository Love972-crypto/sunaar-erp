import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
    /* Dev proxy target. Defaults to the local backend, but can point at the
       LIVE API for visual UI work by setting VITE_PROXY_TARGET in .env.local
       (see reference: dev-against-live). We strip Origin/Referer on the
       forwarded request so the production CORS allowlist treats the call as a
       native (originless) request instead of a localhost cross-origin one. */
    const env = loadEnv(mode, process.cwd(), '');
    const proxyTarget = env.VITE_PROXY_TARGET || process.env.VITE_PROXY_TARGET || 'http://localhost:5000';

    const stripBrowserOrigin = (proxy) => {
        proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('origin');
            proxyReq.removeHeader('referer');
        });
    };

    return {
        plugins: [react()],
        server: {
            port: 5173,
            host: true,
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
