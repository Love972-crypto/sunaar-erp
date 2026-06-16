import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig, interpolate, spring } from 'remotion';
import { COLORS } from './theme.js';

// Full-screen title / outro card.
export const Card = ({ scene }) => {
    const frame = useCurrentFrame();
    const { fps } = useVideoConfig();
    const rise = spring({ frame, fps, config: { damping: 200 } });
    const y = interpolate(rise, [0, 1], [34, 0]);
    const op = interpolate(frame, [0, 16], [0, 1], { extrapolateRight: 'clamp' });
    const barW = interpolate(rise, [0, 1], [0, 220]);
    const logoRise = spring({ frame, fps, config: { damping: 200 } });
    const logoScale = interpolate(logoRise, [0, 1], [0.78, 1]);

    return (
        <AbsoluteFill
            style={{
                background: `radial-gradient(1300px 760px at 50% 28%, ${COLORS.bg2}, ${COLORS.bg0} 70%)`,
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: 'Oswald',
            }}
        >
            <div style={{ textAlign: 'center', transform: `translateY(${y}px)`, opacity: op }}>
                <Img
                    src={staticFile('brand/anvatrix-logo.png')}
                    style={{
                        width: 132, height: 132, objectFit: 'contain', margin: '0 auto 18px',
                        transform: `scale(${logoScale})`,
                        filter: 'drop-shadow(0 14px 30px rgba(99,102,241,0.4))',
                    }}
                />
                <div style={{ letterSpacing: 9, fontSize: 28, fontWeight: 500, color: COLORS.indigo, textTransform: 'uppercase' }}>
                    Sunaar — The Jeweller
                </div>
                <div style={{ fontSize: 96, fontWeight: 700, color: '#fff', margin: '20px 0 10px', textTransform: 'uppercase', letterSpacing: 1, lineHeight: 1.02 }}>
                    {scene.title}
                </div>
                <div style={{ fontSize: 42, fontWeight: 300, color: COLORS.sub }}>{scene.subtitle}</div>
                <div style={{ height: 6, width: barW, margin: '34px auto 0', borderRadius: 99, background: `linear-gradient(90deg, ${COLORS.indigo}, ${COLORS.violet})` }} />
            </div>
        </AbsoluteFill>
    );
};
