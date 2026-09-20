/* Dead-proxy guard for browser fixtures (U121).

   web/.env.local points VITE_PROXY_TARGET at the live API. A request a fixture
   does not intercept (for example a keepalive fetch sent while a page
   unloads) would reach it through the Vite proxy. Start Vite with
   SUNAAR_QA_FIXTURE=1: web/vite.config.js then forces both proxies at
   http://127.0.0.1:9 and answers GET /__sunaar_qa_mode.

   assertFixtureServer(base) asks that endpoint BEFORE a browser is launched
   and refuses to run unless the server reports fixture mode with the dead
   proxy. It never probes an /api path, because that could reach a live API. */

export const QA_DEAD_PROXY_TARGET = 'http://127.0.0.1:9';
export const QA_MODE_PATH = '/__sunaar_qa_mode';

export const assertFixtureServer = async (base) => {
    const url = new URL(QA_MODE_PATH, base);
    let response;
    try {
        response = await fetch(url, { headers: { Accept: 'application/json' }, redirect: 'error' });
    } catch (error) {
        throw new Error(`Refusing to run: ${url} is unreachable (${error.message}). Start Vite with SUNAAR_QA_FIXTURE=1.`);
    }
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    if (response.status !== 200 || body?.fixture !== true || body?.proxyTarget !== QA_DEAD_PROXY_TARGET) {
        throw new Error(`Refusing to run: ${url} did not report fixture mode with the dead proxy ${QA_DEAD_PROXY_TARGET} `
            + `(status ${response.status}). Start Vite with SUNAAR_QA_FIXTURE=1.`);
    }
    return body;
};
