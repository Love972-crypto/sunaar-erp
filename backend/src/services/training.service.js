import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import {
    preflightDriveUrl,
    canonicalDriveUrl,
    verifyStoredDriveResource,
} from './trainingDrive.service.js';
import { assertInternalTrainingActor } from './trainingMedia.service.js';
import { withReportingSnapshot } from './reportingSnapshot.service.js';
import { operationalPagination, PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { appendReportInfoSheet, exportNumericId } from '../utils/exportMeta.js';

const ADMIN_ROLES = new Set(['super_admin', 'admin']);
const RESOURCE_TYPES = new Set(['video', 'pdf', 'document']);
const RESOURCE_STATUSES = new Set(['draft', 'published', 'archived']);
const IST_TIME_ZONE = 'Asia/Kolkata';
const MAX_HEARTBEAT_DELTA_SECONDS = 20;

const httpError = (status, message, code) =>
    Object.assign(new Error(message), { status, expose: true, ...(code ? { code } : {}) });

export const isTrainingAdmin = (actor) => ADMIN_ROLES.has(actor?.role);

const positiveId = (value, label = 'ID') => {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw httpError(422, `${label} must be a positive integer.`, 'INVALID_ID');
    }
    return id;
};

const cleanText = (value, { label, required = false, max = 500 } = {}) => {
    const text = String(value ?? '').trim();
    if (required && !text) throw httpError(422, `${label} is required.`, 'VALIDATION_ERROR');
    if (text.length > max) throw httpError(422, `${label} must be ${max} characters or fewer.`, 'VALIDATION_ERROR');
    return text || null;
};

