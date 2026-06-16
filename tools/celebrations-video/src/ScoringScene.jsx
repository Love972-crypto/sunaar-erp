import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate, spring } from 'remotion';
import { COLORS } from './theme.js';
import { Mascot } from './Mascot.jsx';
import { Confetti } from './Confetti.jsx';

const GemMini = ({ lit, pop }) => (
    <svg width="100" height="116" viewBox="0 0 100 116" style={{ transform: `scale(${pop})` }}>
        <defs>
            <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#ffe9a8" /><stop offset="1" stopColor="#ffb01f" />
            </linearGradient>
        </defs>
        <path d="M28,16 L72,16 L94,46 L50,108 L6,46 Z" fill={lit ? 'url(#sg)' : '#39265c'}
            stroke={lit ? '#ffd874' : '#5b4a82'} strokeWidth="3" strokeLinejoin="round" />
        {lit && <g stroke="#fff6d8" strokeWidth="2" opacity="0.55" fill="none">
            <path d="M28,16 L50,46 L72,16" /><path d="M6,46 L94,46" /><path d="M50,46 L50,108" />
        </g>}
    </svg>
);

const Badge = ({ children, pop, bg }) => (
    <div style={{
        transform: `scale(${pop})`, fontFamily: 'Oswald', fontWeight: 700, fontSize: 56, color: '#fff',
        background: bg, padding: '14px 34px', borderRadius: 18, textTransform: 'uppercase', letterSpacing: 1,
        boxShadow: '0 16px 44px rgba(0,0,0,0.4)', whiteSpace: 'nowrap',
    }}>{children}</div>
);

const Arrow = ({ op }) => (
    <div style={{ fontFamily: 'Oswald', fontWeight: 700, fontSize: 70, color: COLORS.gold, opacity: op, margin: '0 6px' }}>→</div>
);

/* Animated explainer: 5 gems fill → 100% → 7 points → incentive bar. */
export const ScoringScene = ({ scene }) => {
    const frame = useCurrentFrame();
    const { fps } = useVideoConfig();

    const headOp = interpolate(frame, [4, 18], [0, 1], { extrapolateRight: 'clamp' });
    const subOp = interpolate(frame, [20, 34], [0, 1], { extrapolateRight: 'clamp' });

    const gemLight = (i) => 54 + i * 26;
    const litCount = [0, 1, 2, 3, 4].filter((i) => frame >= gemLight(i)).length;

    const arrow1 = interpolate(frame, [168, 182], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
    const pctPop = frame >= 184 ? spring({ frame: frame - 184, fps, config: { damping: 11, mass: 0.7 } }) : 0;
    const arrow2 = interpolate(frame, [224, 238], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
    const ptsPop = frame >= 240 ? spring({ frame: frame - 240, fps, config: { damping: 11, mass: 0.7 } }) : 0;

    const barProg = interpolate(frame, [284, 372], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
    const barOp = interpolate(frame, [276, 292], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
    const cheer = frame > 360;

    return (
        <AbsoluteFill style={{ background: `radial-gradient(1300px 820px at 50% 30%, ${COLORS.bg2}, ${COLORS.bg0} 74%)`, fontFamily: 'Oswald', overflow: 'hidden' }}>
            <Confetti intensity={cheer ? 'light' : 'none'} />

            {/* heading */}
            <div style={{ position: 'absolute', top: 86, left: 0, right: 0, textAlign: 'center', opacity: headOp }}>
                <div style={{ fontSize: 72, fontWeight: 700, color: '#fff', textTransform: 'uppercase', letterSpacing: 1 }}>
                    How your score works
                </div>
                <div style={{ fontSize: 34, color: COLORS.sub, marginTop: 6, opacity: subOp }}>
                    1 celebration <b style={{ color: COLORS.gold }}>with a photo</b> = 1 count
                </div>
            </div>

            {/* gems row */}
            <div style={{ position: 'absolute', top: 270, left: 0, right: 0, display: 'flex', justifyContent: 'center', gap: 18 }}>
                {[0, 1, 2, 3, 4].map((i) => {
                    const lit = frame >= gemLight(i);
                    const since = frame - gemLight(i);
                    const pop = lit ? interpolate(Math.min(Math.max(since, 0), 14), [0, 7, 14], [1.45, 0.9, 1]) : 0.82;
                    return <GemMini key={i} lit={lit} pop={pop} />;
                })}
            </div>
            <div style={{ position: 'absolute', top: 404, left: 0, right: 0, textAlign: 'center', fontSize: 40, fontWeight: 600, color: '#fff' }}>
                <span style={{ color: COLORS.gold }}>{litCount}</span> / 5 wished this month
            </div>

            {/* equation flow */}
            <div style={{ position: 'absolute', top: 506, left: 0, right: 0, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8 }}>
                <Arrow op={arrow1} />
                <Badge pop={pctPop} bg={`linear-gradient(180deg, ${COLORS.green}, #1f9d6b)`}>100% target</Badge>
                <Arrow op={arrow2} />
                <Badge pop={ptsPop} bg={`linear-gradient(180deg, ${COLORS.pink}, ${COLORS.violet})`}>7 points</Badge>
            </div>

            {/* incentive bar */}
            <div style={{ position: 'absolute', top: 660, left: '50%', transform: 'translateX(-50%)', width: 900, opacity: barOp }}>
                <div style={{ fontSize: 30, fontWeight: 600, color: '#fff', marginBottom: 10, textAlign: 'center' }}>
                    Higher score → bigger incentive payout
                </div>
                <div style={{ height: 36, borderRadius: 99, background: 'rgba(255,255,255,0.14)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${barProg * 100}%`, borderRadius: 99, background: `linear-gradient(90deg, ${COLORS.gold}, ${COLORS.pink}, ${COLORS.violet})` }} />
                </div>
            </div>

            <div style={{ position: 'absolute', bottom: 0, right: 20 }}>
                <Mascot pose={cheer ? 'cheer' : 'point'} size={300} flip />
            </div>
        </AbsoluteFill>
    );
};
