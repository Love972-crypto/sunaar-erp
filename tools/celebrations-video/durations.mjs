/* Parse each scene's WAV header → durations.json (Remotion times scenes to it). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIO = path.join(__dirname, 'public', 'celeb', 'audio');
const scenes = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenes.json'), 'utf8'));

function wavDuration(buf) {
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not WAVE');
    let off = 12, byteRate = 0, dataSize = 0;
    while (off + 8 <= buf.length) {
        const id = buf.toString('ascii', off, off + 4);
        const size = buf.readUInt32LE(off + 4);
        if (id === 'fmt ') byteRate = buf.readUInt32LE(off + 8 + 8);
        if (id === 'data') dataSize = size;
        off += 8 + size + (size % 2);
    }
    if (!byteRate) throw new Error('no fmt');
    return dataSize / byteRate;
}

const durations = {};
for (const s of scenes) {
    if (!s.narration) continue;
    durations[s.id] = Number(wavDuration(fs.readFileSync(path.join(AUDIO, `${s.id}.wav`))).toFixed(3));
}
fs.writeFileSync(path.join(__dirname, 'durations.json'), JSON.stringify(durations, null, 2));
console.log('durations.json:', durations);
