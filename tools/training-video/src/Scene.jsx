import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig, interpolate, spring, Easing } from 'remotion';
import { COLORS } from './theme.js';

const Cursor = ({ x, y, pressed }) => (
    <div style={{ position: 'absolute', left: x, top: y, transform: `translate(-6px,-3px) scale(${pressed ? 0.86 : 1})`, filter: 'drop-shadow(0 5px 7px rgba(0,0,0,0.5))' }}>
        {pressed && <div style={{ position: 'absolute', left: -8, top: -8, width: 44, height: 44, borderRadius: '50%', background: 'rgba(139,92,246,0.4)' }} />}
        <svg width="56" height="56" viewBox="0 0 24 24">
            <path d="M4 2 L4 20 L9 15 L12.5 22 L15 21 L11.5 14 L18 14 Z" fill="#fff" stroke="#1b1448" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
    </div>
);

const Caption = ({ text, frame }) => {
    if (!text) return null;
    const op = interpolate(frame, [6, 18], [0, 1], { extrapolateRight: 'clamp' });
    const y = interpolate(frame, [6, 18], [26, 0], { extrapolateRight: 'clamp' });
    return (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 74, display: 'flex', justifyContent: 'center' }}>
            <div
                style={{
                    transform: `translateY(${y}px)`,
                    opacity: op,
                    fontFamily: 'Oswald',
                    fontWeight: 600,
                    fontSize: 44,
                    color: '#fff',
                    background: 'linear-gradient(180deg, rgba(36,26,94,0.94), rgba(11,16,32,0.94))',
                    padding: '18px 44px',
                    borderRadius: 18,
                    letterSpacing: 1,
                    border: '1px solid rgba(129,140,248,0.45)',
                    boxShadow: '0 20px 54px rgba(0,0,0,0.5)',
                }}
            >
                {text}
            </div>
        </div>
    );
};

// One screenshot step: Ken-Burns zoom toward the focus point, a pulsing
// highlight ring, an animated cursor (for click/type steps), and a caption.
export const Scene = ({ scene, durationInFrames }) => {
    const frame = useCurrentFrame();
    const { fps, width, height } = useVideoConfig();
    const dur = durationInFrames;
    const fx = scene.focus?.x ?? 0.5;
    const fy = scene.focus?.y ?? 0.5;
    const isNav = scene.id === 'nav';
    const isClick = scene.action === 'click' || scene.action === 'type';
    const showRing = scene.action !== 'none';

    // Ken Burns — scale around the focus point so it stays put.
    const startS = 1.03;
    const endS = isNav ? 1.5 : 1.09;
    const prog = interpolate(frame, [0, dur], [0, 1], { extrapolateRight: 'clamp', easing: Easing.inOut(Easing.ease) });
    const scale = interpolate(prog, [0, 1], [startS, endS]);
    const fadeIn = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: 'clamp' });

    // Cursor travels in and lands at ~55% of the scene.
    const arrive = Math.max(12, Math.round(dur * 0.55));
    const cs = spring({ frame, fps, durationInFrames: arrive, config: { damping: 200 } });
    const cx = interpolate(cs, [0, 1], [fx * width - 280, fx * width]);
    const cy = interpolate(cs, [0, 1], [fy * height + 220, fy * height]);
    const afterLand = frame - arrive;
    const pressed = isClick && afterLand >= 0 && afterLand < 9;
    const ripple = isClick && afterLand >= 0 ? interpolate(afterLand, [0, 20], [0, 1], { extrapolateRight: 'clamp' }) : 0;

    const pulse = 1 + 0.07 * Math.sin(frame / 6);
    const ringOp = interpolate(frame, [6, 20], [0, 1], { extrapolateRight: 'clamp' });

    return (
        <AbsoluteFill style={{ backgroundColor: COLORS.bg0, opacity: fadeIn }}>
            <AbsoluteFill style={{ transform: `scale(${scale})`, transformOrigin: `${fx * 100}% ${fy * 100}%` }}>
                <Img src={staticFile(`shots/${scene.asset}`)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </AbsoluteFill>

            {isNav && (
                <AbsoluteFill style={{ background: `radial-gradient(circle at ${fx * 100}% ${fy * 100}%, rgba(8,10,24,0) 110px, rgba(8,10,24,0.64) 340px)` }} />
            )}

            {showRing && (
                <div
                    style={{
                        position: 'absolute', left: `${fx * 100}%`, top: `${fy * 100}%`,
                        width: 168, height: 168, marginLeft: -84, marginTop: -84, borderRadius: '50%',
                        border: `6px solid ${COLORS.indigo}`,
                        boxShadow: '0 0 0 6px rgba(99,102,241,0.18), 0 0 44px rgba(99,102,241,0.6)',
                        transform: `scale(${pulse})`, opacity: ringOp,
                    }}
                />
            )}

            {ripple > 0 && (
                <div
                    style={{
                        position: 'absolute', left: `${fx * 100}%`, top: `${fy * 100}%`,
                        width: 168, height: 168, marginLeft: -84, marginTop: -84, borderRadius: '50%',
                        border: `4px solid ${COLORS.violet}`, transform: `scale(${1 + ripple * 1.7})`, opacity: 1 - ripple,
                    }}
                />
            )}

            {isClick && <Cursor x={cx} y={cy} pressed={pressed} />}

            <div
                style={{
                    position: 'absolute', left: 40, top: 34, padding: '10px 18px', borderRadius: 999,
                    background: 'rgba(11,16,32,0.66)', color: '#fff', fontFamily: 'Oswald', fontWeight: 500,
                    letterSpacing: 2, fontSize: 22, textTransform: 'uppercase', border: '1px solid rgba(255,255,255,0.14)',
                }}
            >
                Sunaar · Training
            </div>

            {scene.step && (
                <div
                    style={{
                        position: 'absolute', right: 40, top: 34, padding: '10px 20px', borderRadius: 999,
                        background: `linear-gradient(90deg, ${COLORS.indigo}, ${COLORS.violet})`, color: '#fff',
                        fontFamily: 'Oswald', fontWeight: 600, letterSpacing: 2, fontSize: 22, textTransform: 'uppercase',
                        boxShadow: '0 10px 26px rgba(99,102,241,0.45)', opacity: ringOp,
                    }}
                >
                    {`Step ${scene.step} / ${scene.steps}`}
                </div>
            )}

            <Caption text={scene.caption} frame={frame} />
        </AbsoluteFill>
    );
};
