import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig, interpolate, Easing } from 'remotion';
import { COLORS } from './theme.js';
import { Mascot } from './Mascot.jsx';
import { Confetti } from './Confetti.jsx';

const Caption = ({ text, frame }) => {
    if (!text) return null;
    const op = interpolate(frame, [5, 16], [0, 1], { extrapolateRight: 'clamp' });
    const y = interpolate(frame, [5, 16], [30, 0], { extrapolateRight: 'clamp' });
    return (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 66, display: 'flex', justifyContent: 'center' }}>
            <div style={{
                transform: `translateY(${y}px)`, opacity: op, fontFamily: 'Oswald', fontWeight: 700, fontSize: 50,
                color: '#fff', background: `linear-gradient(180deg, ${COLORS.magenta}, ${COLORS.violet})`,
                padding: '16px 48px', borderRadius: 20, letterSpacing: 1, textTransform: 'uppercase',
                boxShadow: '0 18px 52px rgba(255,61,139,0.45)', border: '2px solid rgba(255,255,255,0.28)',
            }}>
                {text}
            </div>
        </div>
    );
};

/* A real screenshot step: Ken-Burns zoom toward the focus, a pulsing gold
 * highlight ring, the mascot pointing from a corner, caption + confetti. */
export const ShotScene = ({ scene, durationInFrames }) => {
    const frame = useCurrentFrame();
    const { width, height } = useVideoConfig();
    const fx = scene.focus?.x ?? 0.5;
    const fy = scene.focus?.y ?? 0.5;
    const zoomIn = scene.zoom === 'in';
    const startS = 1.04;
    const endS = zoomIn ? 1.55 : 1.12;
    const prog = interpolate(frame, [0, durationInFrames], [0, 1], { extrapolateRight: 'clamp', easing: Easing.inOut(Easing.ease) });
    const scale = interpolate(prog, [0, 1], [startS, endS]);
    const fade = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: 'clamp' });

    const pulse = 1 + 0.06 * Math.sin(frame / 6);
    const ringOp = interpolate(frame, [6, 20], [0, 1], { extrapolateRight: 'clamp' });
    const corner = scene.mascot?.corner || 'bl';
    const flip = corner === 'br';

    return (
        <AbsoluteFill style={{ backgroundColor: COLORS.bg0, opacity: fade }}>
            <AbsoluteFill style={{ transform: `scale(${scale})`, transformOrigin: `${fx * 100}% ${fy * 100}%` }}>
                <Img src={staticFile(`celeb/shots/${scene.asset}`)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </AbsoluteFill>

            {zoomIn && (
                <AbsoluteFill style={{ background: `radial-gradient(circle at ${fx * 100}% ${fy * 100}%, rgba(26,11,46,0) 120px, rgba(26,11,46,0.66) 360px)` }} />
            )}

            <div style={{
                position: 'absolute', left: `${fx * 100}%`, top: `${fy * 100}%`, width: 176, height: 176,
                marginLeft: -88, marginTop: -88, borderRadius: '50%', border: `6px solid ${COLORS.gold}`,
                boxShadow: '0 0 0 6px rgba(255,194,75,0.22), 0 0 52px rgba(255,95,162,0.6)',
                transform: `scale(${pulse})`, opacity: ringOp,
            }} />

            <Confetti intensity={scene.confetti} />

            <div style={{ position: 'absolute', bottom: 0, [corner === 'br' ? 'right' : 'left']: 22 }}>
                <Mascot pose={scene.mascot?.pose || 'point'} size={300} flip={flip} />
            </div>

            <div style={{
                position: 'absolute', left: 38, top: 32, padding: '9px 18px', borderRadius: 999,
                background: 'rgba(26,11,46,0.6)', color: '#fff', fontFamily: 'Oswald', fontWeight: 600,
                letterSpacing: 2, fontSize: 22, textTransform: 'uppercase', border: '1px solid rgba(255,255,255,0.18)',
            }}>
                Celebrations
            </div>

            <Caption text={scene.caption} frame={frame} />
        </AbsoluteFill>
    );
};
