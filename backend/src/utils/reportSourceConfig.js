import { createHash } from 'node:crypto';

const projections = Object.freeze({ sales: 'sunaar.sales.transactions.v1', kitty: 'sunaar.kitty-performance.v1' });
const fail = () => { throw Object.assign(new Error('Authoritative report source configuration is invalid or incomplete.'), { code: 'REPORT_SOURCE_CONFIGURATION_INVALID' }); };
const label = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/.test(value);

export const reportProjectionRevision = pipeline => projections[pipeline] || fail();

/** A routing/restore epoch or projection change starts a separate stream. */
export const bindReportConfigRevision = ({ baseConfigRevision, sourceId, sourceEpoch, projectionRevision, branchCode }) => {
    if (!/^[a-f0-9]{64}$/.test(baseConfigRevision || '') || !label(sourceId) || !label(sourceEpoch)
        || !Object.values(projections).includes(projectionRevision) || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(branchCode || '')) fail();
    return createHash('sha256').update(JSON.stringify([
        'sunaar.authoritative-report-config.v1', baseConfigRevision, sourceId, sourceEpoch, projectionRevision, branchCode,
    ])).digest('hex');
};

export const loadReportSourceConfiguration = (env = process.env) => {
    let url;
    try { url = new URL(env.REPORT_SOURCE_URL); } catch { fail(); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
        || !label(env.REPORT_SOURCE_ID) || !label(env.REPORT_SOURCE_EPOCH)
        || typeof env.REPORT_SOURCE_TOKEN !== 'string' || env.REPORT_SOURCE_TOKEN.length < 16
        || /[\r\n]/.test(env.REPORT_SOURCE_TOKEN)) fail();
    const bounded = (name, fallback, max) => {
        const n = env[name] == null || env[name] === '' ? fallback : Number(env[name]);
        if (!Number.isSafeInteger(n) || n < 1 || n > max) fail();
        return n;
    };
    return Object.freeze({
        baseUrl: url.href.replace(/\/$/, ''), token: env.REPORT_SOURCE_TOKEN,
        sourceId: env.REPORT_SOURCE_ID, sourceEpoch: env.REPORT_SOURCE_EPOCH,
        projectionRevisions: projections,
        concurrency: bounded('REPORT_SOURCE_CONCURRENCY', 4, 4),
        timeoutMs: bounded('REPORT_SOURCE_TIMEOUT_SECONDS', 60, 180) * 1000,
        maxResponseBytes: bounded('REPORT_SOURCE_MAX_MIB', 32, 128) * 1024 * 1024,
        maxRows: bounded('REPORT_SOURCE_MAX_ROWS', 100000, 100000),
    });
};