const normalizeBranchIds = (actor) => [...new Set([
    ...(Array.isArray(actor?.branch_ids) ? actor.branch_ids : []),
    ...(actor?.branch_id ? [actor.branch_id] : []),
].map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];

const loadBranchSnapshots = async (branchIds, client = pool) => {
    if (!branchIds.length) return [];
    const { rows } = await client.query(
        `SELECT id, code, COALESCE(name, location, code) AS name
           -- HISTORICAL: names the showrooms already on the actor's token for this session's
           -- snapshot (a record of past context, not a roster list), so no is_active filter.
           FROM core.branches
          WHERE id = ANY($1::int[])
          ORDER BY ARRAY_POSITION($1::int[], id)`,
        [branchIds],
    );
    return rows.map((row) => ({ id: Number(row.id), code: row.code, name: row.name }));
};

// The transaction ID alone can wrap. Pair it with the existing UTC timestamp
// at database precision; this is an opaque edit token, never a business ID.
const resourceRevision = `(xmin::text || ':' || to_char(updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS.US'))`;
const resourceProjection = `
    id, drive_file_id, drive_resource_key, drive_mime_type, drive_source_revision, source_name, resource_type,
    title, topic, description, duration_seconds, status,
    created_by_account_type, created_by_account_id, created_by_name,
    published_at, archived_at, created_at, updated_at, ${resourceRevision} AS resource_revision`;

export const serializeTrainingResource = (row, { admin = false } = {}) => {
    if (!row) return null;
    const item = {
        id: Number(row.id),
        title: row.title,
        topic: row.topic,
        description: row.description,
        resourceType: row.resource_type,
        durationSeconds: row.duration_seconds == null ? null : Number(row.duration_seconds),
        status: row.status,
        sourceName: row.source_name,
        createdByName: row.created_by_name,
        publishedAt: row.published_at,
        archivedAt: row.archived_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
    if (admin) {
        item.revision = row.resource_revision;
        item.driveFileId = row.drive_file_id;
        item.driveMimeType = row.drive_mime_type;
        item.sourceUrl = canonicalDriveUrl(
            row.drive_file_id,
            row.resource_type,
            row.drive_resource_key,
            row.drive_mime_type,
        );
    }
    return item;
};

export const findTrainingResourceRecord = async (resourceId, client = pool) => {
    const id = positiveId(resourceId, 'Resource ID');
    const { rows } = await client.query(
        `SELECT ${resourceProjection}
           FROM training.content_items
          WHERE id = $1
          LIMIT 1`,
        [id],
    );
    return rows[0] || null;
};

/**
 * Verify that Drive still serves the published source. Public blob files can
 * pin Google's available Last-Modified + size fingerprint; native Google Docs
 * and Slides do not expose a keyless revision identifier.
 */
export const verifyTrainingResourceSource = async (resource, client = pool) => {
    const metadata = await verifyStoredDriveResource(resource);
    if (resource?.drive_source_revision || !metadata.sourceRevision) return metadata;

    const updateResult = await client.query(
        `UPDATE training.content_items
            SET drive_source_revision = $1,
                updated_at = NOW()
          WHERE id = $2
            AND drive_source_revision IS NULL
          RETURNING drive_source_revision`,
        [metadata.sourceRevision, positiveId(resource?.id, 'Resource ID')],
    );
    let pinnedRevision = updateResult.rows[0]?.drive_source_revision;
    if (!pinnedRevision) {
        const currentResult = await client.query(
            `SELECT drive_source_revision
               FROM training.content_items
              WHERE id = $1`,
            [positiveId(resource?.id, 'Resource ID')],
        );
        pinnedRevision = currentResult.rows[0]?.drive_source_revision;
    }
    if (pinnedRevision !== metadata.sourceRevision) {
        throw httpError(
            409,
            'This Drive file changed while its published revision was being verified. Archive it and create a new resource.',
            'DRIVE_SOURCE_REVISION_CHANGED',
        );
    }
    return metadata;
};

export const listTrainingResources = async (query = {}, actor) => {
    assertInternalTrainingActor(actor);
    const admin = isTrainingAdmin(actor);
    const page = Math.max(1, Number(query.page) || 1);
    const perPage = Math.min(100, Math.max(1, Number(query.perPage) || PAGINATION_PAGE_SIZE));
    const params = [];
    const where = [];

    const requestedStatus = String(query.status || '').trim().toLowerCase();
    if (admin && requestedStatus && requestedStatus !== 'all' && !RESOURCE_STATUSES.has(requestedStatus)) {
        throw httpError(422, 'Invalid resource status.', 'VALIDATION_ERROR');
    }
    if (admin && requestedStatus === 'all') {
        // Management view explicitly requests every lifecycle state.
    } else {
        const status = admin && RESOURCE_STATUSES.has(requestedStatus) ? requestedStatus : 'published';
        params.push(status);
        where.push(`status = $${params.length}`);
    }

    const q = cleanText(query.q, { label: 'Search', max: 160 });
    if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        where.push(`(title ILIKE ${p} OR topic ILIKE ${p} OR source_name ILIKE ${p})`);
    }
    const type = String(query.type || query.resourceType || '').trim().toLowerCase();
    if (type) {
        if (!RESOURCE_TYPES.has(type)) throw httpError(422, 'Invalid resource type.', 'VALIDATION_ERROR');
        params.push(type);
        where.push(`resource_type = $${params.length}`);
    }
    const topic = cleanText(query.topic, { label: 'Topic', max: 100 });
    if (topic) {
        params.push(topic);
        where.push(`LOWER(topic) = LOWER($${params.length})`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const listParams = [...params, perPage, (page - 1) * perPage];
    const [countResult, listResult] = await withReportingSnapshot(client => Promise.all([
        client.query(`SELECT COUNT(*)::int AS total FROM training.content_items ${whereSql}`, params),
        client.query(
            `SELECT ${resourceProjection}
               FROM training.content_items
               ${whereSql}
              ORDER BY CASE status WHEN 'published' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,
                       updated_at DESC, id DESC
              LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            listParams,
        ),
    ]));
    const total = Number(countResult.rows[0]?.total || 0);
    return {
        data: listResult.rows.map((row) => serializeTrainingResource(row, { admin })),
        pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
};

export const getTrainingResource = async (resourceId, actor) => {
    assertInternalTrainingActor(actor);
    const row = await findTrainingResourceRecord(resourceId);
    if (!row || (!isTrainingAdmin(actor) && row.status !== 'published')) {
        throw httpError(404, 'Training resource not found.', 'TRAINING_RESOURCE_NOT_FOUND');
    }
    return serializeTrainingResource(row, { admin: isTrainingAdmin(actor) });
};

export const validateTrainingDriveLink = async (driveUrl) => {
    const meta = await preflightDriveUrl(driveUrl);
    return {
        sourceName: meta.sourceName,
        resourceType: meta.resourceType,
        durationSeconds: meta.durationSeconds,
        driveMimeType: meta.driveMimeType,
        sourceUrl: meta.canonicalUrl,
    };
};

const normalizeCreateInput = (body, metadata) => {
    const title = cleanText(body?.title ?? metadata.sourceName, { label: 'Title', required: true, max: 180 });
    const topic = cleanText(body?.topic, { label: 'Topic', required: true, max: 100 });
    const description = cleanText(body?.description, { label: 'Description', max: 2000 });
    const status = String(body?.status || 'draft').trim().toLowerCase();
    if (!['draft', 'published'].includes(status)) {
        throw httpError(422, 'New resources can be saved as draft or published.', 'VALIDATION_ERROR');
    }
    return { title, topic, description, status };
};

export const createTrainingResource = async (body, actor) => {
    assertInternalTrainingActor(actor);
    if (!isTrainingAdmin(actor)) throw httpError(403, 'Only administrators can publish training resources.', 'TRAINING_ADMIN_REQUIRED');
    const driveUrl = cleanText(body?.driveUrl ?? body?.drive_url, { label: 'Google Drive link', required: true, max: 1000 });
    const metadata = await preflightDriveUrl(driveUrl);
    const input = normalizeCreateInput(body, metadata);
    try {
        const { rows } = await pool.query(
            `INSERT INTO training.content_items (
                 drive_file_id, drive_resource_key, drive_mime_type, drive_source_revision, source_name, resource_type,
                 title, topic, description, duration_seconds, status,
                 created_by_account_type, created_by_account_id, created_by_name,
                 published_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                       CASE WHEN $11 = 'published' THEN NOW() ELSE NULL END)
             RETURNING ${resourceProjection}`,
            [
                metadata.driveFileId,
                metadata.driveResourceKey,
                metadata.driveMimeType,
                metadata.sourceRevision,
                metadata.sourceName,
                metadata.resourceType,
                input.title,
                input.topic,
                input.description,
                metadata.durationSeconds,
                input.status,
                actor.account_type,
                positiveId(actor.sub, 'Account ID'),
                cleanText(actor.full_name || actor.email || actor.role, { label: 'Creator name', required: true, max: 180 }),
            ],
        );
        return serializeTrainingResource(rows[0], { admin: true });
    } catch (error) {
        if (error?.code === '23505') {
            throw httpError(409, 'This Drive file is already in Training & Resources.', 'TRAINING_RESOURCE_EXISTS');
        }
        throw error;
    }
};

export const updateTrainingResource = async (resourceId, body, actor) => {
    assertInternalTrainingActor(actor);
    if (!isTrainingAdmin(actor)) throw httpError(403, 'Only administrators can edit training resources.', 'TRAINING_ADMIN_REQUIRED');
    const id = positiveId(resourceId, 'Resource ID');
    const current = await findTrainingResourceRecord(id);
    if (!current) throw httpError(404, 'Training resource not found.', 'TRAINING_RESOURCE_NOT_FOUND');
    if (Object.prototype.hasOwnProperty.call(body || {}, 'expectedRevision')) {
        if (typeof body.expectedRevision !== 'string' || !/^\d+:\d{14}\.\d{6}$/.test(body.expectedRevision)) {
            throw httpError(422, 'Refresh this resource before saving changes.', 'INVALID_RESOURCE_REVISION');
        }
        if (body.expectedRevision !== current.resource_revision) {
            throw httpError(409, 'This resource changed while you were editing it. Review the latest resource before saving.', 'TRAINING_RESOURCE_CHANGED');
        }
    }
    if (current.status === 'archived') {
        throw httpError(409, 'Archived resources are read-only. Create a new resource to replace it.', 'TRAINING_RESOURCE_ARCHIVED');
    }
    const forbiddenSourceKeys = [
        'driveUrl', 'drive_url', 'driveFileId', 'drive_file_id',
        'driveResourceKey', 'drive_resource_key', 'sourceUrl', 'source_url',
    ];
    if (forbiddenSourceKeys.some((key) => Object.prototype.hasOwnProperty.call(body || {}, key))) {
        throw httpError(
            422,
            'A published source file cannot be replaced. Archive this resource and create a new one.',
            'TRAINING_SOURCE_IMMUTABLE',
        );
    }

    const title = Object.prototype.hasOwnProperty.call(body || {}, 'title')
        ? cleanText(body.title, { label: 'Title', required: true, max: 180 })
        : current.title;
    const topic = Object.prototype.hasOwnProperty.call(body || {}, 'topic')
        ? cleanText(body.topic, { label: 'Topic', required: true, max: 100 })
        : current.topic;
    const description = Object.prototype.hasOwnProperty.call(body || {}, 'description')
        ? cleanText(body.description, { label: 'Description', max: 2000 })
        : current.description;
    const status = Object.prototype.hasOwnProperty.call(body || {}, 'status')
        ? String(body.status || '').trim().toLowerCase()
        : current.status;
    if (!RESOURCE_STATUSES.has(status)) throw httpError(422, 'Invalid resource status.', 'VALIDATION_ERROR');
    if (current.status === 'published' && status === 'draft') {
        throw httpError(409, 'Published resources cannot return to draft. Archive it instead.', 'INVALID_STATUS_TRANSITION');
    }

    const { rows } = await pool.query(
        `UPDATE training.content_items
            SET title = $1,
                topic = $2,
                description = $3,
                status = $4,
                published_at = CASE
                    WHEN $4 = 'published' THEN COALESCE(published_at, NOW())
                    ELSE published_at
                END,
                archived_at = CASE WHEN $4 = 'archived' THEN COALESCE(archived_at, NOW()) ELSE NULL END,
                updated_at = NOW()
          WHERE id = $5
            AND status = $6
            AND ${resourceRevision} = $7
          RETURNING ${resourceProjection}`,
        [title, topic, description, status, id, current.status, current.resource_revision],
    );
    if (!rows[0]) {
        throw httpError(
            409,
            'This resource changed while you were editing it. Refresh the list and try again.',
            'TRAINING_RESOURCE_CHANGED',
        );
    }
    return serializeTrainingResource(rows[0], { admin: true });
};

const actorOwnsSession = (row, actor) =>
    row.account_type === actor.account_type && String(row.account_id) === String(actor.sub);

export const startTrainingSession = async (resourceId, actor, body = {}) => {
    assertInternalTrainingActor(actor);
    const id = positiveId(resourceId, 'Resource ID');
    const accountId = positiveId(actor.sub, 'Account ID');
    if (!body.client_start_key) throw httpError(428, 'Reload Training before starting a session. This page version cannot safely retry.', 'TRAINING_START_KEY_REQUIRED');
    if (typeof body.client_start_key !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.client_start_key))
        throw httpError(422, 'Invalid training start key. Reload this page.', 'TRAINING_START_KEY_INVALID');
    const startKey = body.client_start_key.toLowerCase();
    const userName = cleanText(actor.full_name || actor.email || actor.emp_code || actor.role, {
        label: 'User name', required: true, max: 180,
    });
    const branchIds = normalizeBranchIds(actor);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const prior = async () => (await client.query(`SELECT ${sessionPulseProjection}
            FROM training.engagement_sessions WHERE account_type=$1 AND account_id=$2 AND client_start_key=$3::uuid FOR UPDATE`,
        [actor.account_type, accountId, startKey])).rows[0];
        const replay = row => {
            if (Number(row.content_item_id) !== id) throw httpError(409, 'This start key belongs to another training resource.', 'TRAINING_START_KEY_CONFLICT');
            return serializeSessionPulse(row, 0, null);
        };
        const existing = await prior();
        if (existing) { const result=replay(existing); await client.query('COMMIT'); return result; }
        const resource = (await client.query(`SELECT ${resourceProjection} FROM training.content_items WHERE id=$1 FOR SHARE`, [id])).rows[0];
        if (!resource || resource.status !== 'published') throw httpError(404, 'Published training resource not found.', 'TRAINING_RESOURCE_NOT_FOUND');
        const branches = await loadBranchSnapshots(branchIds, client);
        const { rows } = await client.query(
        `INSERT INTO training.engagement_sessions (
             content_item_id, content_title, content_topic, content_type,
             account_type, account_id, user_name, user_employee_code,
             user_role, user_branch_ids, user_branches, client_start_key, started_at, last_heartbeat_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::int[], $11::jsonb, $12::uuid, clock_timestamp(), clock_timestamp())
         ON CONFLICT (account_type, account_id, client_start_key) WHERE client_start_key IS NOT NULL DO NOTHING
         RETURNING ${sessionPulseProjection}`,
        [
            resource.id,
            resource.title,
            resource.topic,
            resource.resource_type,
            actor.account_type,
            accountId,
            userName,
            cleanText(actor.emp_code, { label: 'Employee code', max: 100 }),
            actor.role,
            branchIds,
            JSON.stringify(branches),
            startKey,
        ],
    );
        const result = replay(rows[0] || await prior());
        await client.query('COMMIT');
        return result;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
};

export const normalizeHeartbeatDelta = (value) => {
    const delta = Number(value);
    if (!Number.isFinite(delta)) throw httpError(422, 'activeSeconds must be a number.', 'INVALID_HEARTBEAT');
    return Math.min(MAX_HEARTBEAT_DELTA_SECONDS, Math.max(0, Math.floor(delta)));
};

const normalizeHeartbeatInput = (body = {}, { ending = false } = {}) => {
    const sequence = Number(body.sequence);
    if (!Number.isSafeInteger(sequence) || sequence <= 0 || sequence > 2147483647) {
        throw httpError(422, 'sequence must be a positive integer.', 'INVALID_HEARTBEAT');
    }
    const activeSeconds = normalizeHeartbeatDelta(body.activeSeconds);
    const playbackPositionSeconds = Number(body.playbackPositionSeconds ?? 0);
    if (!Number.isFinite(playbackPositionSeconds) || playbackPositionSeconds < 0) {
        throw httpError(422, 'playbackPositionSeconds must be zero or greater.', 'INVALID_HEARTBEAT');
    }
    const input = {
        sequence,
        activeSeconds,
        playbackPositionSeconds: Math.min(999_999_999, playbackPositionSeconds),
    };
    if (ending) {
        const endReason = cleanText(body.endReason || 'user_exit', { label: 'End reason', required: true, max: 60 });
        if (!/^[a-z0-9_-]+$/i.test(endReason)) {
            throw httpError(422, 'endReason contains unsupported characters.', 'INVALID_HEARTBEAT');
        }
        input.endReason = endReason.toLowerCase();
    }
    return input;
};

const sessionPulseProjection = `id, content_item_id, client_start_key, started_at, active_seconds,
    last_heartbeat_sequence, last_position_seconds, session_status, ended_at, end_reason`;
const serializeSessionPulse = (row, acceptedSeconds = 0, acknowledgedSequence = null) => {
    const data = {
        sessionId: Number(row.id),
        resourceId: Number(row.content_item_id),
        clientStartKey: row.client_start_key ?? null,
        startedAt: row.started_at,
        acknowledgedSequence,
        lastSequence: Number(row.last_heartbeat_sequence),
        activeSeconds: Number(row.active_seconds),
        acceptedSeconds: Number(acceptedSeconds) || 0,
        lastPositionSeconds: Number(row.last_position_seconds),
    };
    if (row.session_status) data.status = row.session_status;
    if (row.ended_at) data.endedAt = row.ended_at;
    if (row.end_reason) data.endReason = row.end_reason;
    return data;
};

export const planTrainingSessionPulse = (current, input) => {
    const lastSequence = Number(current.last_heartbeat_sequence);
    const isNewSequence = input.sequence > lastSequence;
    const sessionElapsedSeconds = Number(current.elapsed_seconds);
    const totalActiveSeconds = Number(current.active_seconds) || 0;
    const sessionAllowance = Number.isFinite(sessionElapsedSeconds)
        ? Math.max(0, Math.ceil(sessionElapsedSeconds) - totalActiveSeconds)
        : input.activeSeconds;
    const addedSeconds = isNewSequence
        ? Math.min(input.activeSeconds, sessionAllowance)
        : 0;
    return {
        isNewSequence,
        addedSeconds,
        nextPosition: isNewSequence
            ? input.playbackPositionSeconds
            : Number(current.last_position_seconds),
        nextSequence: isNewSequence ? input.sequence : lastSequence,
    };
};

const updateSessionPulse = async (sessionId, body, actor, { ending = false } = {}) => {
    assertInternalTrainingActor(actor);
    const id = positiveId(sessionId, 'Session ID');
    const input = normalizeHeartbeatInput(body, { ending });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const selected = await client.query(
            `SELECT id, content_item_id, client_start_key, started_at, account_type, account_id, session_status,
                    active_seconds, last_position_seconds,
                    last_heartbeat_sequence, last_heartbeat_active_seconds,
                    last_heartbeat_at,
                    ended_at, end_reason,
                    GREATEST(0, EXTRACT(EPOCH FROM (clock_timestamp() - last_heartbeat_at))) AS seconds_since_last_heartbeat,
                    GREATEST(0, EXTRACT(EPOCH FROM (clock_timestamp() - started_at))) AS elapsed_seconds
               FROM training.engagement_sessions
              WHERE id = $1
              FOR UPDATE`,
            [id],
        );
        const current = selected.rows[0];
        if (!current) throw httpError(404, 'Training session not found.', 'TRAINING_SESSION_NOT_FOUND');
        if (!actorOwnsSession(current, actor)) {
            throw httpError(403, 'You can update only your own training session.', 'TRAINING_SESSION_FORBIDDEN');
        }
        if (current.session_status !== 'open') {
            await client.query('COMMIT');
            const acknowledgedSeconds = input.sequence === Number(current.last_heartbeat_sequence)
                ? Number(current.last_heartbeat_active_seconds || 0)
                : 0;
            return serializeSessionPulse(current, acknowledgedSeconds, input.sequence);
        }

        if (Number(current.seconds_since_last_heartbeat) >= 60) {
            const timedOut = await client.query(
                `UPDATE training.engagement_sessions
                    SET session_status = 'timeout',
                        end_reason = 'timeout',
                        ended_at = last_heartbeat_at,
                        updated_at = clock_timestamp()
                  WHERE id = $1
                  RETURNING ${sessionPulseProjection}`,
                [id],
            );
            await client.query('COMMIT');
            return serializeSessionPulse(timedOut.rows[0], 0, input.sequence);
        }

        const planned =
            planTrainingSessionPulse(current, input);
        const sameSequenceEnd = ending
            && input.sequence === Number(current.last_heartbeat_sequence);
        let { addedSeconds, nextPosition, nextSequence } = planned;
        let nextSequenceActiveSeconds = planned.isNewSequence ? addedSeconds : Number(
            current.last_heartbeat_active_seconds || 0,
        );

        if (sameSequenceEnd) {
            const alreadyAccepted = Number(current.last_heartbeat_active_seconds || 0);
            const sessionAllowance = Math.max(
                0,
                Math.ceil(Number(current.elapsed_seconds)) - Number(current.active_seconds || 0),
            );
            addedSeconds = Math.min(
                Math.max(0, input.activeSeconds - alreadyAccepted),
                sessionAllowance,
            );
            nextPosition = input.playbackPositionSeconds;
            nextSequence = Number(current.last_heartbeat_sequence);
            nextSequenceActiveSeconds = alreadyAccepted + addedSeconds;
        }

        const shouldAdvance = planned.isNewSequence || sameSequenceEnd;
        const shouldEnd = ending && (planned.isNewSequence || sameSequenceEnd);
        const result = await client.query(
            `UPDATE training.engagement_sessions
                SET active_seconds = active_seconds + $1,
                    last_position_seconds = $2,
                    last_heartbeat_sequence = $3,
                    last_heartbeat_active_seconds = $4,
                    last_heartbeat_at = CASE WHEN $5 THEN clock_timestamp() ELSE last_heartbeat_at END,
                    session_status = CASE WHEN $6 THEN 'ended' ELSE session_status END,
                    ended_at = CASE WHEN $6 THEN clock_timestamp() ELSE ended_at END,
                    end_reason = CASE WHEN $6 THEN $7 ELSE end_reason END,
                    updated_at = clock_timestamp()
              WHERE id = $8
              RETURNING ${sessionPulseProjection}`,
            [
                addedSeconds,
                nextPosition,
                nextSequence,
                nextSequenceActiveSeconds,
                shouldAdvance,
                shouldEnd,
                input.endReason || null,
                id,
            ],
        );
        const acknowledgedSeconds = input.sequence === nextSequence
            ? nextSequenceActiveSeconds
            : 0;
        await client.query('COMMIT');
        return serializeSessionPulse(result.rows[0], acknowledgedSeconds, input.sequence);
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

export const heartbeatTrainingSession = (sessionId, body, actor) =>
    updateSessionPulse(sessionId, body, actor);

export const endTrainingSession = (sessionId, body, actor) =>
    updateSessionPulse(sessionId, body, actor, { ending: true });

export const closeStaleTrainingSessions = async () => {
    const { rows } = await pool.query(
        `UPDATE training.engagement_sessions
            SET session_status = 'timeout',
                end_reason = 'timeout',
                ended_at = last_heartbeat_at,
                updated_at = NOW()
          WHERE session_status = 'open'
            AND last_heartbeat_at <= NOW() - INTERVAL '60 seconds'
          RETURNING id`,
    );
    return { closed: rows.length };
};

const ymdInIst = (date = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: IST_TIME_ZONE,
        year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
    const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${value.year}-${value.month}-${value.day}`;
};

const isYmd = (value) => /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(value || ''));
const isValidYmd = (value) => {
    if (!isYmd(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

export const normalizeTrainingReportFilters = (query = {}) => {
    const today = ymdInIst();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const reportText = (value, label, fallback = '') => {
        if (value === undefined || value === null || value === '') return fallback;
        if (typeof value !== 'string') throw httpError(422, `${label} must be text.`, 'VALIDATION_ERROR');
        return value.trim() || fallback;
    };
    const from = reportText(query.from ?? query.fromDate, 'From date', defaultFrom);
    const to = reportText(query.to ?? query.toDate, 'To date', today);
    if (!isValidYmd(from) || !isValidYmd(to)) {
        throw httpError(422, 'Report dates must use YYYY-MM-DD.', 'INVALID_REPORT_RANGE');
    }
    if (from > to) throw httpError(422, 'Report start date must be on or before the end date.', 'INVALID_REPORT_RANGE');

    const resourceIdRaw = query.resourceId ?? query.resource_id;
    const branchIdRaw = query.branchId ?? query.branch_id;
    const reportId = (value, label) => {
        if (value === undefined || value === null || value === '') return null;
        if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value).trim())) {
            throw httpError(422, `${label} must be a positive integer.`, 'INVALID_ID');
        }
        return positiveId(value, label);
    };
    const resourceId = reportId(resourceIdRaw, 'Resource ID');
    const branchId = reportId(branchIdRaw, 'Branch ID');
    const type = reportText(query.type ?? query.resourceType, 'Resource type').toLowerCase() || null;
    if (type && !RESOURCE_TYPES.has(type)) throw httpError(422, 'Invalid report resource type.', 'VALIDATION_ERROR');
    const role = cleanText(reportText(query.role, 'Role'), { label: 'Role', max: 60 });
    const q = cleanText(reportText(query.q ?? query.user, 'User search'), { label: 'User search', max: 160 });
    return { from, to, resourceId, branchId, type, role, q };
};

const reportWhere = (filters) => {
    const params = [filters.from, filters.to];
    const where = [
        `(es.started_at >= ($1::date::timestamp AT TIME ZONE '${IST_TIME_ZONE}'))`,
        `(es.started_at < (($2::date + 1)::timestamp AT TIME ZONE '${IST_TIME_ZONE}'))`,
    ];
    if (filters.resourceId) {
        params.push(filters.resourceId);
        where.push(`es.content_item_id = $${params.length}`);
    }
    if (filters.type) {
        params.push(filters.type);
        where.push(`es.content_type = $${params.length}`);
    }
    if (filters.branchId) {
        params.push(filters.branchId);
        where.push(`$${params.length}::int = ANY(es.user_branch_ids)`);
    }
    if (filters.role) {
        params.push(filters.role);
        where.push(`es.user_role = $${params.length}`);
    }
    if (filters.q) {
        params.push(`%${filters.q}%`);
        const p = `$${params.length}`;
        where.push(`(es.user_name ILIKE ${p} OR COALESCE(es.user_employee_code, '') ILIKE ${p})`);
    }
    return { params, sql: where.join(' AND ') };
};

const serializeSummaryResource = (row) => ({
    resourceId: Number(row.resource_id),
    title: row.title,
    topic: row.topic,
    resourceType: row.resource_type,
    sessions: Number(row.sessions),
    uniqueViewers: Number(row.unique_viewers),
    totalActiveSeconds: Number(row.total_active_seconds),
    averageActiveSeconds: Number(row.average_active_seconds),
});

const serializeSummaryUser = (row) => ({
    accountType: row.account_type,
    accountId: Number(row.account_id),
    userName: row.user_name,
    employeeCode: row.employee_code,
    role: row.role,
    branchIds: Array.isArray(row.branch_ids) ? row.branch_ids.map(Number) : [],
    branches: Array.isArray(row.branches) ? row.branches : [],
    sessions: Number(row.sessions),
    resourcesViewed: Number(row.resources_viewed),
    totalActiveSeconds: Number(row.total_active_seconds),
});

const queryTrainingReportSummary = async (filters, client) => {
    const where = reportWhere(filters);
    const kpiResult = await client.query(
            `SELECT COUNT(*)::int AS sessions,
                    COUNT(DISTINCT es.content_item_id)::int AS resources_viewed,
                    COUNT(DISTINCT (es.account_type || ':' || es.account_id::text))::int AS unique_viewers,
                    COALESCE(SUM(es.active_seconds), 0)::bigint AS total_active_seconds
               FROM training.engagement_sessions es
              WHERE ${where.sql}`,
            where.params,
    );
    const resourceResult = await client.query(
            `SELECT es.content_item_id AS resource_id,
                    (ARRAY_AGG(es.content_title ORDER BY es.started_at DESC, es.id DESC))[1] AS title,
                    (ARRAY_AGG(es.content_topic ORDER BY es.started_at DESC, es.id DESC))[1] AS topic,
                    (ARRAY_AGG(es.content_type ORDER BY es.started_at DESC, es.id DESC))[1] AS resource_type,
                    COUNT(*)::int AS sessions,
                    COUNT(DISTINCT (es.account_type || ':' || es.account_id::text))::int AS unique_viewers,
                    COALESCE(SUM(es.active_seconds), 0)::bigint AS total_active_seconds,
                    COALESCE(ROUND(AVG(es.active_seconds)), 0)::int AS average_active_seconds
               FROM training.engagement_sessions es
              WHERE ${where.sql}
              GROUP BY es.content_item_id
              ORDER BY total_active_seconds DESC, sessions DESC, resource_id`,
            where.params,
    );
    const userResult = await client.query(
            `SELECT es.account_type,
                    es.account_id,
                    (ARRAY_AGG(es.user_name ORDER BY es.started_at DESC, es.id DESC))[1] AS user_name,
                    (ARRAY_AGG(es.user_employee_code ORDER BY es.started_at DESC, es.id DESC))[1] AS employee_code,
                    (ARRAY_AGG(es.user_role ORDER BY es.started_at DESC, es.id DESC))[1] AS role,
                    (JSONB_AGG(TO_JSONB(es.user_branch_ids) ORDER BY es.started_at DESC, es.id DESC)->0) AS branch_ids,
                    (JSONB_AGG(es.user_branches ORDER BY es.started_at DESC, es.id DESC)->0) AS branches,
                    COUNT(*)::int AS sessions,
                    COUNT(DISTINCT es.content_item_id)::int AS resources_viewed,
                    COALESCE(SUM(es.active_seconds), 0)::bigint AS total_active_seconds
               FROM training.engagement_sessions es
              WHERE ${where.sql}
              GROUP BY es.account_type, es.account_id
              ORDER BY total_active_seconds DESC, sessions DESC, es.account_type, es.account_id`,
            where.params,
    );
    const kpi = kpiResult.rows[0] || {};
    return {
        filters,
        kpis: {
            uniqueViewers: Number(kpi.unique_viewers || 0),
            sessions: Number(kpi.sessions || 0),
            resourcesViewed: Number(kpi.resources_viewed || 0),
            totalActiveSeconds: Number(kpi.total_active_seconds || 0),
        },
        byResource: resourceResult.rows.map(serializeSummaryResource),
        byUser: userResult.rows.map(serializeSummaryUser),
    };
};

export const getTrainingReportSummary = (query = {}) => {
    const filters = normalizeTrainingReportFilters(query);
    return withReportingSnapshot(client => queryTrainingReportSummary(filters, client));
};

const sessionSelect = `
    es.id,
    es.account_type,
    es.account_id,
    es.user_name,
    es.user_employee_code,
    es.user_role,
    es.user_branch_ids,
    es.user_branches,
    es.content_item_id,
    es.content_title,
    es.content_topic,
    es.content_type,
    TO_CHAR(es.started_at AT TIME ZONE '${IST_TIME_ZONE}', 'YYYY-MM-DD"T"HH24:MI:SS') || '+05:30' AS started_at_ist,
    CASE WHEN es.ended_at IS NULL THEN NULL
         ELSE TO_CHAR(es.ended_at AT TIME ZONE '${IST_TIME_ZONE}', 'YYYY-MM-DD"T"HH24:MI:SS') || '+05:30'
    END AS ended_at_ist,
    GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(es.ended_at, NOW()) - es.started_at))))::int AS elapsed_seconds,
    es.active_seconds,
    es.last_position_seconds,
    es.session_status,
    es.end_reason`;

const serializeReportSession = (row) => ({
    sessionId: Number(row.id),
    accountType: row.account_type,
    accountId: Number(row.account_id),
    userName: row.user_name,
    employeeCode: row.user_employee_code,
    role: row.user_role,
    branchIds: Array.isArray(row.user_branch_ids) ? row.user_branch_ids.map(Number) : [],
    branches: Array.isArray(row.user_branches) ? row.user_branches : [],
    resourceId: Number(row.content_item_id),
    resourceTitle: row.content_title,
    topic: row.content_topic,
    resourceType: row.content_type,
    startedAt: row.started_at_ist,
    endedAt: row.ended_at_ist,
    elapsedSeconds: Number(row.elapsed_seconds),
    activeSeconds: Number(row.active_seconds),
    lastPositionSeconds: Number(row.last_position_seconds),
    status: row.session_status,
    endReason: row.end_reason,
});

const queryTrainingReportSessions = async (filters, client, { limit = null, offset = 0 } = {}) => {
    const where = reportWhere(filters);
    const params = [...where.params];
    let pagingSql = '';
    if (limit !== null) {
        params.push(limit, offset);
        pagingSql = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
    }
    const { rows } = await client.query(
        `SELECT ${sessionSelect}
           FROM training.engagement_sessions es
          WHERE ${where.sql}
          ORDER BY es.started_at DESC, es.id DESC
          ${pagingSql}`,
        params,
    );
    return rows.map(serializeReportSession);
};

const queryTrainingReportPage = async (filters, query, client) => {
    const requested = operationalPagination(query);
    const { perPage } = requested;
    const where = reportWhere(filters);
    const countResult = await client.query(
        `SELECT COUNT(*)::int AS total
           FROM training.engagement_sessions es
          WHERE ${where.sql}`,
        where.params,
    );
    const total = Number(countResult.rows[0]?.total || 0);
    const pages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(requested.page, pages);
    const data = await queryTrainingReportSessions(filters, client, { limit: perPage, offset: (page - 1) * perPage });
    return {
        data,
        pagination: { page, perPage, total, pages },
    };
};

export const listTrainingReportSessions = (query = {}) => {
    const filters = normalizeTrainingReportFilters(query);
    return withReportingSnapshot(client => queryTrainingReportPage(filters, query, client));
};

// The report screen can read totals and its current detail page atomically.
// Legacy summary and session endpoints keep their existing response shape.
export const getTrainingReportSnapshot = (query = {}) => {
    const filters = normalizeTrainingReportFilters(query);
    return withReportingSnapshot(async client => {
        const summary = await queryTrainingReportSummary(filters, client);
        const sessions = await queryTrainingReportPage(filters, query, client);
        return { summary, sessions };
    });
};

const safeSheetText = (value) => {
    const text = String(value ?? '');
    return /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
};

const branchSheetText = (row) => {
    const labels = (row.branches || []).map((branch) => {
        const code = String(branch?.code || '').trim();
        const name = String(branch?.name || '').trim();
        return code && name && code !== name ? `${code} — ${name}` : (code || name || branch?.id || '');
    }).filter(Boolean);
    return safeSheetText(labels.join(', ') || (row.branchIds || []).join(', '));
};

/* The showroom filter in words: the code and name from the session
   snapshots already in the report (no extra lookup), else the bare ID. */
const reportShowroomLabel = (branchId, summary, sessions) => {
    if (!branchId) return 'All showrooms (session snapshots)';
    const snapshots = [...(sessions || []), ...(summary?.byUser || [])].flatMap((row) => row.branches || []);
    const match = snapshots.find((branch) => Number(branch?.id) === Number(branchId));
    const code = String(match?.code || '').trim();
    const name = String(match?.name || '').trim();
    const label = code && name && code !== name ? `${code} — ${name}` : (code || name);
    return label ? `${label} (ID ${branchId})` : `Showroom ID ${branchId}`;
};

const reportResourceLabel = (resourceId, summary, sessions) => {
    if (!resourceId) return 'All resources';
    const match = (summary?.byResource || []).find((row) => Number(row.resourceId) === Number(resourceId))
        || (sessions || []).find((row) => Number(row.resourceId) === Number(resourceId));
    const title = String(match?.title ?? match?.resourceTitle ?? '').trim();
    return title ? `${title} (ID ${resourceId})` : `Resource ID ${resourceId}`;
};

export const buildTrainingReportWorkbook = ({ summary, sessions, filters, generatedAt = new Date() }) => {
    const workbook = XLSX.utils.book_new();
    /* Period and filters are on the Report info sheet (first); the Summary
       sheet carries the figures. */
    const summaryRows = [
        ['Training Engagement Report'],
        [],
        ['KPI', 'Value'],
        ['Unique Viewers', summary.kpis.uniqueViewers],
        ['Sessions', summary.kpis.sessions],
        ['Resources Viewed', summary.kpis.resourcesViewed],
        ['Total Active Time (seconds)', summary.kpis.totalActiveSeconds],
        [],
        ['Summary by Resource'],
        ['Resource', 'Topic', 'Type', 'Sessions', 'Unique Viewers', 'Total Active (sec)', 'Average Active (sec)'],
        ...summary.byResource.map((row) => [
            safeSheetText(row.title), safeSheetText(row.topic), row.resourceType,
            row.sessions, row.uniqueViewers, row.totalActiveSeconds, row.averageActiveSeconds,
        ]),
        [],
        ['Summary by User'],
        ['User', 'Employee Code', 'Role', 'Branch IDs', 'Sessions', 'Resources Viewed', 'Total Active (sec)'],
        ...summary.byUser.map((row) => [
            safeSheetText(row.userName), safeSheetText(row.employeeCode), safeSheetText(row.role),
            branchSheetText(row), row.sessions, row.resourcesViewed, row.totalActiveSeconds,
        ]),
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [
        { wch: 34 }, { wch: 24 }, { wch: 16 }, { wch: 14 },
        { wch: 18 }, { wch: 20 }, { wch: 22 },
    ];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const detailRows = [[
        'Session ID', 'User', 'Employee Code', 'Role', 'Branch IDs',
        'Resource', 'Topic', 'Type', 'Started (IST)', 'Ended (IST)',
        'Elapsed (sec)', 'Active View/Playback (sec)', 'Last Video Position (sec)',
        'Status', 'End Reason',
    ], ...sessions.map((row) => [
        /* A number cell, so the column sorts 1, 2, 10 (owner decision U139). */
        exportNumericId(row.sessionId),
        safeSheetText(row.userName),
        safeSheetText(row.employeeCode),
        safeSheetText(row.role),
        branchSheetText(row),
        safeSheetText(row.resourceTitle),
        safeSheetText(row.topic),
        row.resourceType,
        String(row.startedAt || '').replace('T', ' ').replace('+05:30', ''),
        String(row.endedAt || '').replace('T', ' ').replace('+05:30', ''),
        row.elapsedSeconds,
        row.activeSeconds,
        row.lastPositionSeconds,
        row.status,
        row.endReason || '',
    ])];
    const detailSheet = XLSX.utils.aoa_to_sheet(detailRows);
    detailSheet['!cols'] = [
        { wch: 12 }, { wch: 28 }, { wch: 16 }, { wch: 18 }, { wch: 16 },
        { wch: 36 }, { wch: 22 }, { wch: 12 }, { wch: 22 }, { wch: 22 },
        { wch: 15 }, { wch: 25 }, { wch: 25 }, { wch: 12 }, { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(workbook, detailSheet, 'Session Details');

    appendReportInfoSheet(workbook, {
        title: 'Training Engagement Report',
        generatedAt,
        scopeLabel: 'All staff training sessions (Super Admin and Admin only)',
        dateBasis: `Session start time in IST, ${filters.from} to ${filters.to} inclusive.`,
        asOf: [['Data as of', 'Live session log at the time of generation. Sessions still open count elapsed time up to then.']],
        filters: [
            ['Showroom (session snapshot)', reportShowroomLabel(filters.branchId, summary, sessions)],
            ['Resource', reportResourceLabel(filters.resourceId, summary, sessions)],
            ['Resource type', filters.type || 'All types'],
            ['Role', filters.role || 'All roles'],
            ['User search', filters.q || 'None'],
        ],
        coverage: 'Every session that started in the period and matches the filters, unpaged. The showroom is the one '
            + 'recorded when each session started, so a later transfer does not move past sessions.',
        details: [['Sessions exported', sessions.length]],
    });
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
};

export const exportTrainingReport = async (query = {}) => {
    const filters = normalizeTrainingReportFilters(query);
    const { summary, sessions } = await withReportingSnapshot(async client => ({
        summary: await queryTrainingReportSummary(filters, client),
        sessions: await queryTrainingReportSessions(filters, client),
    }));
    return {
        buffer: buildTrainingReportWorkbook({ summary, sessions, filters, generatedAt: new Date() }),
        filename: `training-engagement-${filters.from}-to-${filters.to}.xlsx`,
    };
};

export const TRAINING_HEARTBEAT_MAX_DELTA_SECONDS = MAX_HEARTBEAT_DELTA_SECONDS;
