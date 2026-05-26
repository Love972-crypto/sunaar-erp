import { useState } from 'react';

/**
 * Vendor product image with a built-in fallback. If the image src 404s
 * (file deleted on disk while the DB row still references it) we hide
 * the broken icon and render a "No photo" placeholder in the same box.
 *
 * Props: src, alt, className, onClick, loading, ...rest pass through to <img>.
 * If src is empty / null we render the placeholder directly.
 */
export const SafeProductImg = ({
    src, alt, className = '', onClick, loading = 'lazy',
    placeholderText = 'No photo', ...rest
}) => {
    const [failed, setFailed] = useState(false);
    const resolvedSrc = typeof src === 'string' && src.startsWith('/uploads/')
        ? `/api${src}`
        : src;

    if (!resolvedSrc || failed) {
        return (
            <div className={`safe-img safe-img--empty ${className}`}
                 onClick={onClick}
                 role={onClick ? 'button' : undefined}
                 tabIndex={onClick ? 0 : undefined}>
                <span>{placeholderText}</span>
            </div>
        );
    }

    return (
        <img
            src={resolvedSrc}
            alt={alt || ''}
            loading={loading}
            onClick={onClick}
            onError={() => setFailed(true)}
            className={className}
            {...rest}
        />
    );
};

export default SafeProductImg;
