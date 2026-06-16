import { useCurrentFrame } from 'remotion';

/* "Twinkle" — an original chibi diamond/gem mascot. Cute, big eyes, faceted
 * cyan body, expressive poses (idle / point / cheer / wave). Animated from the
 * scene-local frame: gentle bob, periodic blink, arm gestures + sparkles. */
export const Mascot = ({ pose = 'idle', size = 320, flip = false }) => {
    const frame = useCurrentFrame();

    const excited = pose === 'cheer';
    const bob = Math.sin(frame / (excited ? 6 : 9)) * (excited ? 13 : 7);
    const tilt = pose === 'wave' ? Math.sin(frame / 6) * 4 : Math.sin(frame / 22) * 2;

    // Blink ~ every 3 s for ~6 frames.
    const blinking = (frame % 92) < 6;
    const eyeRy = blinking ? 3 : 17;

    // Mouth: open + happy when excited.
    const mouth = excited
        ? <ellipse cx="100" cy="126" rx="15" ry="12" fill="#3a1850" />
        : <path d="M84,122 Q100,138 116,122" fill="none" stroke="#3a1850" strokeWidth="5" strokeLinecap="round" />;

    // Arm endpoints per pose (drawn from shoulders ~ (54,104)/(146,104)).
    const wave = pose === 'wave' ? Math.sin(frame / 5) * 18 : 0;
    let armL = { x: 30, y: 150 };
    let armR = { x: 170, y: 150 };
    if (pose === 'point') { armR = { x: 188, y: 58 }; armL = { x: 34, y: 150 }; }
    if (pose === 'cheer') { armL = { x: 26, y: 52 }; armR = { x: 174, y: 52 }; }
    if (pose === 'wave') { armR = { x: 182, y: 56 }; armL = { x: 34, y: 150 }; }

    const Arm = ({ from, to, rot = 0 }) => (
        <g transform={`rotate(${rot} ${to.x} ${to.y})`}>
            <path d={`M${from.x},${from.y} Q${(from.x + to.x) / 2 + 6},${(from.y + to.y) / 2} ${to.x},${to.y}`}
                fill="none" stroke="#2f8fe0" strokeWidth="13" strokeLinecap="round" />
            <circle cx={to.x} cy={to.y} r="13" fill="#eaf7ff" stroke="#2f8fe0" strokeWidth="3" />
        </g>
    );

    const Sparkle = ({ x, y, s, d }) => {
        const k = 0.5 + 0.5 * Math.sin((frame + d) / 7);
        return (
            <g transform={`translate(${x} ${y}) scale(${(s * (0.6 + k * 0.7)).toFixed(3)})`} opacity={0.55 + k * 0.45}>
                <path d="M0,-10 L2.6,-2.6 L10,0 L2.6,2.6 L0,10 L-2.6,2.6 L-10,0 L-2.6,-2.6 Z" fill="#fff" />
            </g>
        );
    };

    return (
        <div style={{ width: size, transform: `translateY(${bob}px) rotate(${tilt}deg) scaleX(${flip ? -1 : 1})` }}>
            <svg viewBox="0 0 200 250" width={size} height={size * 1.25} style={{ overflow: 'visible' }}>
                <defs>
                    <linearGradient id="gem" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#9bedff" />
                        <stop offset="0.45" stopColor="#45c8ff" />
                        <stop offset="1" stopColor="#2b7fe6" />
                    </linearGradient>
                    <radialGradient id="glow" cx="0.5" cy="0.45" r="0.6">
                        <stop offset="0" stopColor="#9be9ff" stopOpacity="0.55" />
                        <stop offset="1" stopColor="#9be9ff" stopOpacity="0" />
                    </radialGradient>
                </defs>

                {/* aura */}
                <ellipse cx="100" cy="120" rx="120" ry="120" fill="url(#glow)" />

                {/* arms (behind) */}
                <Arm from={{ x: 56, y: 106 }} to={armL} />
                <Arm from={{ x: 144, y: 106 }} to={armR} rot={wave} />

                {/* gem body */}
                <path d="M72,54 L128,54 L162,96 L100,212 L38,96 Z" fill="url(#gem)" stroke="#1f6fd0" strokeWidth="3" strokeLinejoin="round" />
                {/* facet lines */}
                <g stroke="#bdeeff" strokeWidth="2.4" opacity="0.7" fill="none">
                    <path d="M60,80 L140,80" />
                    <path d="M72,54 L100,80 L128,54" />
                    <path d="M38,96 L100,80 L162,96" />
                    <path d="M100,80 L100,212" />
                </g>
                {/* shine */}
                <path d="M80,60 L92,60 L70,150 L62,120 Z" fill="#ffffff" opacity="0.25" />

                {/* face */}
                <g>
                    <ellipse cx="62" cy="118" rx="11" ry="6.5" fill="#ff6fa6" opacity="0.5" />
                    <ellipse cx="138" cy="118" rx="11" ry="6.5" fill="#ff6fa6" opacity="0.5" />
                    {/* eyes */}
                    <ellipse cx="80" cy="104" rx="13" ry={eyeRy} fill="#fff" />
                    <ellipse cx="120" cy="104" rx="13" ry={eyeRy} fill="#fff" />
                    {!blinking && <>
                        <circle cx="82" cy="106" r="6.5" fill="#26113f" />
                        <circle cx="122" cy="106" r="6.5" fill="#26113f" />
                        <circle cx="84.5" cy="103" r="2.4" fill="#fff" />
                        <circle cx="124.5" cy="103" r="2.4" fill="#fff" />
                    </>}
                    {mouth}
                </g>

                {/* sparkles */}
                <Sparkle x={32} y={60} s={1.1} d={0} />
                <Sparkle x={172} y={78} s={0.9} d={14} />
                <Sparkle x={150} y={30} s={0.7} d={28} />
                {excited && <>
                    <Sparkle x={20} y={120} s={0.8} d={8} />
                    <Sparkle x={182} y={140} s={0.9} d={20} />
                </>}
            </svg>
        </div>
    );
};
