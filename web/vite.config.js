import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/* Dev API proxy target. Defaults to the local backend (localhost:5000).
   To point dev at a remote API, set VITE_PROXY_TARGET — either as a shell
   env var or in web/.env.local (gitignored), e.g.
     VITE_PROXY_TARGET=https://erpmobile.anvatrix.cloud
   The browser still calls same-origin /api (no CORS); we strip Origin /
   Referer on the proxied request so a production CORS allowlist treats it
   like a native (originless) call. Default behaviour is unchanged. */
export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), '');
    const proxyTarget =
        process.env.VITE_PROXY_TARGET || env.VITE_PROXY_TARGET || 'http://localhost:5000';

    const apiProxy = {
        target: proxyTarget,
        changeOrigin: true,
        secure: false,
        configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq) => {
                proxyReq.removeHeader('origin');
                proxyReq.removeHeader('referer');
            });
        },
    };

    return {
        plugins: [react()],
        server: {
            port: 5173,
            host: true,
            proxy: {
                '/api': apiProxy,
                /* Vendor product photos live under <backend>/uploads/... */
                '/uploads': apiProxy,
            },
        },
        build: {
            outDir: 'dist',
            sourcemap: false,
            target: 'es2018',
        },
    };
});
