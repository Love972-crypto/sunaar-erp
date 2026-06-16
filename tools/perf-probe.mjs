/* Time the LIVE backend directly (no local proxy) to locate the latency.
 * Reads creds from SUNAAR_EMAIL / SUNAAR_PASSWORD env vars. Read-only (GET).
 *   $env:SUNAAR_EMAIL='..'; $env:SUNAAR_PASSWORD='..'; node tools/perf-probe.mjs
 */
const BASE = process.env.PERF_BASE || 'https://erpmobile.anvatrix.cloud/api';
const EMAIL = process.env.SUNAAR_EMAIL;
const PASSWORD = process.env.SUNAAR_PASSWORD;
if (!EMAIL || !PASSWORD) { console.error('Set SUNAAR_EMAIL and SUNAAR_PASSWORD'); process.exit(1); }

const month = '2026-06';
const from = '2026-05-17';
const to = '2026-06-16';

const EPS = [
    ['GET /auth/me', '/auth/me'],
    ['/sales/pulse', '/sales/pulse'],
    ['/sales/day', '/sales/day'],
    ['/sales/insights (overview)', `/sales/insights?from=${from}&to=${to}`],
    ['/targets/dashboard', `/targets/dashboard?month=${month}`],
    ['/customer-references/overview', `/customer-references/overview?from=${from}&to=${to}`],
    ['/crm/data-fill', `/crm/data-fill?from=${from}&to=${to}`],
    ['/google-reviews/overview', `/google-reviews/overview?from=${from}&to=${to}`],
    ['/crm/celebrations', `/crm/celebrations?from=${from}&to=${to}&page=1&perPage=50`],
];

const ms = (n) => `${n.toFixed(0).padStart(7)} ms`;

const sLogin = performance.now();
const lr = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
});
const lj = await lr.json().catch(() => ({}));
console.log(`POST /auth/login`.padEnd(34), lr.status, ms(performance.now() - sLogin), `role=${lj.user?.role}`);
const token = lj.token;
if (!token) { console.error('login failed:', lr.status, JSON.stringify(lj).slice(0, 200)); process.exit(1); }
const H = { Authorization: `Bearer ${token}` };

const time = async (label, path) => {
    const s = performance.now();
    let status = 'ERR', kb = 0;
    try { const r = await fetch(`${BASE}${path}`, { headers: H }); const t = await r.text(); status = r.status; kb = t.length / 1024; }
    catch (e) { status = e.message.slice(0, 30); }
    console.log(`${label.padEnd(34)} ${String(status).padStart(4)}  ${ms(performance.now() - s)}  ${kb.toFixed(0).padStart(6)} KB`);
};

for (const pass of ['COLD (first hit)', 'WARM (second hit)']) {
    console.log(`\n--- ${pass} ---`);
    for (const [l, p] of EPS) await time(l, p);
}
