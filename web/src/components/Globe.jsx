import { useEffect, useRef, useState } from 'react';
import createGlobe from 'cobe';

const DEFAULT_WIDTH = 480;
const ROTATION_STEP = 0.0018;
const DRAG_SENSITIVITY = 180;
const GLOBE_THETA = 0.12;

export const Globe = ({ size = 520 }) => {
    const canvasRef = useRef(null);
    const phiRef = useRef(0);
    const pointerInteracting = useRef(false);
    const pointerInteractionMovement = useRef(0);
    const dragStartRef = useRef({ x: 0, movement: 0 });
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
            diffuse: 1.25,
            mapSamples: 18000,
            mapBrightness: 8,
            /* Visible-on-cream palette. baseColor controls the LAND
             * dots — needs to be dark/saturated enough to read against
             * the warm body background. Earlier cream-on-cream was
             * the reason the globe looked empty. */
            baseColor: [0.58, 0.43, 0.22],          // muted gold-brown dot grid
            glowColor: [0.92, 0.78, 0.56],          // soft theme halo
            markers: [],
        });

        const renderFrame = () => {
            if (!alive) return;
            const w = getCanvasWidth();
            globe.update({
                width: w * 2,
                height: w * 2,
                phi: phiRef.current + pointerInteractionMovement.current,
                theta: GLOBE_THETA,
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
            movement: pointerInteractionMovement.current,
        };
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.currentTarget.style.cursor = 'grabbing';
    };
    const onPointerUp = (e) => {
        pointerInteracting.current = false;
        if (e?.currentTarget?.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (canvasRef.current) canvasRef.current.style.cursor = 'grab';
    };
    const onPointerMove = (e) => {
        if (!pointerInteracting.current || e.clientX === undefined) return;
        const delta = e.clientX - dragStartRef.current.x;
        pointerInteractionMovement.current = dragStartRef.current.movement + (delta / DRAG_SENSITIVITY);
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
                aria-hidden
            />
        </div>
    );
};

export default Globe;
