import { useEffect, useRef, useState } from 'react';
import {
    motion,
    useMotionValue,
    useAnimationControls,
    useReducedMotion,
    animate,
} from 'framer-motion';
import { compactRs } from '../../utils/numberFormat.js';

/* Count-up the rupee amount using the SAME unit (Cr / L / k) as the
 * final target. Prevents the unit from jumping during the tween
 * (e.g. "₹5 K" → "₹5 L" → "₹5 Cr") which would feel like noise on a
 * CEO dashboard. The eye should see digits move, not units flicker. */
const formatLocked = (current, finalAbs, precision = 2) => {
    const abs  = Math.abs(current);
    const sign = current < 0 ? '-' : '';
    let unit, scale;
    if (finalAbs >= 1_00_00_000)      { unit = 'Cr'; scale = 1_00_00_000; }
    else if (finalAbs >= 1_00_000)    { unit = 'L';  scale = 1_00_000;    }
    else if (finalAbs >= 1_000)       { unit = 'k';  scale = 1_000;       }
    else                              { unit = '';   scale = 1;            }

    const v = abs / scale;
    const body = unit
        ? v.toFixed(precision).replace(/\.?0+$/, '')
        : String(Math.round(v));
    return `${sign}${body}${unit ? ' ' + unit : ''}`;
};

const EASE_IOS = [0.32, 0.72, 0, 1];

/* Rupee value that animates from previous → next on every change.
 * - First mount: 0 → target (count-up reveal).
 * - Update    : prev_target → new_target (delta is perceptible).
 * - Container : brief scale pulse (1.025 → 1) to confirm "data changed".
 *
 * Respects prefers-reduced-motion (sets the final value instantly with
 * no tween). The wrapper exposes `className`, `title`, and `style` so
 * callers can drop it inside any existing `.value` div without losing
 * the full-rupee tooltip pattern. */
export const AnimatedRupee = ({
    value,
    animateValue = true,
    duration = 0.7,
    className,
    title,
    style,
}) => {
    const reduce = useReducedMotion();
    const target  = Number(value) || 0;
    const finalAbs = Math.abs(target);

    const mv = useMotionValue(0);
    const [display, setDisplay] = useState(() => `₹${formatLocked(0, finalAbs)}`);
    const controls = useAnimationControls();
    const prevTarget = useRef(null);

    /* Subscribe once: any change in the motion value re-formats the
     * display string against the *target's* locked unit. */
    useEffect(() => {
        const unsub = mv.on('change', (latest) => {
            setDisplay(`₹${formatLocked(latest, finalAbs)}`);
        });
        return unsub;
    }, [mv, finalAbs]);

    /* Drive the tween whenever the incoming target changes. */
    useEffect(() => {
        const prev = prevTarget.current;
        prevTarget.current = target;

        if (reduce || !animateValue) {
            controls.stop();
            controls.set({ scale: 1 });
            mv.set(target);
            setDisplay(`₹${formatLocked(target, finalAbs)}`);
            return undefined;
        }

        const ctrl = animate(mv, target, { duration, ease: EASE_IOS });

        /* Skip the pulse on the very first paint — the count-up itself
         * is already the "appear" cue. Only flash on subsequent
         * data changes. */
        if (prev !== null && prev !== target) {
            controls.start({
                scale: [1.025, 1],
                transition: { duration: 0.25, ease: EASE_IOS },
            });
        }

        return () => ctrl.stop();
    }, [target, duration, reduce, animateValue, mv, finalAbs, controls]);

    return (
        <motion.span
            className={className}
            title={title}
            animate={controls}
            style={{
                display: 'inline-block',
                fontVariantNumeric: 'tabular-nums',
                ...style,
            }}
        >
            {!animateValue ? compactRs(target) : reduce ? `₹${formatLocked(target, finalAbs)}` : display}
        </motion.span>
    );
};

export default AnimatedRupee;
