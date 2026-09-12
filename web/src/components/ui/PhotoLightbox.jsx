import { useEffect, useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconChevR, IconChevD } from './Icons.jsx';
import { useModalFocus } from '../../hooks/useModalFocus.js';

/**
 * Full-screen image viewer with backdrop dim + click-outside / Escape close.
 *
 * Two modes:
 *   1. Single image:  pass `src` (string).
 *   2. Gallery:       pass `photos` (array of { url, alt? }) + controlled
 *                     `index` + `onIndexChange` for prev/next nav.
 *
 * Either mode also accepts `alt` and `caption` for the visible labels.
 */
export const PhotoLightbox = ({
    open, onClose,
    src, alt = '', caption,
    photos, index = 0, onIndexChange,
}) => {
    const gallery = Array.isArray(photos) && photos.length > 0;
    const total   = gallery ? photos.length : (src ? 1 : 0);
    const safeIdx = Math.max(0, Math.min(index, total - 1));
    const current = gallery ? photos[safeIdx] : { url: src, alt };
    const currentUrl = typeof current?.url === 'string' && current.url.startsWith('/uploads/')
        ? `/api${current.url}`
        : current?.url;
    /* Track 404 per-URL so we can swap a broken <img> for a clean
       "photo missing" message instead of the browser's broken-icon glyph. */
    const [failedUrl, setFailedUrl] = useState(null);
    const isMissing = failedUrl && failedUrl === currentUrl;
    const dialogRef = useRef(null);
    useModalFocus({ open: Boolean(open && currentUrl), surfaceRef: dialogRef, onClose });

    const goPrev = useCallback(() => {
        if (!gallery || total <= 1) return;
        onIndexChange?.((safeIdx - 1 + total) % total);
    }, [gallery, total, safeIdx, onIndexChange]);

    const goNext = useCallback(() => {
        if (!gallery || total <= 1) return;
        onIndexChange?.((safeIdx + 1) % total);
    }, [gallery, total, safeIdx, onIndexChange]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e) => {
            if (e.defaultPrevented) return;
            if (e.key === 'ArrowLeft')  goPrev();
            else if (e.key === 'ArrowRight') goNext();
        };
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('keydown', onKey);
        };
    }, [open, onClose, goPrev, goNext]);

    if (!open || !currentUrl) return null;

    return createPortal(
        <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={current.alt || 'Image preview'}
            onClick={onClose}
            style={{
                position: 'fixed', inset: 0, zIndex: 'var(--z-modal)',
                background: 'rgba(10, 9, 8, 0.86)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                padding: 'clamp(12px, 4vw, 32px)',
            }}
        >
            <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onClose?.(); }}
                aria-label="Close"
                style={{
                    position: 'absolute', top: 18, right: 18,
                    width: 'var(--touch-target)', height: 'var(--touch-target)', borderRadius: 'var(--radius-pill)',
                    border: 0, background: 'rgba(255,255,255,0.16)', color: '#fff',
                    cursor: 'pointer', display: 'inline-flex',
                    alignItems: 'center', justifyContent: 'center',
                    backdropFilter: 'blur(8px)',
                }}
            >
                <IconX size={18} />
            </button>

            {gallery && total > 1 && (
                <>
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); goPrev(); }}
                        aria-label="Previous photo"
                        style={navBtnStyle('left')}
                    >
                        <span style={{ display: 'inline-block', transform: 'scaleX(-1)' }}>
                            <IconChevR size={18} />
                        </span>
                    </button>
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); goNext(); }}
                        aria-label="Next photo"
                        style={navBtnStyle('right')}
                    >
                        <IconChevR size={18} />
                    </button>
                </>
            )}

            <figure
                onClick={(e) => e.stopPropagation()}
                style={{
                    margin: 0, maxWidth: '92vw', maxHeight: '88vh',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12,
                }}
            >
                {isMissing ? (
                    /* Image 404'd — show a clean "photo missing" panel instead
                       of letting the browser draw its broken-img glyph. */
                    <div style={{
                        width: 'min(92vw, 520px)',
                        minHeight: 280,
                        borderRadius: 12,
                        background: 'rgba(255,255,255,0.06)',
                        border: '1px dashed rgba(255,255,255,0.25)',
                        display: 'flex', flexDirection: 'column',
                        alignItems: 'center', justifyContent: 'center',
                        gap: 8, padding: 24, color: 'rgba(255,255,255,0.85)',
                        textAlign: 'center',
                    }}>
                        <div style={{ fontSize: 16, fontWeight: 600 }}>Photo missing</div>
                        <div style={{ fontSize: 12, opacity: 0.7, maxWidth: 360, lineHeight: 1.5 }}>
                            The file is no longer on the server. Open the product and
                            re-upload it to fix.
                        </div>
                    </div>
                ) : (
                    <img
                        src={currentUrl}
                        alt={current.alt || alt || 'Photo'}
                        onError={() => setFailedUrl(currentUrl)}
                        style={{
                            maxWidth: '92vw', maxHeight: gallery ? '78vh' : '84vh',
                            objectFit: 'contain',
                            borderRadius: 12,
                            boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
                            background: '#fff',
                        }}
                    />
                )}
                {(caption || current.caption || (gallery && total > 1)) && (
                    <figcaption style={{
                        fontFamily: 'inherit', fontSize: 13, color: 'rgba(255,255,255,0.86)',
                        textAlign: 'center', maxWidth: '80vw',
                    }}>
                        {caption || current.caption}
                        {gallery && total > 1 && (
                            <span style={{ marginLeft: caption || current.caption ? 12 : 0, opacity: 0.7 }}>
                                {safeIdx + 1} / {total}
                            </span>
                        )}
                    </figcaption>
                )}
            </figure>
        </div>,
        document.body,
    );
};

const navBtnStyle = (side) => ({
    position: 'absolute',
    top: '50%',
    transform: 'translateY(-50%)',
    [side]: 18,
    width: 44, height: 44, borderRadius: 999,
    border: 0, background: 'rgba(255,255,255,0.16)', color: '#fff',
    cursor: 'pointer', display: 'inline-flex',
    alignItems: 'center', justifyContent: 'center',
    backdropFilter: 'blur(8px)',
});

export default PhotoLightbox;
