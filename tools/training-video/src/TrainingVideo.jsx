import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame, interpolate } from 'remotion';
import scenes from '../scenes.json';
import durations from '../durations.json';
import { Scene } from './Scene.jsx';
import { Card } from './Card.jsx';
import { useFonts } from './Fonts.jsx';
import { COLORS } from './theme.js';

export const FPS = 30;
const PAD = 0.7; // seconds of breathing room after each narration clip

export const sceneFrames = (s) => Math.round(((durations[s.id] || 3) + PAD) * FPS);
export const TOTAL = scenes.reduce((a, s) => a + sceneFrames(s), 0);

const Progress = () => {
    const f = useCurrentFrame();
    const w = interpolate(f, [0, TOTAL], [0, 100], { extrapolateRight: 'clamp' });
    return (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 6, background: 'rgba(255,255,255,0.12)' }}>
            <div style={{ height: '100%', width: `${w}%`, background: `linear-gradient(90deg, ${COLORS.indigo}, ${COLORS.violet})` }} />
        </div>
    );
};

export const TrainingVideo = () => {
    useFonts();
    let from = 0;
    return (
        <AbsoluteFill style={{ backgroundColor: COLORS.bg0 }}>
            {scenes.map((s) => {
                const d = sceneFrames(s);
                const node = (
                    <Sequence key={s.id} from={from} durationInFrames={d} name={s.id}>
                        {s.kind === 'card' ? <Card scene={s} /> : <Scene scene={s} durationInFrames={d} />}
                        <Audio src={staticFile(`audio/${s.id}.wav`)} />
                    </Sequence>
                );
                from += d;
                return node;
            })}
            <Progress />
        </AbsoluteFill>
    );
};
