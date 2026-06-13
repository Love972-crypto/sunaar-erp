import './brand-loader.css';

/* BrandLoader — THE loading state for the whole app (Anvatrix brand).
 *
 * One shared component, used everywhere something waits:
 *   • app boot / session check   → <BrandLoader fullscreen label="Preparing your session…" />
 *   • route (page) switches      → Suspense fallback in App.jsx
 *   • data loading inside a page → <BrandLoader label="Loading sales…" /> (inline block)
 *
 * Lightweight by design (SVG + CSS only — no canvas/WebGL) so it can mount
 * and unmount dozens of times without cost. The heavy particle intro lives
 * separately in AnvatrixIntro.jsx (login hero only).
 */
export const BrandLoader = ({
    label = 'Loading…',
    fullscreen = false,
    size = 'md',          // sm | md | lg
    className = '',
}) => (
    <div
        className={[
            'brand-loader',
            fullscreen ? 'brand-loader--fullscreen' : '',
            `brand-loader--${size}`,
            className,
        ].filter(Boolean).join(' ')}
        role="status"
        aria-live="polite"
    >
        <div className="brand-loader__stage">
            <span className="brand-loader__ring" aria-hidden />
            <img
                className="brand-loader__logo"
                src="/brand/anvatrix.svg"
                alt=""
                draggable="false"
            />
        </div>
        {label && <p className="brand-loader__label">{label}</p>}
    </div>
);

export default BrandLoader;
