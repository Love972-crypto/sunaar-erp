import { AbsoluteFill, Audio, Sequence, staticFile } from 'remotion';
import scenes from '../scenes.json';
import durations from '../durations.json';
import { HypeScene } from './HypeScene.jsx';
import { ShotScene } from './ShotScene.jsx';
import { ScoringScene } from './ScoringScene.jsx';
import { useFonts } from './Fonts.jsx';
import { COLORS } from './theme.js';

export const FPS = 30;
const PAD = 0.7;

export const sceneFrames = (s) => Math.round(((durations[s.id] || 4) + PAD) * FPS);
export const TOTAL = scenes.reduce((a, s) => a + sceneFrames(s), 0);

const COMP = { hype: HypeScene, shot: ShotScene, scoring: ScoringScene };

export const CelebrationsVideo = () => {
    useFonts();
    let from = 0;
    return (
        <AbsoluteFill style={{ backgroundColor: COLORS.bg0 }}>
            {/* upbeat music bed, looped low under the voice */}
            <Audio src={staticFile('celeb/music.wav')} loop volume={0.12} />
            {scenes.map((s) => {
                const d = sceneFrames(s);
                const C = COMP[s.kind] || ShotScene;
                const node = (
                    <Sequence key={s.id} from={from} durationInFrames={d} name={s.id}>
                        <C scene={s} durationInFrames={d} />
                        <Audio src={staticFile(`celeb/audio/${s.id}.wav`)} />
                    </Sequence>
                );
                from += d;
                return node;
            })}
        </AbsoluteFill>
    );
};
