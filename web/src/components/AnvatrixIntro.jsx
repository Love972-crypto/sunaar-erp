/* AnvatrixIntro — the owner's particle-assembly brand animation, ported from
 * the standalone Three.js piece (Downloads/index (9).html) into a container-
 * sized React component.
 *
 * Timeline: particles fly in from a scatter sphere doing exactly ONE 360°
 * spin that decelerates to face-on → brief hold → the crisp logo fades in →
 * particles collapse onto the flat logo and sink into it. Cursor gives a
 * gentle parallax tilt + local scatter. Bloom haloes the particles only; the
 * crisp logo is drawn AFTER bloom so it stays razor sharp. The canvas keeps
 * a real alpha channel (alpha-from-glow shader) so it composites over any
 * background — here, the dark login hero.
 *
 * Heavy (three.js) — ALWAYS lazy-load this component. The lightweight
 * loading state for the rest of the app is shared/BrandLoader.jsx.
 */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { EffectComposer }  from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }      from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass }      from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass }      from 'three/addons/postprocessing/ShaderPass.js';

const CONFIG = {
    logoSrc: '/brand/anvatrix-logo.png',

    /* sampling (density) — lower step = more particles */
    samplingStep: 4,
    brightnessThreshold: 38,

    particleSize: 3,
    depth: 48,
    logoWorldSize: 360,

    /* assembly + one decelerating spin */
    assembleDuration: 4.4,
    assembleStagger: 2.0,
    scatterRadius: 850,
    spinTurns: 1,
    spinDirection: 1,
    spinDuration: 6,

    /* reveal + merge */
    revealHold: 0.35,
    revealDuration: 1.0,
    mergeGap: 0.15,
    mergeDuration: 1.2,

    /* idle */
    shimmer: 1.4,
    shimmerSpeed: 1.3,

    /* cursor */
    mouseParallax: 0.16,
    cursorScatterRadius: 58,
    cursorScatterStrength: 30,

    /* glow */
    bloomStrength: 1.15,
    bloomRadius: 0.93,
    bloomThreshold: 0.26,

    fogNear: 360,
    fogFar: 1100,
    cameraZ: 480,

    /* how far the camera frames the logo — higher = smaller logo on screen.
       1.05 ≈ edge-to-edge; 1.6 ≈ medium (owner asked for medium). */
    cameraFit: 1.6,
};

const TWO_PI = Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const easeOutCubic   = (x) => 1 - Math.pow(1 - x, 3);
const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeInOutSine  = (x) => -(Math.cos(Math.PI * x) - 1) / 2;

