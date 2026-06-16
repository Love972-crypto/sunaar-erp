/* Synthesize a cheerful, upbeat royalty-free music loop (8 s) as a WAV.
 * Bright C-major pop progression (C–G–Am–F) at 120 BPM with a plucky bell
 * arpeggio, soft pad, four-on-the-floor kick and light hats. Looped under the
 * voice in Remotion. Output -> public/celeb/music.wav
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SR = 44100;
const BPM = 120;
const beat = 60 / BPM;            // 0.5 s
const beatsPerBar = 4;
const bars = 4;                   // 8 s loop
const N = Math.floor(bars * beatsPerBar * beat * SR);
const buf = new Float32Array(N);

const sine = (t, f) => Math.sin(2 * Math.PI * f * t);
const tri = (t, f) => { const p = (f * t) % 1; return 2 * Math.abs(2 * p - 1) - 1; };

function note(startT, dur, freq, amp, type = 'pluck', wave = 'sine') {
    const s = Math.max(0, Math.floor(startT * SR));
    const e = Math.min(N, Math.floor((startT + dur) * SR));
    for (let i = s; i < e; i++) {
        const t = (i - s) / SR;
        let env;
        if (type === 'pad') { const a = Math.min(1, t / 0.06); const r = Math.min(1, (dur - t) / 0.12); env = Math.max(0, Math.min(a, r)) * 0.8; }
        else env = Math.exp(-t * 5);                       // plucky bell
        buf[i] += (wave === 'tri' ? tri(t, freq) : sine(t, freq)) * amp * env;
    }
}
function kick(startT) {
    const s = Math.floor(startT * SR), e = Math.min(N, Math.floor((startT + 0.16) * SR));
    for (let i = s; i < e; i++) { const t = (i - s) / SR; const f = 115 * Math.exp(-t * 32) + 45; buf[i] += Math.sin(2 * Math.PI * f * t) * 0.7 * Math.exp(-t * 18); }
}
function hat(startT) {
    const s = Math.floor(startT * SR), e = Math.min(N, Math.floor((startT + 0.035) * SR));
    for (let i = s; i < e; i++) { const t = (i - s) / SR; buf[i] += (Math.random() * 2 - 1) * 0.10 * Math.exp(-t * 70); }
}

// [bass, [chord triad]] — root of the arpeggio is chord[0]
const C = [130.81, [261.63, 329.63, 392.00]];
const G = [98.00, [392.00, 493.88, 587.33]];
const Am = [110.00, [440.00, 523.25, 659.25]];
const F = [87.31, [349.23, 440.00, 523.25]];
const prog = [C, G, Am, F];

for (let bar = 0; bar < bars; bar++) {
    const [bass, chord] = prog[bar % prog.length];
    const t0 = bar * beatsPerBar * beat;
    note(t0, beat * 2, bass, 0.5, 'pluck', 'tri');
    note(t0 + 2 * beat, beat * 2, bass, 0.45, 'pluck', 'tri');
    for (const f of chord) note(t0, beatsPerBar * beat, f, 0.11, 'pad', 'sine');
    const arp = [chord[0], chord[1], chord[2], chord[0] * 2];
    for (let e = 0; e < beatsPerBar * 2; e++) note(t0 + e * (beat / 2), (beat / 2) * 0.9, arp[e % arp.length], 0.17, 'pluck', 'sine');
    for (let b = 0; b < beatsPerBar; b++) { kick(t0 + b * beat); hat(t0 + b * beat + beat / 2); }
}

// normalize
let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(buf[i]));
const g = peak > 0 ? 0.9 / peak : 1;

// 16-bit mono WAV
const data = Buffer.alloc(N * 2);
for (let i = 0; i < N; i++) {
    let v = Math.max(-1, Math.min(1, buf[i] * g));
    data.writeInt16LE((v * 32767) | 0, i * 2);
}
const head = Buffer.alloc(44);
head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
head.writeUInt32LE(SR, 24); head.writeUInt32LE(SR * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
head.write('data', 36); head.writeUInt32LE(data.length, 40);

const out = path.join(__dirname, 'public', 'celeb', 'music.wav');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([head, data]));
console.log('music.wav written:', (Buffer.concat([head, data]).length / 1024).toFixed(0), 'KB,', (N / SR).toFixed(1), 's loop');
