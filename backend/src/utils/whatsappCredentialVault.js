import crypto from 'node:crypto';

const KEY_ENV = 'WHATSAPP_CREDENTIALS_KEY';
const ENVELOPE_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const credentialError = (message, code = 'WHATSAPP_CREDENTIAL_KEY_INVALID') =>
    Object.assign(new Error(message), { status: 503, code });

/**
 * Read the dedicated WhatsApp credential key.
 *
 * Accepted deployment formats:
 *   - 64 hexadecimal characters (32 bytes)
 *   - base64 that decodes to exactly 32 bytes
 *
 * JWT_SECRET is deliberately never consulted. A missing integration key must
 * make secret operations fail closed without affecting the rest of the ERP.
 */
export const getWhatsAppCredentialKey = () => {
    const raw = String(process.env[KEY_ENV] || '').trim();
    if (!raw) {
        throw credentialError(
            `${KEY_ENV} is not configured. Set a dedicated 32-byte key before saving WhatsApp credentials.`,
        );
    }
    if (raw === String(process.env.JWT_SECRET || '').trim()) {
        throw credentialError(`${KEY_ENV} must be different from JWT_SECRET.`);
    }

    let key;
    if (/^[a-fA-F0-9]{64}$/.test(raw)) {
        key = Buffer.from(raw, 'hex');
    } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
        try { key = Buffer.from(raw, 'base64'); } catch { key = null; }
    } else {
        key = null;
    }

    if (!key || key.length !== 32) {
        throw credentialError(`${KEY_ENV} must decode to exactly 32 bytes.`);
    }
    return key;
};

const purposeAad = (purpose) => {
    const value = String(purpose || '').trim();
    if (!/^[a-z0-9:_-]{3,80}$/i.test(value)) {
        throw credentialError('Credential encryption purpose is invalid.', 'WHATSAPP_CREDENTIAL_PURPOSE_INVALID');
    }
    return Buffer.from(`sunaar:whatsapp:${value}`, 'utf8');
};

export const encryptWhatsAppSecret = (plaintext, purpose) => {
    const value = String(plaintext ?? '');
    if (!value) throw credentialError('A blank credential cannot be encrypted.', 'WHATSAPP_CREDENTIAL_BLANK');

    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', getWhatsAppCredentialKey(), iv);
    cipher.setAAD(purposeAad(purpose));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return [
        ENVELOPE_VERSION,
        iv.toString('base64url'),
        tag.toString('base64url'),
        ciphertext.toString('base64url'),
    ].join('.');
};

export const decryptWhatsAppSecret = (envelope, purpose) => {
    const parts = String(envelope || '').split('.');
    if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
        throw credentialError('Stored WhatsApp credential envelope is invalid.', 'WHATSAPP_CREDENTIAL_CORRUPT');
    }

    try {
        const iv = Buffer.from(parts[1], 'base64url');
        const tag = Buffer.from(parts[2], 'base64url');
        const ciphertext = Buffer.from(parts[3], 'base64url');
        if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
            throw new Error('invalid envelope sizes');
        }

        const decipher = crypto.createDecipheriv('aes-256-gcm', getWhatsAppCredentialKey(), iv);
        decipher.setAAD(purposeAad(purpose));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch (error) {
        if (error?.code === 'WHATSAPP_CREDENTIAL_KEY_INVALID') throw error;
        throw credentialError(
            'Stored WhatsApp credential could not be authenticated.',
            'WHATSAPP_CREDENTIAL_DECRYPT_FAILED',
        );
    }
};

export const secretLastFour = (value) => String(value || '').slice(-4);

export const maskSecretHint = (lastFour) => {
    const suffix = String(lastFour || '');
    return suffix ? `••••${suffix}` : null;
};

export const timingSafeTextEqual = (left, right) => {
    const a = Buffer.from(String(left ?? ''), 'utf8');
    const b = Buffer.from(String(right ?? ''), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const createAppSecretProof = (accessToken, appSecret) =>
    crypto.createHmac('sha256', String(appSecret)).update(String(accessToken)).digest('hex');

export const verifyMetaSignature = (rawBody, signatureHeader, appSecret) => {
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return false;
    const match = /^sha256=([a-fA-F0-9]{64})$/.exec(String(signatureHeader || '').trim());
    if (!match || !appSecret) return false;

    const expected = crypto.createHmac('sha256', String(appSecret)).update(rawBody).digest();
    const supplied = Buffer.from(match[1], 'hex');
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
};
