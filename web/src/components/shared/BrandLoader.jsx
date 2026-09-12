import './brand-loader.css';
import { useInitialPageLoad } from '../../context/PageLoadingContext.jsx';

/* Branding belongs to session/route entry. Legacy inline consumers keep their
 * local geometry and status text, but use a quiet skeleton for later actions. */
export const BrandLoader = ({
    label = 'Loading…',
    fullscreen = false,
    page = false,        // Only PageLoadBoundary owns the initial page-data gate.
    size = 'md',          // sm | md | lg
    className = '',
}) => {
    useInitialPageLoad(!fullscreen && !page, 'legacy');
    const branded = fullscreen || page;
    return (
    <div
        className={[
            'brand-loader',
            fullscreen ? 'brand-loader--fullscreen' : '',
            page ? 'brand-loader--page' : '',
            !branded ? 'brand-loader--inline' : '',
            `brand-loader--${size}`,
            className,
        ].filter(Boolean).join(' ')}
        role="status"
        aria-live="polite"
    >
        {branded ? <div className="brand-loader__stage">
            <span className="brand-loader__ring" aria-hidden />
            <img
                className="brand-loader__logo"
                src="/brand/anvatrix.svg"
                alt=""
                draggable="false"
            />
        </div> : <div className="brand-loader__skeleton" aria-hidden="true">
            <span /><span /><span />
        </div>}
        {label && <p className="brand-loader__label">{label}</p>}
    </div>
    );
};

export default BrandLoader;
