import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig, interpolate, spring } from 'remotion';
import { COLORS } from './theme.js';
import { Mascot } from './Mascot.jsx';
import { Confetti } from './Confetti.jsx';

/* Full-screen festive title / outro card with the mascot front and centre. */
export const HypeScene = ({ scene }) => {
    const frame = useCurrentFrame();
    const { fps } = useVideoConfig();
    const pop = spring({ frame, fps, config: { damping: 11, mass: 0.8 } });
    const titleScale = interpolate(pop, [0, 1], [0.55, 1]);
    const op = interpolate(frame, [0, 12], [0, 1], { extrapolateRight: 'clamp' });
    const subRise = spring({ frame: frame - 8, fps, config: { damping: 200 } });
    const subY = interpolate(subRise, [0, 1], [26, 0]);

    return (
        <AbsoluteFill
            style={{
                background: `radial-gradient(1300px 820px at 50% 36%, ${COLORS.bg2}, ${COLORS.bg0} 72%)`,
                fontFamily: 'Oswald', overflow: 'hidden',
            }}
        >
            <Confetti intensity={scene.confetti} />

            <div style={{ position: 'absolute', top: 96, left: '50%', transform: 'translateX(-50%)' }}>
                <Mascot pose={scene.mascot?.pose || 'cheer'} size={300} />
            </div>

            <div style={{ position: 'absolute', top: 520, left: 0, right: 0, textAlign: 'center', opacity: op }}>
                <div style={{
                    fontSize: 104, fontWeight: 700, color: '#fff', textTransform: 'uppercase', letterSpacing: 1,
                    transform: `scale(${titleScale})`, textShadow: '0 10px 34px rgba(255,61,139,0.55)',
                }}>
                    {scene.title}
                </div>
                <div style={{ fontSize: 42, fontWeight: 400, color: COLORS.sub, transform: `translateY(${subY}px)`, marginTop: 10 }}>
                    {scene.subtitle}
                </div>
            </div>

            <Img src={staticFile('brand/anvatrix-logo.png')}
                style={{ position: 'absolute', bottom: 46, left: '50%', transform: 'translateX(-50%)', width: 66, height: 66, objectFit: 'contain', opacity: 0.92 }} />
        </AbsoluteFill>
    );
};
