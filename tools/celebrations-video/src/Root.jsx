import { Composition } from 'remotion';
import { CelebrationsVideo, TOTAL, FPS } from './CelebrationsVideo.jsx';

export const RemotionRoot = () => (
    <Composition
        id="Celebrations"
        component={CelebrationsVideo}
        durationInFrames={TOTAL}
        fps={FPS}
        width={1920}
        height={1080}
    />
);
