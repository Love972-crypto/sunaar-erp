import { useId } from 'react';

/** Authentication is immediately usable at every width; no decorative loading gate. */
export const AuthLayout = ({ eyebrow, title, sub, children, footer }) => {
    const titleId = useId();
    return (
        <div className="auth2">
            <div className="auth2-panel">
                <main className="auth2-center">
                    <section className="auth2-card" aria-labelledby={titleId}>
                        <p className="auth2-brand">Sunaar The Jeweller</p>
                        <header className="auth2-head">
                            {eyebrow && <p className="auth2-eyebrow">{eyebrow}</p>}
                            <h1 id={titleId} className="auth2-title">{title}</h1>
                            {sub && <p className="auth2-sub">{sub}</p>}
                        </header>
                        {children}
                        {footer && <footer className="auth2-foot">{footer}</footer>}
                        <p className="auth2-credit">Created by <strong>Anvatrix</strong></p>
                    </section>
                </main>
            </div>
        </div>
    );
};
