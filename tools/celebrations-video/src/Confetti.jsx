import { useCurrentFrame, useVideoConfig } from 'remotion';
import { CONFETTI } from './theme.js';

/* Deterministic confetti — each piece's properties derive from its index (no
 * Math.random, so every render is identical). `intensity` scales the count. */
const rand = (i, salt) => {
    const x = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
    return x - Math.floor(x);
};

export const Confetti = ({ intensity = 'heavy' }) => {
    const frame = useCurrentFrame();
    const { width, height, fps } = useVideoConfig();
    const count = intensity === 'heavy' ? 110 : intensity === 'light' ? 45 : 0;
    if (!count) return null;
    const t = frame / fps;

    const pieces = [];
    for (let i = 0; i < count; i++) {
        const startX = rand(i, 1) * width;
        const delay = rand(i, 2) * 1.4;                 // staggered launch
        const dur = 3.2 + rand(i, 3) * 2.4;
        const local = ((t - delay) % dur + dur) % dur;  // looping fall
        const prog = local / dur;
        const drift = (rand(i, 4) - 0.5) * 260;
        const sway = Math.sin((t + i) * (1.4 + rand(i, 5))) * 34;
        const x = startX + drift * prog + sway;
        const y = -40 + prog * (height + 80);
        const rot = (rand(i, 6) * 360 + t * (160 + rand(i, 7) * 360)) % 360;
        const size = 9 + rand(i, 8) * 12;
        const color = CONFETTI[i % CONFETTI.length];
        const round = rand(i, 9) > 0.6;
        const op = prog > 0.92 ? (1 - prog) / 0.08 : (delay > t ? 0 : 1);
        pieces.push(
            <div key={i} style={{
                position: 'absolute', left: x, top: y, width: size, height: round ? size : size * 0.5,
                background: color, borderRadius: round ? '50%' : 2,
                transform: `rotate(${rot}deg)`, opacity: op,
            }} />,
        );
    }
    return <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>{pieces}</div>;
};
