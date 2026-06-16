import { Composition } from 'remotion';
import { TrainingVideo, TOTAL, FPS } from './TrainingVideo.jsx';

export const RemotionRoot = () => (
    <Composition
        id="Training"
        component={TrainingVideo}
        durationInFrames={TOTAL}
        fps={FPS}
        width={1920}
        height={1080}
    />
);
