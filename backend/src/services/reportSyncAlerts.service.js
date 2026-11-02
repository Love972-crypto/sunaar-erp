import { createHash, randomUUID } from 'node:crypto';
import { pool } from '../config/db.js';
import { loadRecentReportAttemptFreshness } from './reportSyncHealth.service.js';

const LOCK = 'integrations:report-sync:alerts:v1';
const COUNT_KEYS = ['pending','retry','source_blocked','expired_leases','observed_partial','verified','snapshot_verified','pending_overdue','recent_attempt_overdue'];
const COOLDOWN_MS = 30 * 60 * 1000;
const config = (env = process.env) => {
    let url;
    try { url = new URL(env.REPORT_SYNC_ALERT_WEBHOOK_URL); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return { url: url.href, enabled: env.REPORT_SYNC_ALERTS_ENABLED === '1' };
};

/** Admin-safe configuration status: never return capability URL or credentials. */
export const getReportSyncAlertConfiguration = (env = process.env) => {
    const value = config(env);
    return { configured: Boolean(value), enabled: Boolean(value?.enabled), channel: 'webhook', deliverySemantics: 'at-least-once' };
};

/** Read-only delivery diagnostics. Counts refer to current branch/pipeline
 * outboxes, not a lifetime event total: an acknowledged prior incident can
 * coexist with a newer pending event. Both operational modes share the one
 * discovery-v1 outbox; source/verified discovery rows are never double-counted.
 * Only aggregates/timestamps leave this function, never payloads or secrets. */
export const getReportSyncAlertDeliveryStatus = async ({ db = pool } = {}) => {
    const unavailable = { state: 'storage_not_configured', pending: null, failed: null, delivered: null, lastDeliveredAt: null, oldestPendingAt: null };
    const client = await db.connect();
    let began = false, broken;
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); began = true;
        await client.query("SET LOCAL statement_timeout='5s'");
        await client.query("SET LOCAL lock_timeout='2s'");
        const ready = (await client.query(`SELECT EXISTS(SELECT 1 FROM pg_attribute
            WHERE attrelid=to_regclass('integrations.sync_checkpoints') AND attname='alert_state' AND NOT attisdropped) AS ready`)).rows[0]?.ready;
        if (!ready) return unavailable;
        const result = (await client.query(`WITH eligible AS (
            SELECT c.alert_state AS s FROM integrations.sync_checkpoints c
            JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active=TRUE AND b.sells=TRUE
            WHERE c.window_kind='discovery' AND c.config_revision='discovery-v1' AND c.retired_at IS NULL
              AND b.active_since IS NOT NULL AND b.active_since<=(NOW() AT TIME ZONE 'Asia/Kolkata')::date
              AND c.alert_state->>'scope_active_since'=b.active_since::text AND c.alert_state->>'scope_branch_code'=b.code
        ), markers AS (
            SELECT s,jsonb_typeof(s->'pending')='object' AS pending,
                s->>'delivered_event_id' ~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
                AND s->>'delivered_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$' AS delivered
            FROM eligible
        ) SELECT COUNT(*) FILTER(WHERE pending)::int AS pending,
            COUNT(*) FILTER(WHERE pending AND s->>'last_delivery_code'='ALERT_DELIVERY_FAILED')::int AS failed,
            COUNT(*) FILTER(WHERE delivered)::int AS delivered,
            MAX(s->>'delivered_at') FILTER(WHERE delivered) AS last_delivered_at,
            MIN(s->'pending'->>'occurred_at') FILTER(WHERE pending
                AND s->'pending'->>'occurred_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$') AS oldest_pending_at
        FROM markers`)).rows[0];
        const instant = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
            && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? value : null;
        return { state: 'ready', pending: count(result.pending), failed: count(result.failed), delivered: count(result.delivered),
            lastDeliveredAt: instant(result.last_delivered_at), oldestPendingAt: instant(result.oldest_pending_at) };
    } finally {
        if (began) try { await client.query('ROLLBACK'); } catch (error) { broken = error; }
        client.release(broken);
    }
};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const count = value => {
    const result = Number(value ?? 0);
    if (!Number.isSafeInteger(result) || result < 0 || result > 1000000000) throw new Error('Report alert aggregate count is invalid.');
    return result;
};

/** Pure state transition. Persist pending before delivery and never replace an
 * undelivered event: retries retain its UUID even after process restarts.
 * Recovery can bypass the change cooldown once the problem was acknowledged. */
