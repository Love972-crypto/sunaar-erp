import { Button } from '../../anvatrix/Button.jsx';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconChevR } from './Icons.jsx';

import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { useCompactView } from '../shared/useCompactView.js';
import { useProductPhotoSrc } from '../vendor/SafeProductImg.jsx';

/* The shown photo. Vendor product photos are signed links (owner decision
   OQ-17: they require sign-in), so the URL is resolved through
   useProductPhotoSrc: an expired or unsigned link recovers through a
   signed-in blob, and only a photo the viewer really cannot see reads
   "Photo unavailable". Any other image URL loads as a plain <img>. Keyed by
   the parent on URL and retry count, so a retry starts from a clean state. */
const LightboxImage = ({ url, alt, onRetry }) => {
  const photo = useProductPhotoSrc(url);
  const [loadedSrc, setLoadedSrc] = useState(null);
  if (photo.state === 'failed' || photo.state === 'empty') {
    return <div className="photo-lightbox__state" role="status"><strong>Photo unavailable</strong><p>The image could not be loaded.</p>
            <Button label="Retry photo" variant="secondary" onClick={onRetry} /></div>;
  }
  const loading = photo.state === 'loading' || loadedSrc !== photo.src;
  return <div className="photo-lightbox__image" aria-busy={loading}>
        {loading && <span className="photo-lightbox__loading" role="status">Loading photo…</span>}
        {photo.src && <img src={photo.src} alt={alt} onLoad={() => setLoadedSrc(photo.src)} onError={photo.onError} />}
    </div>;
};

// Single photo or controlled gallery; the shared dialog owns focus, Escape and scroll.
export const PhotoLightbox = ({ open, onClose, src, alt = '', caption, photos, index = 0, onIndexChange }) => {
  const gallery = Array.isArray(photos) && photos.length > 0;
  const total = gallery ? photos.length : src ? 1 : 0;
  const safeIndex = Math.max(0, Math.min(index, total - 1));
  const current = gallery ? photos[safeIndex] : { url: src, alt };
  const url = typeof current?.url === 'string' && current.url ? current.url : null;
  const [retry, setRetry] = useState(0);
  const containerRef = useRef(null);
  const closeRef = useRef(null);
  const compact = useCompactView();
  const shown = Boolean(open && url);
  useDialogFocus({ open: shown, containerRef, onClose });
  const navigate = (direction) => {if (gallery && total > 1) onIndexChange?.((safeIndex + direction + total) % total);};
  if (!shown) return null;
  const onRetry = () => {setRetry((count) => count + 1);requestAnimationFrame(() => closeRef.current?.focus());};
  const sheet = compact;
  return createPortal(
    <div
      className={`ax-scrim ax-overlay photo-lightbox${sheet ? ' ax-scrim-sheet' : ''}`}
      data-state="open"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
        <div
          className={`ax-modal photo-lightbox__panel${sheet ? ' ax-modal-sheet' : ''}`}
          ref={containerRef}
          role="dialog"
          aria-modal="true"
          aria-label={current.alt || alt || 'Image preview'}
          tabIndex={-1}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.isComposing) return;
            if (event.key === 'ArrowLeft') {event.preventDefault();navigate(-1);}
            if (event.key === 'ArrowRight') {event.preventDefault();navigate(1);}
          }}
        >
            {sheet ? <div className="ax-sheet-grip" aria-hidden="true" /> : null}
            <header className="ax-modal-head photo-lightbox__head">
                <strong className="ax-modal-title">{caption || current.caption || 'Photo preview'}</strong>
                <Button label="Close" ref={closeRef} variant="ghost" onClick={onClose} icon={<IconX size={18} />} />
            </header>
            <figure className="ax-modal-body photo-lightbox__figure">
                <LightboxImage key={`${url}#${retry}`} url={url} alt={current.alt || alt || 'Photo'} onRetry={onRetry} />
                {gallery && total > 1 && <figcaption className="photo-lightbox__navigation">
                    <Button label="Previous" variant="secondary" onClick={() => navigate(-1)} aria-label="Previous photo" icon={<span className="photo-lightbox__previous"><IconChevR size={18} /></span>} />
                    <span aria-live="polite">{safeIndex + 1} / {total}</span>
                    <Button label="Next" variant="secondary" onClick={() => navigate(1)} aria-label="Next photo" icon={<IconChevR size={18} />} />
                </figcaption>}
            </figure>
        </div>
    </div>,
    document.body,
  );
};
export default PhotoLightbox;
