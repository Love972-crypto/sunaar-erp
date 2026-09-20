import { BrandMark } from '../Brand.jsx';
import './brand-loader.css';

/* BrandLoader — the app-level wait state (Sunaar typographic brand).
 *
 * Contract (W7-02; owner decision OQ-18, 14-Sep-2026). Two uses only:
 *   • session boot            → <BrandLoader fullscreen label="Preparing your session…" />
 *                               (ProtectedRoute)
 *   • route (page chunk) load → the Suspense fallback in App.jsx
 *
 * Data loading inside a page is NOT a BrandLoader. Pages render a
 * layout-matched skeleton that holds the final layout height (STATE_PATTERNS,
 * AGENTS rule 12): SectionCard `loading` for sections, AppDataTable `loading`
 * (TableSkeleton) for tables, EntitySkeletonList for card lists and the
 * KpiCard skeleton for KPI rows. The inline (non-fullscreen) render still
 * works so the pages that have not migrated yet keep a loading state; do not
 * add new in-page uses.
 *
 * Brand renders as typography only (AGENTS rule 4): the shared BrandMark on
 * the fullscreen splash, hidden from assistive tech because the status label
 * is what gets announced. No logo, no canvas/WebGL; CSS only, cheap to mount.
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
        <div className="brand-loader__stage" aria-hidden="true">
            <span className="brand-loader__ring" />
        </div>
        {label && <p className="brand-loader__label">{label}</p>}
        {fullscreen && (
            <div className="brand-loader__wordmark" aria-hidden="true">
                <BrandMark className="brand-loader__brand" />
            </div>
        )}
    </div>
);

export default BrandLoader;
