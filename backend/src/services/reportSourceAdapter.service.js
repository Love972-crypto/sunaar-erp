import { REPORT_COVERAGE_CONTRACT, inspectReportSourceCoverage, reportContentSha256 } from './reportSourceCoverage.service.js';
import { loadReportSourceConfiguration } from '../utils/reportSourceConfig.js';

const fail = code => { throw Object.assign(new Error('Authoritative financial source request failed.'), { code }); };
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const cursorValid = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\u0000-\u001f]/.test(value);

/** Configuration-owned origin only. Never follow response-supplied URLs or
 * redirects, and never log tokens, customer rows or source error bodies. */
export const createReportSourceAdapter = ({ config = loadReportSourceConfiguration(), fetchImpl = globalThis.fetch } = {}) => {
    const readJson = async (path, body, signal) => {
        let response;
        try {
            response = await fetchImpl(`${config.baseUrl}${path}`, {
                method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal,
                headers: { authorization: `Bearer ${config.token}`, accept: 'application/json',
                    ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
        } catch { fail(signal.aborted ? 'REPORT_SOURCE_TIMEOUT' : 'REPORT_SOURCE_UNAVAILABLE'); }
        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            fail(response.status === 401 || response.status === 403 ? 'REPORT_SOURCE_AUTH_FAILED'
                : response.status === 429 ? 'REPORT_SOURCE_THROTTLED' : 'REPORT_SOURCE_UNAVAILABLE');
        }
        if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
            await response.body?.cancel().catch(() => {}); fail('REPORT_SOURCE_CONTENT_TYPE_INVALID');
        }
        const length = response.headers.get('content-length');
        if (length != null && (!/^\d+$/.test(length) || Number(length) > config.maxResponseBytes)) {
            await response.body?.cancel().catch(() => {}); fail('REPORT_SOURCE_RESPONSE_TOO_LARGE');
        }
        const reader = response.body?.getReader();
        if (!reader) fail('REPORT_SOURCE_RESPONSE_INVALID');
        const chunks = []; let bytes = 0;
        try {
            while (true) {
                const next = await reader.read(); if (next.done) break;
                bytes += next.value.byteLength;
                if (bytes > config.maxResponseBytes) { await reader.cancel(); fail('REPORT_SOURCE_RESPONSE_TOO_LARGE'); }
                chunks.push(next.value);
            }
            return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))), bytes };
        } catch (error) {
            if (error.code?.startsWith('REPORT_SOURCE_')) throw error;
            fail(signal.aborted ? 'REPORT_SOURCE_TIMEOUT' : 'REPORT_SOURCE_RESPONSE_INVALID');
        } finally { reader.releaseLock(); }
    };
    const bounded = async work => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), config.timeoutMs);
        try { return await work(controller.signal); } finally { clearTimeout(timer); }
    };
    return {
        /** Source ownership is established before any live jobs are created. */
        capabilities: () => bounded(async signal => {
            const { value } = await readJson('/v1/reports/capabilities', undefined, signal);
            if (!plain(value) || value.coverage_contract !== REPORT_COVERAGE_CONTRACT
                || value.source_id !== config.sourceId || value.source_epoch !== config.sourceEpoch
                || value.branch_isolation !== true || value.consistent_snapshot !== true
                || value.certified_empty !== true || value.full_resnapshot !== true
                || value.covered_through !== true
                || Object.entries(config.projectionRevisions).some(([pipeline, revision]) => value.projection_revisions?.[pipeline] !== revision))
                fail('REPORT_SOURCE_CAPABILITIES_MISMATCH');
            return Object.freeze({ sourceId: config.sourceId, sourceEpoch: config.sourceEpoch,
                projectionRevisions: config.projectionRevisions, capabilitiesVerified: true });
        }),
        snapshot: ({ request, configuration, previousProof = null }) => bounded(async signal => {
            if (request.sourceId !== config.sourceId || request.sourceEpoch !== config.sourceEpoch
                || request.projectionRevision !== config.projectionRevisions[request.pipeline]) fail('REPORT_SOURCE_SCOPE_INVALID');
            if (inspectReportSourceCoverage({ request, manifest: null, rows: [] }).reason === 'REQUEST_INVALID') fail('REPORT_SOURCE_SCOPE_INVALID');
            const rows = [], seen = new Set(); let cursor = null, manifest = null, manifestHash, totalBytes = 0;
            for (let page = 0; page < 1000; page++) {
                const { value, bytes } = await readJson('/v1/reports/snapshot', {
                    request, configuration, page_cursor: cursor,
                    snapshot_revision: manifest?.snapshot_revision ?? null,
                }, signal);
                totalBytes += bytes;
                if (totalBytes > config.maxResponseBytes) fail('REPORT_SOURCE_RESPONSE_TOO_LARGE');
                if (!plain(value) || !plain(value.manifest) || !Array.isArray(value.rows)
                    || !Object.hasOwn(value, 'next_cursor')) fail('REPORT_SOURCE_RESPONSE_INVALID');
                if (!manifest) { manifest = value.manifest; manifestHash = reportContentSha256([manifest]); }
                else if (reportContentSha256([value.manifest]) !== manifestHash) fail('REPORT_SOURCE_SNAPSHOT_CHANGED');
                if (rows.length + value.rows.length > config.maxRows) fail('REPORT_SOURCE_ROW_LIMIT_EXCEEDED');
                for (const row of value.rows) rows.push(row);
                if (value.next_cursor === null) {
                    const checked = inspectReportSourceCoverage({ request, manifest, rows, previousProof });
                    if (!checked.canReplace) fail(checked.reason);
                    return checked.proof;
                }
                if (!cursorValid(value.next_cursor) || seen.has(value.next_cursor)) fail('REPORT_SOURCE_PAGE_CURSOR_INVALID');
                seen.add(value.next_cursor); cursor = value.next_cursor;
            }
            fail('REPORT_SOURCE_PAGE_LIMIT_EXCEEDED');
        }),
    };
};