const AlphaFromGlowShader = {
    uniforms: { tDiffuse: { value: null } },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            float lum = max(c.r, max(c.g, c.b));
            float a   = clamp(pow(lum, 0.62), 0.0, 1.0);
            gl_FragColor = vec4(c.rgb, a);
        }
    `,
};

const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('logo image load failed'));
    img.src = src;
});

const makeSprite = () => {
    const s = 64;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0.0,  'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.85)');
    g.addColorStop(1.0,  'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
};

export const AnvatrixIntro = ({ src = CONFIG.logoSrc, fit = CONFIG.cameraFit, className = '', onReady }) => {
    const hostRef = useRef(null);
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return undefined;

        const cfg = { ...CONFIG, logoSrc: src, cameraFit: fit };
        let readyFired = false;
        const fireReady = () => {
            if (readyFired) return;
            readyFired = true;
            onReadyRef.current?.();
        };

        /* perf + a11y tuning (from the original autoTune) */
        const small  = Math.min(window.innerWidth, window.innerHeight) < 700;
        const mobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
        if (small || mobile) cfg.samplingStep = Math.max(cfg.samplingStep, 6);
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            cfg.shimmer = 0;
            cfg.spinTurns = 0;
        }

        let renderer, scene, camera, composer, bloomPass;
        let spinGroup, tiltGroup;
        let points = null, geometry = null, material = null, sprite = null;
        let overlayScene = null, overlayTilt = null, revealMesh = null;
        let logoImage = null;

        let starts, delays, seeds, basePositions;
        let particleCount = 0;

        const clock = new THREE.Clock();
        let elapsed = 0;
        let assembleStart = 0, revealStart = 0, revealEnd = 0, mergeStart = 0;

        const mouse = new THREE.Vector2(0, 0);
        const mouseTarget = new THREE.Vector2(0, 0);
        const ndc = new THREE.Vector2(0, 0);
        const raycaster = new THREE.Raycaster();
        const planeZ = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
        const cursorWorld = new THREE.Vector3();
        const localCursor = new THREE.Vector3();
        const invMatrix = new THREE.Matrix4();
        let cursorActive = false;

        const _col = new THREE.Color();
        let raf = 0;
        let disposed = false;

        const sizeOf = () => ({
            w: Math.max(1, host.clientWidth),
            h: Math.max(1, host.clientHeight),
        });

        const sampleLogo = (img) => {
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;
            const cnv = document.createElement('canvas');
            cnv.width = w; cnv.height = h;
            const ctx = cnv.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, w, h).data;

            const step = Math.max(1, Math.floor(cfg.samplingStep));
            const thr  = cfg.brightnessThreshold;
            const scale = cfg.logoWorldSize / Math.max(w, h);

            const pos = [], col = [];
            for (let y = 0; y < h; y += step) {
                for (let x = 0; x < w; x += step) {
                    const i = (y * w + x) * 4;
                    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
                    if (a < 24) continue;
                    if (Math.max(r, g, b) < thr) continue;
                    pos.push((x - w / 2) * scale, -(y - h / 2) * scale, (Math.random() - 0.5) * cfg.depth);
                    _col.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
                    col.push(_col.r, _col.g, _col.b);
                }
            }
            return { positions: new Float32Array(pos), colors: new Float32Array(col), count: pos.length / 3 };
        };

        const seedScatter = (live) => {
            for (let i = 0; i < particleCount; i++) {
                const r  = cfg.scatterRadius * (0.4 + Math.random() * 0.6);
                const th = Math.random() * TWO_PI;
                const ph = Math.acos(2 * Math.random() - 1);
                const sx = r * Math.sin(ph) * Math.cos(th);
                const sy = r * Math.sin(ph) * Math.sin(th);
                const sz = r * Math.cos(ph);
                starts[i * 3] = sx; starts[i * 3 + 1] = sy; starts[i * 3 + 2] = sz;
                if (live) { live[i * 3] = sx; live[i * 3 + 1] = sy; live[i * 3 + 2] = sz; }
                delays[i] = Math.random() * cfg.assembleStagger;
                seeds[i]  = Math.random() * TWO_PI;
            }
        };

        const startSequence = () => {
            assembleStart = elapsed;
            const assembleComplete = cfg.assembleDuration + cfg.assembleStagger;
            const spinTime = cfg.spinTurns > 0 ? cfg.spinDuration : 0;
            revealStart = elapsed + Math.max(assembleComplete, spinTime) + cfg.revealHold;
            revealEnd   = revealStart + cfg.revealDuration;
            mergeStart  = revealEnd + cfg.mergeGap;
            if (material) material.opacity = 1;
            if (revealMesh) { revealMesh.material.opacity = 0; revealMesh.scale.setScalar(0.9); }
        };

        const rebuild = () => {
            const sample = sampleLogo(logoImage);

            if (points) { spinGroup.remove(points); geometry.dispose(); material.dispose(); }

            particleCount = sample.count;
            basePositions = Float32Array.from(sample.positions);
            const live    = new Float32Array(particleCount * 3);
            starts        = new Float32Array(particleCount * 3);
            delays        = new Float32Array(particleCount);
            seeds         = new Float32Array(particleCount);

            seedScatter(live);

            geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(live, 3));
            geometry.setAttribute('color',    new THREE.BufferAttribute(sample.colors, 3));

            material = new THREE.PointsMaterial({
                size: cfg.particleSize,
                map: sprite,
                vertexColors: true,
                transparent: true,
                opacity: 1,
                depthWrite: false,
                alphaTest: 0.01,
                sizeAttenuation: true,
                blending: THREE.AdditiveBlending,
            });

            points = new THREE.Points(geometry, material);
            points.frustumCulled = false;
            spinGroup.add(points);

            startSequence();
        };

        const buildRevealPlane = () => {
            const w = logoImage.naturalWidth, h = logoImage.naturalHeight;
            const maxd = Math.max(w, h);
            const tex = new THREE.Texture(logoImage);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = false;
            tex.needsUpdate = true;

            const mat = new THREE.MeshBasicMaterial({
                map: tex, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
                premultipliedAlpha: true,
            });
            revealMesh = new THREE.Mesh(
                new THREE.PlaneGeometry(cfg.logoWorldSize * (w / maxd), cfg.logoWorldSize * (h / maxd)),
                mat
            );
            revealMesh.scale.setScalar(0.9);

            overlayScene = new THREE.Scene();
            overlayTilt = new THREE.Group();
            overlayTilt.add(revealMesh);
            overlayScene.add(overlayTilt);
        };

        const fitCamera = () => {
            const { w, h } = sizeOf();
            const aspect = w / h;
            const half = cfg.logoWorldSize * 0.6;
            const vFov = camera.fov * Math.PI / 180;
            const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
            const dist = Math.max(half / Math.tan(vFov / 2), half / Math.tan(hFov / 2));
            camera.position.z = dist * cfg.cameraFit;
        };

        const onResize = () => {
            const { w, h } = sizeOf();
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
            composer.setSize(w, h);
            bloomPass.setSize(w, h);
            fitCamera();
        };

        const onPointerMove = (e) => {
            const rect = host.getBoundingClientRect();
            mouseTarget.x =  ((e.clientX - rect.left) / rect.width)  * 2 - 1;
            mouseTarget.y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
            ndc.set(mouseTarget.x, mouseTarget.y);
            cursorActive = true;
        };
        const onPointerLeave = () => { cursorActive = false; };

        const update = (time, dt) => {
            const ms = Math.min(1, dt * 6);
            mouse.x += (mouseTarget.x - mouse.x) * ms;
            mouse.y += (mouseTarget.y - mouse.y) * ms;
            const k = Math.min(1, dt * 3);

            if (cfg.spinTurns > 0) {
                const sp = clamp01((time - assembleStart) / cfg.spinDuration);
                spinGroup.rotation.y = easeInOutSine(sp) * (cfg.spinTurns * TWO_PI * cfg.spinDirection);
            } else {
                spinGroup.rotation.y = 0;
            }

            tiltGroup.rotation.x += ((mouse.y * cfg.mouseParallax)       - tiltGroup.rotation.x) * k;
            tiltGroup.rotation.y += ((mouse.x * cfg.mouseParallax * 0.8) - tiltGroup.rotation.y) * k;

            raycaster.setFromCamera(ndc, camera);
            raycaster.ray.intersectPlane(planeZ, cursorWorld);
            spinGroup.updateWorldMatrix(true, false);
            invMatrix.copy(spinGroup.matrixWorld).invert();
            localCursor.copy(cursorWorld).applyMatrix4(invMatrix);

            let mergeProgress = 0;
            if (revealMesh) {
                const re = easeOutCubic(clamp01((time - revealStart) / cfg.revealDuration));
                revealMesh.material.opacity = re;
                revealMesh.scale.setScalar(0.9 + 0.1 * re);
                overlayTilt.rotation.x = tiltGroup.rotation.x;
                overlayTilt.rotation.y = tiltGroup.rotation.y;
                overlayTilt.position.y = tiltGroup.position.y;

                mergeProgress = clamp01((time - mergeStart) / cfg.mergeDuration);
                material.opacity = 1 - easeInOutCubic(mergeProgress);
            }

            const particlesActive = mergeProgress < 1;
            if (particlesActive) {
                const mEase   = easeInOutCubic(mergeProgress);
                const merging = mergeProgress > 0;
                const pos = geometry.attributes.position.array;
                const since   = time - assembleStart;
                const dur     = cfg.assembleDuration;
                const shAmp   = cfg.shimmer;
                const shSpeed = cfg.shimmerSpeed;
                const useCur  = cursorActive && !merging;
                const cr  = cfg.cursorScatterRadius;
                const cr2 = cr * cr;
                const cs  = cfg.cursorScatterStrength;

                for (let i = 0; i < particleCount; i++) {
                    const ix = i * 3, iy = ix + 1, iz = ix + 2;
                    const sd = seeds[i];

                    const tx = basePositions[ix] + Math.sin(time * shSpeed       + sd)       * shAmp;
                    const ty = basePositions[iy] + Math.cos(time * shSpeed * 0.9 + sd)       * shAmp;
                    const tz = basePositions[iz] + Math.sin(time * shSpeed * 1.1 + sd * 1.3) * shAmp;

                    let lt = (since - delays[i]) / dur;
                    lt = lt < 0 ? 0 : (lt > 1 ? 1 : lt);
                    const e = easeOutCubic(lt);

                    let px = starts[ix] + (tx - starts[ix]) * e;
                    let py = starts[iy] + (ty - starts[iy]) * e;
                    let pz = starts[iz] + (tz - starts[iz]) * e;

                    if (useCur && e > 0.2) {
                        const dx = px - localCursor.x, dy = py - localCursor.y, dz = pz - localCursor.z;
                        const d2 = dx * dx + dy * dy + dz * dz;
                        if (d2 < cr2) {
                            const d = Math.sqrt(d2) || 1e-4;
                            const f = (1 - d / cr) * cs;
                            px += (dx / d) * f; py += (dy / d) * f; pz += (dz / d) * f;
                        }
                    }

                    if (merging) {
                        px += (basePositions[ix] - px) * mEase;
                        py += (basePositions[iy] - py) * mEase;
                        pz += (0 - pz) * mEase;
                    }

                    pos[ix] = px; pos[iy] = py; pos[iz] = pz;
                }
                geometry.attributes.position.needsUpdate = true;
            }

            camera.position.x += ( mouse.x * 42 - camera.position.x) * Math.min(1, dt * 2);
            camera.position.y += (-mouse.y * 28 - camera.position.y) * Math.min(1, dt * 2);
            camera.lookAt(0, 0, 0);
        };

        const animate = () => {
            if (disposed) return;
            raf = requestAnimationFrame(animate);
            const dt = Math.min(clock.getDelta(), 0.05);
            elapsed += dt;
            update(elapsed, dt);

            composer.render();

            if (revealMesh && revealMesh.material.opacity > 0.001) {
                renderer.autoClear = false;
                renderer.clearDepth();
                renderer.render(overlayScene, camera);
                renderer.autoClear = true;
            }
        };

        let resizeObserver = null;

        const init = async () => {
            try {
                renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
            } catch (err) {
                /* WebGL unavailable → quiet static fallback */
                console.warn('[AnvatrixIntro] WebGL unavailable, falling back to static logo', err);
                const img = document.createElement('img');
                img.src = src;
                img.alt = '';
                img.style.cssText = 'width:min(60%,360px);height:auto;object-fit:contain;';
                host.appendChild(img);
                fireReady();
                return;
            }

            const { w, h } = sizeOf();
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setSize(w, h);
            renderer.setClearColor(0x000000, 0);
            renderer.outputColorSpace = THREE.SRGBColorSpace;
            host.appendChild(renderer.domElement);

            scene = new THREE.Scene();
            scene.background = null;
            scene.fog = new THREE.Fog(0x000000, cfg.fogNear, cfg.fogFar);

            camera = new THREE.PerspectiveCamera(50, w / h, 1, 4000);
            camera.position.set(0, 0, cfg.cameraZ);

            tiltGroup = new THREE.Group();
            spinGroup = new THREE.Group();
            tiltGroup.add(spinGroup);
            scene.add(tiltGroup);

            sprite = makeSprite();

            composer = new EffectComposer(renderer);
            composer.addPass(new RenderPass(scene, camera));
            bloomPass = new UnrealBloomPass(
                new THREE.Vector2(w, h),
                cfg.bloomStrength, cfg.bloomRadius, cfg.bloomThreshold
            );
            composer.addPass(bloomPass);
            composer.addPass(new OutputPass());
            composer.addPass(new ShaderPass(AlphaFromGlowShader));

            resizeObserver = new ResizeObserver(onResize);
            resizeObserver.observe(host);
            host.addEventListener('pointermove', onPointerMove, { passive: true });
            host.addEventListener('pointerdown', onPointerMove, { passive: true });
            host.addEventListener('pointerleave', onPointerLeave);

            try {
                logoImage = await loadImage(cfg.logoSrc);
            } catch (err) {
                console.error('[AnvatrixIntro]', err);
                fireReady();   /* never leave the splash hanging */
                return;
            }
            if (disposed) return;

            buildRevealPlane();
            rebuild();
            fitCamera();
            animate();
            fireReady();       /* first frame is rendering — page can reveal */
        };

        init();

        return () => {
            disposed = true;
            cancelAnimationFrame(raf);
            if (resizeObserver) resizeObserver.disconnect();
            host.removeEventListener('pointermove', onPointerMove);
            host.removeEventListener('pointerdown', onPointerMove);
            host.removeEventListener('pointerleave', onPointerLeave);
            if (geometry) geometry.dispose();
            if (material) material.dispose();
            if (sprite) sprite.dispose();
            if (revealMesh) {
                revealMesh.geometry.dispose();
                if (revealMesh.material.map) revealMesh.material.map.dispose();
                revealMesh.material.dispose();
            }
            if (composer) composer.dispose();
            if (renderer) {
                renderer.dispose();
                if (renderer.domElement && renderer.domElement.parentNode === host) {
                    host.removeChild(renderer.domElement);
                }
            }
            host.replaceChildren();
        };
    }, [src, fit]);

    return <div ref={hostRef} className={`anvatrix-intro ${className}`.trim()} aria-hidden />;
};

export default AnvatrixIntro;
