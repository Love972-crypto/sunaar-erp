/* Split auth layout — animated globe on the left, glass card on the right.
 * On mobile the globe collapses to a soft halo behind the card so the form
 * always gets full priority. */

import { BrandMark } from './Brand.jsx';
import { Globe } from './Globe.jsx';

export const AuthLayout = ({ eyebrow, title, sub, children, footer }) => (
    <div className="stage auth-split">
        <span className="orb-aux" aria-hidden />

        {/* LEFT — Globe + welcome copy. Decorative on mobile, primary on desktop. */}
        <aside className="auth-hero" aria-hidden>
            <div className="auth-hero-inner">
                <Globe size={520} />
                <div className="auth-hero-copy">
                    <p className="auth-hero-eyebrow">Sunaar The Jeweller</p>
                    <h2 className="auth-hero-title">Run your jewellery operations with clarity.</h2>
                    <p className="auth-hero-sub">
                        Stock, sales, payments and reports from every showroom — in one console.
                    </p>
                </div>
            </div>
        </aside>

        {/* RIGHT — sign-in card. */}
        <div className="auth-center">
            <div className="auth-card glass rise d1">
                <header className="auth-head">
                    <BrandMark />
                    {eyebrow && <div className="step rise d2">{eyebrow}</div>}
                    {title   && <h1 className="title rise d2">{title}</h1>}
                    {sub     && <p className="sub rise d3">{sub}</p>}
                </header>

                <div className="rise d3">{children}</div>

                {footer && <div className="footnote rise d4">{footer}</div>}
            </div>
        </div>
    </div>
);
