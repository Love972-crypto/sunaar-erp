import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client.js';

/* Photo URLs the API hands out. Owner decision OQ-17: every catalog photo,
   approved and ordered ones included, requires sign-in (U244), so there are
   only two routes, both short-lived signed links:
     /api/vendors/products/photos/:id?exp&sig   staff
     /api/vendor/products/photos/:id?exp&sig    the owning vendor
   A signed link loads in a plain <img>. When it fails (for example it has
   expired on a page left open) — or when a private URL has no signature —
   the photo loads as a blob through the shared axios client, which sends the
   bearer token. The server decides every time. An older unsigned
   /api/photos/:id URL (a page loaded before the change) now answers 404, so
   a signed-in viewer retries it once through the route for their account
   type (signedInFallbackFor). */
const PRIVATE_PHOTO = /^\/api(\/vendors?\/products\/photos\/[1-9]\d*)(\?[^#]*)?$/;
const PUBLIC_PHOTO = /^\/api\/photos\/([1-9]\d*)$/;

const normalizePhotoSrc = (src) => {
    if (typeof src !== 'string' || !src) return null;
    return src.startsWith('/uploads/') ? `/api${src}` : src;
};

const signedInAccountType = () => {
    try {
        return JSON.parse(localStorage.getItem('sunaar.user') || 'null')?.account_type || null;
    } catch {
        return null;
    }
};

/* A public URL 404s once its product is no longer approved (for example an
   order line whose product went back to draft). A signed-in viewer then
   retries once through the route for their account type. */
const signedInFallbackFor = (src) => {
    const match = PUBLIC_PHOTO.exec(src);
    if (!match) return null;
    const accountType = signedInAccountType();
    if (accountType === 'vendor') return `/vendor/products/photos/${match[1]}`;
    if (accountType === 'admin' || accountType === 'employee') return `/vendors/products/photos/${match[1]}`;
    return null;
};

/**
 * Resolve a vendor product photo URL into something an <img> can show.
 * Use it for any product photo rendered outside SafeProductImg (galleries,
 * PhotoLightbox) so signed links recover when they expire.
 *
 * Returns { src, state, onError }:
 *   state 'empty'   no URL
 *   state 'loading' a signed-in blob is being fetched (src is null)
 *   state 'ready'   put src in <img> and pass onError to it
 *   state 'failed'  the viewer cannot see this photo; show a placeholder
 * Object URLs are revoked when the photo changes or the component unmounts.
 */
export const useProductPhotoSrc = (rawSrc) => {
    const src = normalizePhotoSrc(rawSrc);
    const [failedSrc, setFailedSrc] = useState(null);
    const [blob, setBlob] = useState({ path: null, url: null, failed: false });

    const privateMatch = src ? PRIVATE_PHOTO.exec(src) : null;
    const signed = Boolean(privateMatch?.[2] && /[?&]sig=/.test(privateMatch[2]));
    const directFailed = src !== null && failedSrc === src;

    let blobPath = null;
    if (privateMatch && (!signed || directFailed)) blobPath = privateMatch[1];
    else if (!privateMatch && directFailed && src) blobPath = signedInFallbackFor(src);

    useEffect(() => {
        if (!blobPath) return undefined;
        let active = true;
        let objectUrl = null;
        const controller = new AbortController();
        setBlob({ path: blobPath, url: null, failed: false });
        api.get(blobPath, { responseType: 'blob', signal: controller.signal })
            .then(({ data }) => {
                if (!active) return;
                objectUrl = URL.createObjectURL(data);
                setBlob({ path: blobPath, url: objectUrl, failed: false });
            })
            .catch(() => {
                if (active) setBlob({ path: blobPath, url: null, failed: true });
            });
        return () => {
            active = false;
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [blobPath]);

    const onError = useCallback(() => {
        if (blobPath) setBlob({ path: blobPath, url: null, failed: true });
        else if (src) setFailedSrc(src);
    }, [blobPath, src]);

    if (!src) return { src: null, state: 'empty', onError };
    if (blobPath) {
        const current = blob.path === blobPath ? blob : null;
        if (current?.failed) return { src: null, state: 'failed', onError };
        if (!current?.url) return { src: null, state: 'loading', onError };
        return { src: current.url, state: 'ready', onError, fromBlob: true };
    }
    if (directFailed) return { src: null, state: 'failed', onError };
    return { src, state: 'ready', onError, fromBlob: false };
};

/**
 * Vendor product image with a built-in fallback. If the image cannot load
 * (missing file, or a product the viewer may not see) we hide the broken
 * icon and render a "No photo" placeholder in the same box. While a
 * signed-in photo is loading the box stays empty and aria-busy.
 *
 * Props: src, alt, className, onClick, loading, ...rest pass through to <img>.
 * If src is empty / null we render the placeholder directly.
 */
export const SafeProductImg = ({
    src, alt, className = '', onClick, loading = 'lazy',
    placeholderText = 'No photo', ...rest
}) => {
    const photo = useProductPhotoSrc(src);

    const placeholder = (text, busy = false) => (
        <div className={`safe-img safe-img--empty ${className}`}
             onClick={onClick}
             role={onClick ? 'button' : undefined}
             tabIndex={onClick ? 0 : undefined}
             aria-busy={busy || undefined}>
            <span>{text}</span>
        </div>
    );

    if (photo.state === 'loading') return placeholder('', true);
    if (photo.state !== 'ready') return placeholder(placeholderText);

    return (
        <img
            src={photo.src}
            alt={alt || ''}
            loading={photo.fromBlob ? undefined : loading}
            onClick={onClick}
            onError={photo.onError}
            className={className}
            {...rest}
        />
    );
};

export default SafeProductImg;
