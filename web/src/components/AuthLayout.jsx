/* Minimal centred glass shell on warm pearl canvas. */

import { BrandMark } from './Brand.jsx';

export const AuthLayout = ({ eyebrow, title, sub, children, footer }) => (
    <div className="stage">
        <span className="orb-aux" aria-hidden />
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
