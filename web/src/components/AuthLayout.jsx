/* Auth canvas — Anvatrix visual language.
 *
 * Desktop: split layout — LEFT is a deep-indigo brand hero running the
 * Anvatrix particle intro (lazy-loaded three.js) with partnership copy;
 * RIGHT is the light aurora canvas with the sign-in card. On mobile the
 * hero hides so the form always gets full priority.
 *
 * Motion follows docs/design-system/MOTION_SYSTEM.md: token eases only
 * (--ease-lux for the entrance cascade), durations from the scale,
 * staggered so ~3 elements animate at once, reduced-motion respected.
 *
 * Brand stays PURE TYPOGRAPHY for Sunaar (no logo — standing rule); the
 * animated mark on the hero is the ANVATRIX company logo, credited in copy.
 * Styles live in styles/auth.css under the .auth2 namespace. */

import { Suspense, lazy, useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

import { BrandLoader } from './shared/BrandLoader.jsx';

const AnvatrixIntro = lazy(() => import('./AnvatrixIntro.jsx'));

const EASE_LUX = [0.2, 0.8, 0.2, 1];

/* Only mount the heavy three.js intro when the hero is actually visible
   (≥1024px) — phones never pay for the chunk they can't see. */
const useWideScreen = () => {
    const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
    useEffect(() => {
        const mq = window.matchMedia('(min-width: 1024px)');
        const onChange = (e) => setWide(e.matches);
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);
    return wide;
};

export const AuthLayout = ({ eyebrow, title, sub, children, footer }) => {
    const wide = useWideScreen();
    const reduced = useReducedMotion();

    /* No small loader inside the hero. While the heavy intro (three.js chunk
       + logo) loads on wide screens, the FULLSCREEN splash covers the page;
       when the first frame renders, the splash lifts and the page reveals.
       4s safety cap so a failed asset can never strand the splash. */
    const [heroReady, setHeroReady] = useState(false);
    const revealed = !wide || heroReady;

    useEffect(() => {
        if (revealed) return undefined;
        const t = setTimeout(() => setHeroReady(true), 4000);
        return () => clearTimeout(t);
    }, [revealed]);

    /* Entrance: card rises once, its content cascades top-to-bottom.
       Reduced motion → opacity-only, near-instant. */
    const card = reduced
        ? {
            hidden: { opacity: 0 },
            show:   { opacity: 1, transition: { duration: 0.2, when: 'beforeChildren' } },
        }
        : {
            hidden: { opacity: 0, y: 18, scale: 0.985 },
            show:   {
                opacity: 1, y: 0, scale: 1,
                transition: {
                    duration: 0.4, ease: EASE_LUX,
                    when: 'beforeChildren', staggerChildren: 0.055, delayChildren: 0.02,
                },
            },
        };

    const item = reduced
        ? { hidden: { opacity: 0 }, show: { opacity: 1, transition: { duration: 0.2 } } }
        : {
            hidden: { opacity: 0, y: 12 },
            show:   { opacity: 1, y: 0, transition: { duration: 0.32, ease: EASE_LUX } },
        };

    return (
    <div className="auth2">
        {/* Fullscreen splash while the hero intro loads (wide screens only) */}
        <AnimatePresence>
            {!revealed && (
                <motion.div
                    key="auth-splash"
                    initial={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.32, ease: [0.32, 0.72, 0, 1] }}
                >
                    <BrandLoader fullscreen label="Loading…" />
                </motion.div>
            )}
        </AnimatePresence>

        <span className="auth2-topline" aria-hidden />

        {/* LEFT — Anvatrix brand hero (decorative; hidden on mobile) */}
        <aside className="auth2-hero" aria-hidden>
            <div className="auth2-hero-stage">
                {wide && (
                    <Suspense fallback={null}>
                        <AnvatrixIntro onReady={() => setHeroReady(true)} />
                    </Suspense>
                )}
            </div>
            <motion.div
                className="auth2-hero-copy"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 14 }}
                animate={revealed ? { opacity: 1, y: 0 } : {}}
                transition={{ duration: 0.4, ease: EASE_LUX, delay: 0.25 }}
            >
                <p className="auth2-hero-eyebrow">Anvatrix &times; Sunaar The Jeweller</p>
                <h2 className="auth2-hero-title">
                    Every showroom. Every number.{' '}
                    <span className="auth2-hero-title-accent">One console.</span>
                </h2>
                <p className="auth2-hero-sub">
                    Live reporting crafted by Anvatrix for the whole house &mdash;
                    from the owner&rsquo;s desk to the shop floor.
                </p>
                <span className="auth2-hero-rule" aria-hidden />
                <p className="auth2-hero-meta">Reports Console &middot; &copy; Anvatrix</p>
            </motion.div>
        </aside>

        {/* RIGHT — sign-in card on the light aurora canvas */}
        <div className="auth2-panel">
            <div className="auth2-bg" aria-hidden>
                <span className="auth2-wash auth2-wash--a" />
                <span className="auth2-wash auth2-wash--b" />
                <span className="auth2-wash auth2-wash--c" />
                <span className="auth2-plane auth2-plane--a" />
                <span className="auth2-plane auth2-plane--b" />
            </div>

            <main className="auth2-center">
                <motion.section
                    className="auth2-card"
                    aria-label="Sign in"
                    variants={card}
                    initial="hidden"
                    animate={revealed ? 'show' : 'hidden'}
                >
                    <header className="auth2-head">
                        {eyebrow && <motion.p className="auth2-eyebrow" variants={item}>{eyebrow}</motion.p>}
                        {title   && <motion.h1 className="auth2-title" variants={item}>{title}</motion.h1>}
                        {sub     && <motion.p className="auth2-sub" variants={item}>{sub}</motion.p>}
                    </header>

                    <motion.div variants={item}>{children}</motion.div>

                    {footer && <motion.footer className="auth2-foot" variants={item}>{footer}</motion.footer>}
                </motion.section>
            </main>
        </div>
    </div>
    );
};
