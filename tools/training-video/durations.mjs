/* Parse each scene's WAV header to get its exact duration (seconds) and write
 * durations.json. Remotion uses this to size each scene to its narration. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIO = path.join(__dirname, 'public', 'audio');
const scenes = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenes.json'), 'utf8'));

/** Duration of a PCM WAV = data-chunk bytes / byteRate. */
function wavDuration(buf) {
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
        throw new Error('not a RIFF/WAVE file');
    }
    let off = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (off + 8 <= buf.length) {
        const id = buf.toString('ascii', off, off + 4);
        const size = buf.readUInt32LE(off + 4);
        if (id === 'fmt ') byteRate = buf.readUInt32LE(off + 8 + 8); // byteRate field
        if (id === 'data') dataSize = size;
        off += 8 + size + (size % 2);
    }
    if (!byteRate) throw new Error('no fmt chunk');
    return dataSize / byteRate;
}

const durations = {};
for (const s of scenes) {
    if (!s.narration) continue;
    const p = path.join(AUDIO, `${s.id}.wav`);
    durations[s.id] = Number(wavDuration(fs.readFileSync(p)).toFixed(3));
}
fs.writeFileSync(path.join(__dirname, 'durations.json'), JSON.stringify(durations, null, 2));
console.log('durations.json written:', durations);
