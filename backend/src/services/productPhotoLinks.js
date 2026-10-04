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
   signing: the URL stays bearer-only rather than signed with a weak key.
   `context` separates the keys of different photo tables (see What Is Sold
   photo links below). */
const photoUrlKey = (context = PHOTO_URL_KEY_CONTEXT) => {
    const secret = String(process.env.JWT_SECRET || '');
    if (secret.trim().length < 32) return null;
    return createHmac('sha256', secret).update(context, 'utf8').digest();
};

const photoSignature = (key, scope, photoId, exp) =>
    createHmac('sha256', key).update(`${scope}:${photoId}:${exp}`, 'utf8').digest('base64url');

/* Expiry rounded up to the hour, 4-5 hours ahead. */
const photoUrlExpiry = (now) => Math.ceil(now / 1000 / PHOTO_URL_ROUND_SECONDS) * PHOTO_URL_ROUND_SECONDS
    + PHOTO_URL_MIN_LIFETIME_SECONDS;

/* The expiry and signature checks every signed photo link shares. `sign`
   rebuilds the signature for the parsed expiry. */
const verifySignedLink = ({ exp, sig, now, sign }) => {
    if (typeof exp !== 'string' || !PHOTO_URL_EXP.test(exp)) return false;
    if (typeof sig !== 'string' || !PHOTO_URL_SIG.test(sig)) return false;
    const expires = Number(exp);
    const nowSeconds = Math.floor(now / 1000);
    if (expires <= nowSeconds || expires > nowSeconds + PHOTO_URL_MAX_LIFETIME_SECONDS) return false;
    const expected = Buffer.from(sign(expires), 'utf8');
    const supplied = Buffer.from(sig, 'utf8');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
};

/** `?exp=…&sig=…` for a private photo route, or '' when signing is unavailable. */
export const signPrivatePhotoQuery = (photoId, { scope, now = Date.now() } = {}) => {
    const id = parsePhotoId(photoId);
    const key = photoUrlKey();
    if (id === null || !key || !PHOTO_URL_SCOPES.includes(scope)) return '';
    const exp = photoUrlExpiry(now);
    return `?exp=${exp}&sig=${photoSignature(key, scope, id, exp)}`;
};

/** True only for an unexpired signature issued for this scope and this photo. */
export const verifyPrivatePhotoSignature = ({ scope, photoId, exp, sig, now = Date.now() } = {}) => {
    const id = parsePhotoId(photoId);
    const key = photoUrlKey();
    if (id === null || !key || !PHOTO_URL_SCOPES.includes(scope)) return false;
    return verifySignedLink({ exp, sig, now, sign: (expires) => photoSignature(key, scope, id, expires) });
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

/* ─── What Is Sold photo links ──────────────────────────────────────────
   Photos staff add to a sold piece (sales.what_is_sold_photos, owner request
   4-Oct-2026) use the same short-lived signed links, 4-5 hours, issued only
   inside an already authorised response (OQ-17, U244). Their key is derived
   under its own context: a What Is Sold photo id and a catalog photo id can
   be the same number, and a link for one must never open the other.

   A vendor link also binds the vendor it was issued to (v=<vendor id>). The
   vendor route then serves the photo only while its piece is a line of a sent
   order of that vendor (whatIsSoldPhotos.service.js), so a link can never
   open another vendor's photo.
     staff  → /api/sales/what-is-sold/photos/:id/image?exp&sig
     vendor → /api/sales/what-is-sold/vendor-photos/:id/image?v&exp&sig
   Without a usable secret the URL carries no query and needs the bearer
   token, like a catalog photo link. */
const WHAT_IS_SOLD_PHOTO_KEY_CONTEXT = 'sunaar-erp/what-is-sold-photo-url/v1';

const whatIsSoldScope = (scope, vendorId) => {
    if (scope === 'staff') return 'staff';
    if (scope !== 'vendor') return null;
    const id = parsePhotoId(vendorId);
    return id === null ? null : `vendor-${id}`;
};

/** `?exp=…&sig=…` (vendor: `?v=…&exp=…&sig=…`) for a What Is Sold photo, or '' when signing is unavailable. */
export const signWhatIsSoldPhotoQuery = (photoId, { scope, vendorId = null, now = Date.now() } = {}) => {
    const id = parsePhotoId(photoId);
    const bound = whatIsSoldScope(scope, vendorId);
    const key = photoUrlKey(WHAT_IS_SOLD_PHOTO_KEY_CONTEXT);
    if (id === null || bound === null || !key) return '';
    const exp = photoUrlExpiry(now);
    const sig = photoSignature(key, bound, id, exp);
    return scope === 'vendor'
        ? `?v=${parsePhotoId(vendorId)}&exp=${exp}&sig=${sig}`
        : `?exp=${exp}&sig=${sig}`;
};

/** True only for an unexpired What Is Sold link issued for this scope, photo and (vendor) this vendor. */
export const verifyWhatIsSoldPhotoSignature = ({ scope, photoId, vendorId = null, exp, sig, now = Date.now() } = {}) => {
    const id = parsePhotoId(photoId);
    if (scope === 'vendor' && typeof vendorId !== 'string' && typeof vendorId !== 'number') return false;
    const bound = whatIsSoldScope(scope, vendorId);
    const key = photoUrlKey(WHAT_IS_SOLD_PHOTO_KEY_CONTEXT);
    if (id === null || bound === null || !key) return false;
    return verifySignedLink({ exp, sig, now, sign: (expires) => photoSignature(key, bound, id, expires) });
};

/** The viewer's URL for one What Is Sold photo: the staff route, or the vendor route bound to `vendorId`. Null without a valid id. */
export const whatIsSoldPhotoUrl = (photoId, { audience = 'staff', vendorId = null } = {}) => {
    const id = parsePhotoId(photoId);
    if (id === null) return null;
    if (audience === 'vendor') {
        if (parsePhotoId(vendorId) === null) return null;
        return `/api/sales/what-is-sold/vendor-photos/${id}/image${signWhatIsSoldPhotoQuery(id, { scope: 'vendor', vendorId })}`;
    }
    return `/api/sales/what-is-sold/photos/${id}/image${signWhatIsSoldPhotoQuery(id, { scope: 'staff' })}`;
};