export const prepareReportSyncAlert = (row, now = new Date(), uuid = randomUUID) => {
    const counts = Object.fromEntries(COUNT_KEYS.map(key => [key, count(row[key])]));
    let previous = row.alert_state && typeof row.alert_state === 'object' && !Array.isArray(row.alert_state) ? row.alert_state : {};
    if (previous.scope_active_since != null && (previous.scope_active_since !== row.active_since || previous.scope_branch_code !== row.branch_code)) previous = {};
    const errorCandidates = [...new Set([...(row.error_codes || []), ...(row.discovery_errors || []), row.last_discovery_error,
        counts.observed_partial ? 'SOURCE_REPORT_UNVERIFIED' : null,
        counts.recent_attempt_overdue ? 'RECENT_SYNC_ATTEMPT_OVERDUE' : null,
        row.awaiting_verification && previous.delivered_state === 'degraded' ? 'SOURCE_VERIFICATION_PENDING' : null]
        .filter(code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code)))].sort();
    const errors = [...(counts.recent_attempt_overdue ? ['RECENT_SYNC_ATTEMPT_OVERDUE'] : []),
        ...errorCandidates.filter(code => code !== 'RECENT_SYNC_ATTEMPT_OVERDUE')].slice(0,8);
    const degraded = counts.retry + counts.source_blocked + counts.expired_leases + counts.pending_overdue + counts.observed_partial + counts.recent_attempt_overdue > 0
        || Boolean(row.last_discovery_error) || Boolean(row.discovery_errors?.length)
        || (previous.delivered_state === 'degraded' && (counts.pending > 0 || row.awaiting_verification));
    const state = degraded ? 'degraded' : 'recovered';
    // Buckets suppress per-window count churn; state/error changes and material
    // backlog growth still produce a fresh event after the cooldown.
    const bucket = n => n === 0 ? 0 : n <= 10 ? 1 : n <= 100 ? 2 : n <= 1000 ? 3 : 4;
    const fingerprint = hash([state, errors, ['retry','source_blocked','expired_leases','pending_overdue','observed_partial','recent_attempt_overdue'].map(key => bucket(counts[key])), row.oldest_pending_date ?? null]);
    const next = { ...previous, scope_active_since: row.active_since ?? null, scope_branch_code: row.branch_code,
        checked_at: now.toISOString(), observed_state: state, observed_fingerprint: fingerprint };
    if (previous.pending) return next;
    if (!degraded && previous.delivered_state !== 'degraded') return next;
    if (previous.delivered_fingerprint === fingerprint) return next;
    const newCadenceFailure = counts.recent_attempt_overdue > 0 && !previous.delivered_error_codes?.includes('RECENT_SYNC_ATTEMPT_OVERDUE');
    if (degraded && !newCadenceFailure && previous.delivered_state === 'degraded' && previous.delivered_at && +now - Date.parse(previous.delivered_at) < COOLDOWN_MS) return next;
    if (!Number.isSafeInteger(Number(row.branch_id)) || Number(row.branch_id) < 1 || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(row.branch_code || '')
        || !['sales','kitty'].includes(row.pipeline)) throw new Error('Report alert branch scope is invalid.');
    next.pending = { schema: 'sunaar.report-sync-alert.v1', event_id: uuid(), event_type: degraded ? 'problem' : 'recovery',
        occurred_at: now.toISOString(), pipeline: row.pipeline, branch_id: Number(row.branch_id), branch_code: row.branch_code,
        state, counts, oldest_pending_date: row.oldest_pending_date ?? null, error_codes: errors };
    next.pending_fingerprint = fingerprint;
    next.attempts = 0; next.next_attempt_at = now.toISOString(); next.last_delivery_code = null;
    if (Buffer.byteLength(JSON.stringify(next)) > 7000) throw new Error('Report alert state exceeds its bounded storage contract.');
    return next;
};

export const acknowledgeReportSyncAlert = (previous, { accepted, now = new Date() }) => {
    const next = { ...previous };
    if (accepted) {
        next.delivered_at = now.toISOString(); next.delivered_state = previous.pending.state;
        next.delivered_fingerprint = previous.pending_fingerprint; next.delivered_event_id = previous.pending.event_id;
        next.delivered_error_codes = previous.pending.error_codes;
        delete next.pending; delete next.pending_fingerprint; delete next.next_attempt_at;
        next.attempts = 0; next.last_delivery_code = null;
    } else {
        next.attempts = Math.min(1000000, Number(previous.attempts || 0) + 1);
        const delay = Math.min(3600000, 60000 * 2 ** Math.min(next.attempts - 1, 6));
        next.next_attempt_at = new Date(+now + delay).toISOString(); next.last_delivery_code = 'ALERT_DELIVERY_FAILED';
    }
    return next;
};

