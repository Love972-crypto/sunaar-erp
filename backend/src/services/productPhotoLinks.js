/* ───────────────────────────────────────────────────────────────────────
   Product photo links (U244) — dependency-free on purpose.

   vendorProduct.service.js and orderCapacity.service.js both build photo
   URLs, and vendorProduct.service.js already imports orderCapacity.service.js
   (and reads one of its exports while it loads), so the link rules live here,
   importing nothing but node:crypto. vendorProduct.service.js re-exports every
   name for its existing importers.
   ─────────────────────────────────────────────────────────────────── */
import { createHmac, timingSafeEqual } from 'node:crypto';

const INT4_MAX = 2147483647;

/** Parse a photo / product id from a URL segment: canonical positive int4, else null. */
export const parsePhotoId = (value) => {
    const text = typeof value === 'number' ? String(value) : value;
    if (typeof text !== 'string' || !/^[1-9]\d{0,9}$/.test(text)) return null;
    const id = Number(text);
    return id <= INT4_MAX ? id : null;
};

/* ─── Signed private photo links ────────────────────────────────────────
   A private photo route needs the bearer token, which a plain <img src>
   cannot send. So a private photo URL handed out inside an already
   authorized response carries a short-lived signature:
       /api/vendors/products/photos/:id?exp=<unix seconds>&sig=<HMAC>
   The signature binds the route scope (staff | vendor), the photo id and
   the expiry. It opens that one photo on that one route until it expires,
   and nothing else. It is issued only where the response itself was allowed
   to show the photo: staff (approval roles for any status, showroom roles
   only for approved / ordered products) and the owning vendor. Since OQ-17
   (U244) every catalog photo, approved ones included, is served this way.
   Without a valid signature the route still needs the bearer token, so
   SafeProductImg can recover an expired link.

   The key is derived from JWT_SECRET by HMAC domain separation, like the
   training media tickets: it survives restarts and multiple processes and
   can never verify as a login token. Links last 4-5 hours; the expiry is
   rounded up to the hour, so repeated fetches return the same URL. The
   access log records the route template only, never the query string. */
const PHOTO_URL_KEY_CONTEXT = 'sunaar-erp/vendor-product-photo-url/v1';
export const PHOTO_URL_SCOPES = Object.freeze(['staff', 'vendor']);
export const PHOTO_URL_MIN_LIFETIME_SECONDS = 4 * 60 * 60;
const PHOTO_URL_ROUND_SECONDS = 60 * 60;
const PHOTO_URL_MAX_LIFETIME_SECONDS = PHOTO_URL_MIN_LIFETIME_SECONDS + PHOTO_URL_ROUND_SECONDS;
const PHOTO_URL_EXP = /^[1-9]\d{0,10}$/;
const PHOTO_URL_SIG = /^[A-Za-z0-9_-]{43}$/;      // base64url SHA-256

/* No usable secret (server.js refuses to boot below 32 characters) → no
   signing: the URL stays bearer-only rather than signed with a weak key. */
const photoUrlKey = () => {
    const secret = String(process.env.JWT_SECRET || '');
    if (secret.trim().length < 32) return null;
    return createHmac('sha256', secret).update(PHOTO_URL_KEY_CONTEXT, 'utf8').digest();
};

const photoSignature = (key, scope, photoId, exp) =>
    createHmac('sha256', key).update(`${scope}:${photoId}:${exp}`, 'utf8').digest('base64url');

/** `?exp=…&sig=…` for a private photo route, or '' when signing is unavailable. */
export const signPrivatePhotoQuery = (photoId, { scope, now = Date.now() } = {}) => {
    const id = parsePhotoId(photoId);
    const key = photoUrlKey();
    if (id === null || !key || !PHOTO_URL_SCOPES.includes(scope)) return '';
    const exp = Math.ceil(now / 1000 / PHOTO_URL_ROUND_SECONDS) * PHOTO_URL_ROUND_SECONDS
        + PHOTO_URL_MIN_LIFETIME_SECONDS;
    return `?exp=${exp}&sig=${photoSignature(key, scope, id, exp)}`;
};

/** True only for an unexpired signature issued for this scope and this photo. */
export const verifyPrivatePhotoSignature = ({ scope, photoId, exp, sig, now = Date.now() } = {}) => {
    const id = parsePhotoId(photoId);
    const key = photoUrlKey();
    if (id === null || !key || !PHOTO_URL_SCOPES.includes(scope)) return false;
    if (typeof exp !== 'string' || !PHOTO_URL_EXP.test(exp)) return false;
    if (typeof sig !== 'string' || !PHOTO_URL_SIG.test(sig)) return false;
    const expires = Number(exp);
    const nowSeconds = Math.floor(now / 1000);
    if (expires <= nowSeconds || expires > nowSeconds + PHOTO_URL_MAX_LIFETIME_SECONDS) return false;
    const expected = Buffer.from(photoSignature(key, scope, id, expires), 'utf8');
    const supplied = Buffer.from(sig, 'utf8');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
};

/* Build a URL for a vendor product photo.

   Photos-to-DB migration (2026-05-26): new photos are stored as BYTEA
   on vendors.product_photos.file_data. Legacy disk-only rows fall back to
   the filesystem when file_data IS NULL. Every photo route does that.

   Owner decision OQ-17 (sixth batch): every catalog photo requires sign-in,
   approved and ordered ones included (U244). So every photo with an id gets
   a short-lived signed link on the route for its viewer, whatever its
   product status:
     vendor → /api/vendor/products/photos/:id?exp&sig   (own products)
     staff  → /api/vendors/products/photos/:id?exp&sig  (approval roles any
              status; showroom roles only approved / ordered, which their
              catalog lists and orderPhotoUrl already limit them to)
   A caller hands the link out only inside a response that may show the
   photo; the signature then opens that one photo on that one route. The
   signed link works in a plain <img>; SafeProductImg falls back to a bearer
   blob when it has expired. `status` is still accepted from callers but no
   longer picks the route.

   A row with no photo id (a legacy file_path only) cannot be signed, so it
   gets no URL: null. The legacy /uploads mounts answer 404 without a valid
   signature (photo.routes.js). */
export const photoUrlForRow = (photoRow, { audience = 'staff' } = {}) => {
    const id = parsePhotoId(photoRow?.id);
    if (id === null) return null;
    const scope = audience === 'vendor' ? 'vendor' : 'staff';
    const route = scope === 'vendor'
        ? `/api/vendor/products/photos/${id}`
        : `/api/vendors/products/photos/${id}`;
    return `${route}${signPrivatePhotoQuery(id, { scope })}`;
};
