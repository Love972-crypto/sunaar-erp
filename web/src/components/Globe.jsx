import { useEffect, useRef, useState } from 'react';
import createGlobe from 'cobe';

const DEFAULT_WIDTH = 480;
const ROTATION_STEP = 0.0018;
const DRAG_SENSITIVITY_X = 180;
const DRAG_SENSITIVITY_Y = 220;
const FULL_TURN = Math.PI * 2;
/* theta = vertical camera tilt.
 *   0     = equator perfectly horizontal (mathematically straight)
 *   > 0   = looking DOWN on globe (north pole towards viewer)
 *   < 0   = looking UP at globe (north pole away from viewer)
 * User feedback: at theta=0 the globe visually reads as "leaning
 * forward toward the camera" because Africa's dense dot mass at the
 * north side gives it visual weight up-front. Slight NEGATIVE compensation
 * lifts the north pole back so it reads as bolt-upright to the eye. */
const GLOBE_THETA = -0.08;

const wrapRadians = (value) => {
    const wrapped = value % FULL_TURN;
    return wrapped < 0 ? wrapped + FULL_TURN : wrapped;
};

export const Globe = ({ size = 520 }) => {
    const canvasRef = useRef(null);
    const phiRef = useRef(0);
    const thetaRef = useRef(GLOBE_THETA);
    const pointerInteracting = useRef(false);
    const dragStartRef = useRef({ x: 0, y: 0, phi: 0, theta: GLOBE_THETA });
    const renderFrameRef = useRef(null);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        if (!canvasRef.current) return undefined;

        const canvas = canvasRef.current;
        const host = canvas.parentElement;
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let animationFrame;
        let readyTimer;
        let alive = true;

        /* Measure on the next animation frame so the canvas has been
         * laid out (offsetWidth is sometimes 0 on first useEffect tick
         * inside a freshly-mounted grid cell). */
        let width = canvas.offsetWidth || DEFAULT_WIDTH;

        const getCanvasWidth = () => canvas.offsetWidth || width || DEFAULT_WIDTH;

        const onResize = () => {
            width = getCanvasWidth();
            renderFrameRef.current?.();
        };
        window.addEventListener('resize', onResize);

        const globe = createGlobe(canvas, {
            devicePixelRatio: 2,
            width: (width || DEFAULT_WIDTH) * 2,
            height: (width || DEFAULT_WIDTH) * 2,
            phi: 0,
            theta: GLOBE_THETA,
            dark: 0,
            diffuse: 1.4,
            mapSamples: 22000,
            mapBrightness: 11,
            /* Brighter, more saturated gold dots so the continents
             * actually read against the warm cream stage. Halo also
             * pushed warmer so the globe feels like a glowing gem,
             * not a faded sticker. */
            baseColor: [0.75, 0.55, 0.22],          // saturated gold dot grid
            glowColor: [0.98, 0.84, 0.58],          // warm honey halo
            markers: [],
        });

        const renderFrame = () => {
            if (!alive) return;
            const w = getCanvasWidth();
            globe.update({
                width: w * 2,
                height: w * 2,
                phi: phiRef.current,
                theta: thetaRef.current,
            });
        };

        renderFrameRef.current = renderFrame;

        const tick = () => {
            if (!alive) return;
            if (!pointerInteracting.current && !reduceMotion) {
                phiRef.current += ROTATION_STEP;
            }
            renderFrame();
            if (!reduceMotion) {
                animationFrame = requestAnimationFrame(tick);
            }
        };

        animationFrame = requestAnimationFrame(tick);

        /* Fade in once the canvas has painted. */
        readyTimer = setTimeout(() => {
            if (alive) setReady(true);
        }, 60);

        return () => {
            alive = false;
            cancelAnimationFrame(animationFrame);
            clearTimeout(readyTimer);
            renderFrameRef.current = null;
            globe.destroy();
            if (host && canvas.parentElement && canvas.parentElement !== host) {
                const cobeHost = canvas.parentElement;
                host.appendChild(canvas);
                cobeHost.remove();
            }
            window.removeEventListener('resize', onResize);
        };
    }, []);

    /* Drag-to-spin interaction. */
    const onPointerDown = (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        pointerInteracting.current = true;
        dragStartRef.current = {
            x: e.clientX,
            y: e.clientY,
            phi: phiRef.current,
            theta: thetaRef.current,
        };
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.currentTarget.classList.add('is-dragging');
    };
    const onPointerUp = (e) => {
        pointerInteracting.current = false;
        if (e?.currentTarget?.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        e?.currentTarget?.classList.remove('is-dragging');
    };
    const onPointerMove = (e) => {
        if (!pointerInteracting.current || e.clientX === undefined || e.clientY === undefined) return;
        const deltaX = e.clientX - dragStartRef.current.x;
        const deltaY = e.clientY - dragStartRef.current.y;
        phiRef.current = dragStartRef.current.phi + (deltaX / DRAG_SENSITIVITY_X);
        thetaRef.current = wrapRadians(dragStartRef.current.theta + (deltaY / DRAG_SENSITIVITY_Y));
        renderFrameRef.current?.();
    };
    const onDoubleClick = () => {
        phiRef.current = 0;
        thetaRef.current = GLOBE_THETA;
        renderFrameRef.current?.();
    };

    const globeSize = typeof size === 'number' ? `${size}px` : size;

    return (
        <div className="globe-wrap" style={{ '--globe-size': globeSize }}>
            <canvas
                ref={canvasRef}
                className={`globe-canvas${ready ? ' is-ready' : ''}`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onLostPointerCapture={onPointerUp}
                onDoubleClick={onDoubleClick}
                aria-hidden
            />
        </div>
    );
};

export default Globe;