/** HTTPS acknowledgement only. A 2xx with wrong/missing event ID is a failed
 * delivery. Redirects, raw response/error text and the secret URL are not logged. */
export const deliverReportSyncAlert = async (payload, { url, fetchImpl = globalThis.fetch } = {}) => {
    try {
        const response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { 'content-type': 'application/json', 'x-sunaar-event-id': payload.event_id }, body: JSON.stringify(payload) });
        if (response.status !== 200) return false;
        let body = '';
        if (response.body?.getReader) {
            const reader = response.body.getReader(), chunks = []; let length = 0;
            for (;;) { const { done, value } = await reader.read(); if (done) break;
                length += value.byteLength; if (length > 4096) { await reader.cancel(); return false; } chunks.push(Buffer.from(value)); }
            body = Buffer.concat(chunks).toString('utf8');
        } else { body = await response.text(); if (body.length > 4096) return false; }
        const receipt = JSON.parse(body);
        return receipt.accepted === true && receipt.event_id === payload.event_id;
    } catch { return false; }
};

/** Bounded persistent outbox on approved discovery checkpoints. One session
 * lock serializes senders, but no database transaction remains open over HTTP.
 * A crash after receiver acceptance retries the same UUID: at least once.
 * Discovery/financial facts/proof are never modified by this service. */
