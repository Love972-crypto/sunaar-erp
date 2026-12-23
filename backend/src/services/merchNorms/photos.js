/* Merch norms — piece photos for the page's Stock photos and Sold views.  READ ONLY.
 *
 * A photo comes from JewelDB (EXEC SP_GetStockImages @TagId), only when the page asks for that tag
 * (a card scrolled into view). It is turned into two WebP files once, a card size (thumb, 480 px)
 * and a big one (full, 1600 px), and kept in `dir`; the next ask is answered from the file.
 * A tag without a photo is remembered for a day (<tag>.none), so the SP is not asked again at once.
 *
 *   convertPhoto(buffer)   SP image bytes → { thumb, full } WebP (sharp; BMP decoded here)
 *   createPhotoStore(...)  the file cache, one fetch per tag at a time, a few at once
 *
 * Shared by the API (merchNorms.service.js: SP through the MSSQL pool) and the laptop bridge
 * (tools/merch-norms/photo-pull.mjs: the SP and the conversion run on the server over ssh).
 */
import fs from 'node:fs';
import path from 'node:path';

export const PHOTO_SIZES = { thumb: 480, full: 1600 };
const NONE_MS = 24 * 60 * 60e3;

/** An SP IMAGE value (bytes, or base64 text) → Buffer, or null. */
export const photoBytes = (v) => {
    if (v == null) return null;
    if (Buffer.isBuffer(v)) return v.length ? v : null;
    const s = String(v).trim().replace(/^data:[^;]+;base64,/, '');
    return s.length > 32 && /^[A-Za-z0-9+/=\r\n]+$/.test(s) ? Buffer.from(s, 'base64') : null;
};

/* sharp (libvips) cannot read BMP, and some JewelDB photos are BMPs: uncompressed / bitfield
   8, 24 and 32 bpp are decoded to raw RGB here (as tools/stock-site does). */
function decodeBmp(b) {
    const dataOffset = b.readUInt32LE(10);
    const headerSize = b.readUInt32LE(14);
    const width = b.readInt32LE(18);
    const rawHeight = b.readInt32LE(22);
    const bpp = b.readUInt16LE(28);
    const compression = headerSize >= 40 ? b.readUInt32LE(30) : 0;
    if (![0, 3].includes(compression) || ![8, 24, 32].includes(bpp) || width <= 0 || !rawHeight) {
        throw new Error(`unsupported BMP (bpp=${bpp}, compression=${compression})`);
    }
    const height = Math.abs(rawHeight);
    const topDown = rawHeight < 0;
    const stride = Math.ceil((width * bpp) / 32) * 4;
    let palette = null;
    if (bpp === 8) {
        const colors = (headerSize >= 40 && b.readUInt32LE(46)) || 256;
        palette = b.subarray(14 + headerSize, 14 + headerSize + colors * 4);
    }
    const out = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
        const row = dataOffset + (topDown ? y : height - 1 - y) * stride;
        for (let x = 0; x < width; x += 1) {
            const o = (y * width + x) * 3;
            if (bpp === 8) {
                const p = b[row + x] * 4;
                out[o] = palette[p + 2]; out[o + 1] = palette[p + 1]; out[o + 2] = palette[p];
            } else {
                const p = row + x * (bpp / 8);
                out[o] = b[p + 2]; out[o + 1] = b[p + 1]; out[o + 2] = b[p];
            }
        }
    }
    return { data: out, width, height };
}

/** SP image bytes → { thumb, full } WebP buffers. Throws on bytes that are not a picture. */
export async function convertPhoto(buf) {
    /* Loaded here, not at the top: the laptop bridge uses only the store (it converts on the server). */
    const { default: sharp } = await import('sharp');
    let img;
    if (buf[0] === 0x42 && buf[1] === 0x4d) {
        const { data, width, height } = decodeBmp(buf);
        img = sharp(data, { raw: { width, height, channels: 3 } });
    } else img = sharp(buf, { failOn: 'none' }).rotate();
    await img.clone().metadata();
    const at = (px, quality) => img.clone().resize({ width: px, height: px, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' }).webp({ quality }).toBuffer();
    const [thumb, full] = await Promise.all([at(PHOTO_SIZES.thumb, 78), at(PHOTO_SIZES.full, 86)]);
    return { thumb, full };
}

/**
 * fetchPhoto(tag) → { thumb, full } | null (no photo). It may be called a few times at once
 * (`parallel`); the same tag is never fetched twice at the same time.
 */
export function createPhotoStore({ dir, fetchPhoto, parallel = 4, log = (m) => console.log(m) }) {
    for (const s of Object.keys(PHOTO_SIZES)) fs.mkdirSync(path.join(dir, s), { recursive: true });
    const safe = (tag) => String(tag).replace(/[^A-Za-z0-9_-]/g, '_');
    const file = (size, tag) => path.join(dir, size, `${safe(tag)}.webp`);
    const none = (tag) => path.join(dir, 'thumb', `${safe(tag)}.none`);
    const inflight = new Map();
    let active = 0;
    const waiters = [];
    const slot = async (fn) => {
        if (active >= parallel) await new Promise((r) => waiters.push(r));
        active += 1;
        try { return await fn(); } finally { active -= 1; waiters.shift()?.(); }
    };

    const noPhotoYet = (tag) => {
        try { return Date.now() - fs.statSync(none(tag)).mtimeMs < NONE_MS; } catch { return false; }
    };
    const fetchOnce = (tag) => {
        if (inflight.has(tag)) return inflight.get(tag);
        const p = slot(async () => {
            const got = await fetchPhoto(tag);
            if (!got) { await fs.promises.writeFile(none(tag), ''); return false; }
            for (const size of Object.keys(PHOTO_SIZES)) {
                const f = file(size, tag);
                await fs.promises.writeFile(f + '.tmp', got[size]);
                await fs.promises.rename(f + '.tmp', f);
            }
            return true;
        }).catch((e) => { log(`merch photos: ${tag}: ${e.message}`); throw e; })
            .finally(() => inflight.delete(tag));
        inflight.set(tag, p);
        return p;
    };

    /** The WebP file of a tag (size 'thumb' | 'full'), fetched first if needed; null = no photo. */
    async function photoFile(tag, size) {
        tag = String(tag ?? '').trim();
        if (!tag || tag.length > 50) return null;
        if (!PHOTO_SIZES[size]) size = 'thumb';
        const f = file(size, tag);
        if (fs.existsSync(f)) return f;
        if (noPhotoYet(tag)) return null;
        return (await fetchOnce(tag)) ? f : null;
    }
    return { photoFile };
}
