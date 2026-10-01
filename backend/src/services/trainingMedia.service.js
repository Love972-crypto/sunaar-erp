import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';

export const INTERNAL_TRAINING_ROLES = Object.freeze([
    'super_admin',
    'admin',
    'branch_manager',
    'manager',
    'floor_manager',
    'inventory',
    'user',
    'other_staff',   // keep in step with routes/training.routes.js
]);

const INTERNAL_ROLE_SET = new Set(INTERNAL_TRAINING_ROLES);
const TICKET_LIFETIME_SECONDS = 4 * 60 * 60;
const MEDIA_TICKET_ISSUER = 'sunaar-erp';
const MEDIA_TICKET_AUDIENCE = 'sunaar-training-media';
const MEDIA_SECRET_DERIVATION_CONTEXT = 'sunaar-erp/training-media-ticket/v1';
const SECRET_PLACEHOLDER = /^(?:<[^>]+>|change|replace|example|placeholder|your[-_])/i;

const httpError = (status, message, code) =>
    Object.assign(new Error(message), { status, expose: true, ...(code ? { code } : {}) });

const mediaSecret = () => {
    const configuredSecret = String(process.env.TRAINING_MEDIA_TOKEN_SECRET || '').trim();
    const loginSecret = String(process.env.JWT_SECRET || '').trim();

    if (!configuredSecret) {
        if (loginSecret.length < 32 || SECRET_PLACEHOLDER.test(loginSecret)) {
            throw httpError(
                503,
                'Training video access is temporarily unavailable.',
                'MEDIA_TICKET_NOT_CONFIGURED',
            );
        }

        // HMAC domain separation gives media tickets a deterministic signing
        // key that is different from the login JWT key. This keeps videos
        // working across restarts and PM2 processes even when the optional
        // dedicated override was not added to an older deployment's .env.
        return createHmac('sha256', loginSecret)
            .update(MEDIA_SECRET_DERIVATION_CONTEXT, 'utf8')
            .digest('base64url');
    }

    if (configuredSecret.length < 32 || SECRET_PLACEHOLDER.test(configuredSecret)) {
        throw httpError(
            503,
            'Training video access is temporarily unavailable.',
            'MEDIA_TICKET_NOT_CONFIGURED',
        );
    }
    if (loginSecret && configuredSecret === loginSecret) {
        throw httpError(
            503,
            'Training video access is temporarily unavailable.',
            'MEDIA_TICKET_SECRET_REUSED',
        );
    }
    return configuredSecret;
};

export const assertInternalTrainingActor = (actor) => {
    if (!actor || !INTERNAL_ROLE_SET.has(actor.role) || actor.account_type === 'vendor') {
        throw httpError(403, 'Training resources are available to internal staff only.', 'TRAINING_FORBIDDEN');
    }
    if (!actor.sub || !['admin', 'employee'].includes(actor.account_type)) {
        throw httpError(401, 'Your session identity is incomplete. Sign in again.', 'INVALID_ACTOR');
    }
    return actor;
};

export const issueTrainingMediaTicket = ({ resource, actor }) => {
    assertInternalTrainingActor(actor);
    if (!resource || resource.resource_type !== 'video' || resource.status !== 'published') {
        throw httpError(404, 'Published training video not found.', 'TRAINING_VIDEO_NOT_FOUND');
    }

    const token = jwt.sign({
        purpose: 'training_media',
        resourceId: String(resource.id),
        accountType: actor.account_type,
        accountId: String(actor.sub),
        role: actor.role,
    }, mediaSecret(), {
        algorithm: 'HS256',
        subject: String(actor.sub),
        issuer: MEDIA_TICKET_ISSUER,
        audience: MEDIA_TICKET_AUDIENCE,
        expiresIn: TICKET_LIFETIME_SECONDS,
    });
    const decoded = jwt.decode(token);
    return {
        token,
        expiresAt: new Date(Number(decoded.exp) * 1000).toISOString(),
    };
};

export const verifyTrainingMediaTicket = (token) => {
    let payload;
    try {
        payload = jwt.verify(String(token || ''), mediaSecret(), {
            algorithms: ['HS256'],
            issuer: MEDIA_TICKET_ISSUER,
            audience: MEDIA_TICKET_AUDIENCE,
        });
    } catch (error) {
        if (error?.name === 'TokenExpiredError') {
            throw httpError(401, 'This training video link has expired. Open the resource again.', 'MEDIA_TICKET_EXPIRED');
        }
        if (error?.status) throw error;
        throw httpError(401, 'Invalid training media ticket.', 'INVALID_MEDIA_TICKET');
    }

    if (payload?.purpose !== 'training_media'
        || !payload.resourceId
        || !INTERNAL_ROLE_SET.has(payload.role)
        || payload.sub !== payload.accountId
        || !['admin', 'employee'].includes(payload.accountType)) {
        throw httpError(401, 'Invalid training media ticket.', 'INVALID_MEDIA_TICKET');
    }
    return payload;
};

/** Drive supports one byte range per request; multipart ranges are rejected. */
export const normalizeMediaRange = (rawRange) => {
    if (!rawRange) return null;
    const value = String(rawRange).trim();
    const match = value.match(/^bytes=(\d*)-(\d*)$/i);
    if (!match || (!match[1] && !match[2])) {
        throw httpError(416, 'Only a single valid file byte range is supported.', 'INVALID_MEDIA_RANGE');
    }
    return `bytes=${match[1]}-${match[2]}`;
};

export const TRAINING_MEDIA_TICKET_LIFETIME_SECONDS = TICKET_LIFETIME_SECONDS;
