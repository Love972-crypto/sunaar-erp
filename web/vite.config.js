import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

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
