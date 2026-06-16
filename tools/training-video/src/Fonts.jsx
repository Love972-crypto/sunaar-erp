import { useEffect, useState } from 'react';
import { continueRender, delayRender, staticFile } from 'remotion';

// Load the brand Oswald weights from the project's public/fonts before the
// first frame paints, so overlay text renders in Oswald (matches the app).
const FACES = [
    ['400', 'Oswald-Regular.ttf'],
    ['500', 'Oswald-Medium.ttf'],
    ['600', 'Oswald-SemiBold.ttf'],
    ['700', 'Oswald-Bold.ttf'],
];

export const useFonts = () => {
    const [handle] = useState(() => delayRender('load-oswald'));
    useEffect(() => {
        let cancelled = false;
        Promise.all(FACES.map(([weight, file]) => {
            const face = new FontFace('Oswald', `url(${staticFile(`fonts/${file}`)})`, { weight, style: 'normal' });
            return face.load().then((loaded) => document.fonts.add(loaded));
        }))
            .catch(() => {})
            .finally(() => { if (!cancelled) continueRender(handle); });
        return () => { cancelled = true; };
    }, [handle]);
};
