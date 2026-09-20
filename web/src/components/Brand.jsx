/* Brand mark — pure typography only. No logo, no tile, no monogram.
 * The sidebar head renders <BrandMark className="sb-brand" />, so there is
 * one brand markup in the app. */

const brandClass = (...names) => names.filter(Boolean).join(' ');

export const BrandMark = ({ className = '' }) => (
    <div className={brandClass('brand', className)}>
        <div className="brand-line">Sunaar The Jeweller</div>
        <div className="brand-rule" aria-hidden />
    </div>
);

export const BrandMini = ({ className = '' }) => (
    <div className={brandClass('brand', 'brand-mini', className)}>
        <span className="brand-line">Sunaar The Jeweller</span>
    </div>
);