export const runReportSyncAlerts = async ({ db = pool, fetchImpl = globalThis.fetch, now = new Date(), batchSize = 100, deliveryLimit = 10, env = process.env } = {}) => {
    const settings = config(env);
    if (!settings?.enabled) return { state: settings ? 'disabled' : 'not_configured', scanned: 0, delivered: 0, failed: 0 };
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100 || !Number.isInteger(deliveryLimit) || deliveryLimit < 1 || deliveryLimit > 10
        || !(now instanceof Date) || !Number.isFinite(+now)) throw new Error('Invalid report alert batch.');
    const client = await db.connect();
    let locked = false, broken;
    const onError = error => { broken = error; };
    client.on?.('error', onError);
    const summary = { state: 'ready', scanned: 0, queued: 0, delivered: 0, failed: 0 };
    try {
        await client.query("SET statement_timeout='15s'");
        const ready = (await client.query(`SELECT EXISTS(SELECT 1 FROM pg_attribute
            WHERE attrelid=to_regclass('integrations.sync_checkpoints') AND attname='alert_state' AND NOT attisdropped) AS ready`)).rows[0]?.ready;
        if (!ready) return { ...summary, state: 'storage_not_configured' };
        locked = (await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', [LOCK])).rows[0]?.locked === true;
        if (!locked) return { ...summary, state: 'already_running' };
        // Dedicated alert state stays on discovery-v1 even when shadow discovery
        // is disabled. A new showroom/source failure must be visible before the
        // first verified discovery or source job has ever been created.
        await client.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from)
            SELECT p.pipeline,b.id,'discovery','discovery-v1',b.active_since FROM core.v_active_branches b
            CROSS JOIN (VALUES('sales'),('kitty')) p(pipeline)
            WHERE b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL
              AND b.active_since<=($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
            ON CONFLICT(pipeline,branch_id,window_kind,config_revision) DO NOTHING`, [now.toISOString()]);
        const authority = env.REPORT_VERIFIED_SYNC_ENABLED === '1';
        const discoveryKinds = authority ? ['verified-v1','report-source-v1'] : ['discovery-v1','current-day-v1','report-source-v1'];
        const rows = (await client.query(`WITH selected AS (
            SELECT c.*,b.code AS branch_code,b.active_since,
                ARRAY(SELECT DISTINCT e.last_discovery_error FROM integrations.sync_checkpoints e
                    WHERE e.branch_id=c.branch_id AND e.pipeline=c.pipeline AND e.window_kind='discovery'
                      AND e.config_revision=ANY($3::text[]) AND e.last_discovery_error IS NOT NULL) AS discovery_errors
            FROM integrations.sync_checkpoints c
            JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active=TRUE AND b.sells=TRUE
            WHERE c.window_kind='discovery' AND c.config_revision='discovery-v1' AND c.retired_at IS NULL
              AND b.active_since IS NOT NULL AND b.active_since<=($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
            ORDER BY c.alert_state->>'checked_at' NULLS FIRST,c.branch_id,c.pipeline LIMIT $2
        ) SELECT c.pipeline,c.branch_id,c.branch_code,c.active_since::text AS active_since,c.alert_state,c.discovery_errors,
            ($4::boolean AND COUNT(j.id) FILTER(WHERE j.mode='live' AND j.status IN ('verified','snapshot_verified'))=0) AS awaiting_verification,
            COUNT(j.id) FILTER(WHERE j.status IN ('pending','leased'))::int AS pending,
            COUNT(j.id) FILTER(WHERE j.status='retry')::int AS retry,
            COUNT(j.id) FILTER(WHERE j.status='source_blocked')::int AS source_blocked,
            COUNT(j.id) FILTER(WHERE j.status='leased' AND j.lease_expires_at<$1::timestamptz)::int AS expired_leases,
            COUNT(j.id) FILTER(WHERE j.status='observed_partial')::int AS observed_partial,
            COUNT(j.id) FILTER(WHERE j.status='verified')::int AS verified,
            COUNT(j.id) FILTER(WHERE j.status='snapshot_verified')::int AS snapshot_verified,
            COUNT(j.id) FILTER(WHERE j.status='pending' AND j.created_at<$1::timestamptz-interval '1 hour')::int AS pending_overdue,
            MIN(j.window_start) FILTER(WHERE j.status IN ('pending','retry','source_blocked'))::text AS oldest_pending_date,
            COALESCE(array_agg(DISTINCT j.last_error_code) FILTER(WHERE j.last_error_code IS NOT NULL AND j.status IN ('retry','source_blocked')),ARRAY[]::text[]) AS error_codes
        FROM selected c LEFT JOIN integrations.sync_jobs j ON j.branch_id=c.branch_id AND j.pipeline=c.pipeline
          AND j.retired_at IS NULL AND j.window_start>=c.active_since
        GROUP BY c.pipeline,c.branch_id,c.branch_code,c.active_since,c.alert_state,c.discovery_errors`, [now.toISOString(), batchSize, discoveryKinds, authority])).rows;
        const freshness = authority ? null : await loadRecentReportAttemptFreshness(client, { now, scopes: rows });
        const freshByScope = new Map((freshness?.branches || []).map(row => [`${row.branchId}|${row.pipeline}`, row]));
        for (const row of rows) {
            row.recent_attempt_overdue = freshByScope.get(`${Number(row.branch_id)}|${row.pipeline}`)?.overdueDays || 0;
            const state = prepareReportSyncAlert(row, now);
            if (state.pending && !row.alert_state?.pending) summary.queued++;
            await client.query(`UPDATE integrations.sync_checkpoints SET alert_state=$3::jsonb
                WHERE pipeline=$1 AND branch_id=$2 AND window_kind='discovery' AND config_revision='discovery-v1'`, [row.pipeline,row.branch_id,JSON.stringify(state)]);
            summary.scanned++;
        }
        const due = (await client.query(`SELECT c.pipeline,c.branch_id,c.alert_state FROM integrations.sync_checkpoints c
            JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active=TRUE AND b.sells=TRUE
            WHERE c.window_kind='discovery' AND c.config_revision='discovery-v1' AND c.retired_at IS NULL
              AND b.active_since IS NOT NULL AND b.active_since<=($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
              AND c.alert_state->>'scope_active_since'=b.active_since::text
              AND c.alert_state->'pending'->>'branch_code'=b.code
              AND c.alert_state->'pending' IS NOT NULL AND (c.alert_state->>'next_attempt_at')::timestamptz<=$1::timestamptz
            ORDER BY c.alert_state->>'next_attempt_at',c.branch_id,c.pipeline LIMIT $2`, [now.toISOString(), deliveryLimit])).rows;
        for (const row of due) {
            if (broken) throw new Error('Alert database connection was lost.');
            const accepted = await deliverReportSyncAlert(row.alert_state.pending, { url: settings.url, fetchImpl });
            const state = acknowledgeReportSyncAlert(row.alert_state, { accepted, now });
            await client.query(`UPDATE integrations.sync_checkpoints SET alert_state=$3::jsonb
                WHERE pipeline=$1 AND branch_id=$2 AND window_kind='discovery' AND config_revision='discovery-v1'
                  AND alert_state->'pending'->>'event_id'=$4`, [row.pipeline,row.branch_id,JSON.stringify(state),row.alert_state.pending.event_id]);
            summary[accepted ? 'delivered' : 'failed']++;
        }
        return summary;
    } finally {
        try {
            if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [LOCK]);
            await client.query('RESET statement_timeout');
        } catch (error) { broken = error; }
        client.removeListener?.('error', onError);
        client.release(broken);
    }
};
