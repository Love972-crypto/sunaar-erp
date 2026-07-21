import jwt from 'jsonwebtoken';

export const INTERNAL_TRAINING_ROLES = Object.freeze([
    'super_admin',
    'admin',
    'branch_manager',
    'manager',
    'inventory',
    'user',
]);

const INTERNAL_ROLE_SET = new Set(INTERNAL_TRAINING_ROLES);
const TICKET_LIFETIME_SECONDS = 4 * 60 * 60;
const MEDIA_TICKET_ISSUER = 'sunaar-erp';
const MEDIA_TICKET_AUDIENCE = 'sunaar-training-media';

const httpError = (status, message, code) =>
    Object.assign(new Error(message), { status, expose: true, ...(code ? { code } : {}) });

const mediaSecret = () => {
    const secret = String(process.env.TRAINING_MEDIA_TOKEN_SECRET || '').trim();
    const looksLikePlaceholder = /^(change|replace|example|placeholder|your[-_])/i.test(secret);
    if (secret.length < 32 || looksLikePlaceholder) {
        throw httpError(
            503,
            'Training media tickets require a dedicated secret of at least 32 characters.',
            'MEDIA_TICKET_NOT_CONFIGURED',
        );
    }
    const loginSecret = String(process.env.JWT_SECRET || '').trim();
    if (loginSecret && secret === loginSecret) {
        throw httpError(
            503,
            'The training media secret must be different from the login JWT secret.',
            'MEDIA_TICKET_SECRET_REUSED',
        );
    }
    return secret;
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
