/* Render frames as low-res stills for quick review:  node still.mjs 120,400,1040 */
import { bundle } from '@remotion/bundler';
import { selectComposition, renderStill } from '@remotion/renderer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frames = (process.argv[2] || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));

const serveUrl = await bundle({ entryPoint: path.join(__dirname, 'src', 'index.jsx'), publicDir: path.join(__dirname, 'public') });
const composition = await selectComposition({ serveUrl, id: 'Celebrations' });
console.log('composition frames:', composition.durationInFrames);

for (const frame of frames) {
    const output = path.join(__dirname, 'out', `f-${frame}.png`);
    await renderStill({ serveUrl, composition, output, frame, scale: 0.5, overwrite: true });
    console.log('still', frame, '->', output);
}
console.log('done');
