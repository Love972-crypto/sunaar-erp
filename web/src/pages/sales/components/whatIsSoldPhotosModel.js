/* What Is Sold piece photos — the pure rules WhatIsSoldPhotos.jsx uses.
   The server (backend whatIsSoldPhotos.service.js) applies the same limits
   and has the last word; these only let the screen refuse a file before it
   is sent, in plain words. */

export const MAX_PIECE_PHOTOS = 5;
export const MAX_PIECE_PHOTO_BYTES = 8 * 1024 * 1024;
export const PIECE_PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ACCEPTED_NAME = /\.(jpe?g|png|webp)$/i;

/** The four fields that name a piece on the server, from a What Is Sold row. */
export const pieceKeyOf = (piece) => ({
    saleDate: String(piece?.sourceKey?.saleDate ?? piece?.saleDate ?? ''),
    branchCode: String(piece?.sourceKey?.branchCode ?? piece?.branchCode ?? ''),
    invoiceNo: String(piece?.sourceKey?.invoiceNo ?? piece?.invoiceNo ?? ''),
    tagId: String(piece?.sourceKey?.tagId ?? piece?.tagId ?? ''),
});

/** One string per piece, for effect dependencies. */
export const pieceIdentity = (piece) => {
    const key = pieceKeyOf(piece);
    return [key.saleDate, key.branchCode, key.invoiceNo, key.tagId].join('\u001f');
};

/** True when every field the server needs is present. */
export const isCompletePieceKey = (key) => Boolean(key?.saleDate && key?.branchCode && key?.invoiceNo && key?.tagId);

/** JPG, PNG or WEBP by type; by name only when a phone sends no usable type. */
export const isAcceptedPhotoFile = (file) => {
    const type = String(file?.type || '').toLowerCase();
    if (ACCEPTED_TYPES.has(type)) return true;
    return (!type || type === 'application/octet-stream') && ACCEPTED_NAME.test(String(file?.name || ''));
};

/**
 * Split a pick into the files to send and the ones refused, in pick order.
 * existingCount is how many photos the piece already has.
 * → { accepted: File[], refused: [{ name, reason }] }
 */
export const checkPhotoPick = (files, existingCount = 0) => {
    const room = Math.max(0, MAX_PIECE_PHOTOS - (Number(existingCount) || 0));
    const accepted = [];
    const refused = [];
    for (const file of Array.from(files || [])) {
        const name = String(file?.name || '').trim() || 'A photo';
        if (!isAcceptedPhotoFile(file)) refused.push({ name, reason: 'is not a JPG, PNG or WEBP photo' });
        else if (!(Number(file?.size) > 0)) refused.push({ name, reason: 'is empty' });
        else if (Number(file.size) > MAX_PIECE_PHOTO_BYTES) refused.push({ name, reason: 'is larger than 8 MB' });
        else if (accepted.length >= room) {
            refused.push({ name, reason: `was not added: a piece can have at most ${MAX_PIECE_PHOTOS} photos` });
        } else accepted.push(file);
    }
    return { accepted, refused };
};

/** The refused files as sentences, or '' when none was refused. */
export const refusedPhotosText = (refused) => (Array.isArray(refused) ? refused : [])
    .map(({ name, reason }) => `“${name}” ${reason}.`)
    .join(' ');

/** Why "Add photos" is unavailable, or '' when it can be used. */
export const addPhotosBlockedReason = ({ count, loaded }) => {
    if (!loaded) return 'Photos can be added once the current ones have loaded.';
    if (count >= MAX_PIECE_PHOTOS) {
        return `This piece has ${MAX_PIECE_PHOTOS} photos, the most it can have. Remove one to add another.`;
    }
    return '';
};

/** "2 of 5 photos"; '' while the count is unknown, never a guessed 0. */
export const photoCountText = (count) => (
    Number.isInteger(count) && count >= 0 ? `${count} of ${MAX_PIECE_PHOTOS} photos` : ''
);

/** Upload progress as a whole percent, or null when the size is unknown. */
export const uploadPercent = (event) => {
    const total = Number(event?.total);
    const loaded = Number(event?.loaded);
    if (!(total > 0) || !(loaded >= 0)) return null;
    return Math.min(100, Math.round(loaded * 100 / total));
};
