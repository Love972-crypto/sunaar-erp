/* What Is Sold piece photos (owner request 4-Oct-2026): the pure rules the
   component uses, the three API calls, and the component's confirm rule. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
    MAX_PIECE_PHOTOS,
    MAX_PIECE_PHOTO_BYTES,
    addPhotosBlockedReason,
    checkPhotoPick,
    isAcceptedPhotoFile,
    isCompletePieceKey,
    photoCountText,
    pieceIdentity,
    pieceKeyOf,
    refusedPhotosText,
    uploadPercent,
} from '../src/pages/sales/components/whatIsSoldPhotosModel.js';

const ROW = {
    sourceKey: { saleDate: '2026-10-02', branchCode: 'HQ1', invoiceNo: 'INV-77', tagId: 'TG-0042' },
    saleDate: '2026-10-02', branchCode: 'HQ1', invoiceNo: 'INV-77', tagId: 'TG-0042', productName: 'BANGLE',
};
const file = (name, type, size = 1000) => ({ name, type, size });

test('the piece key comes from the What Is Sold row, sourceKey first', () => {
    assert.deepEqual(pieceKeyOf(ROW), { saleDate: '2026-10-02', branchCode: 'HQ1', invoiceNo: 'INV-77', tagId: 'TG-0042' });
    assert.deepEqual(pieceKeyOf({ ...ROW, sourceKey: undefined, tagId: 'T2' }).tagId, 'T2');
    assert.equal(isCompletePieceKey(pieceKeyOf(ROW)), true);
    assert.equal(isCompletePieceKey(pieceKeyOf({ saleDate: '2026-10-02' })), false);
    assert.equal(isCompletePieceKey(pieceKeyOf(null)), false);
    assert.notEqual(pieceIdentity(ROW), pieceIdentity({ ...ROW, sourceKey: { ...ROW.sourceKey, invoiceNo: 'INV-78' } }));
    assert.equal(pieceIdentity(ROW), pieceIdentity({ ...ROW }));
});

test('JPG, PNG and WEBP only; a blank type falls back to the name', () => {
    for (const ok of [file('a.jpg', 'image/jpeg'), file('a.png', 'image/png'), file('a.webp', 'image/webp'),
        file('a.JPEG', ''), file('a.png', 'application/octet-stream')]) {
        assert.equal(isAcceptedPhotoFile(ok), true, ok.name);
    }
    for (const bad of [file('a.gif', 'image/gif'), file('a.heic', 'image/heic'), file('a.jpg', 'image/heic'),
        file('a.pdf', 'application/pdf'), file('a.txt', ''), null]) {
        assert.equal(isAcceptedPhotoFile(bad), false, bad?.name ?? 'nothing');
    }
});

test('a pick keeps the room left, refuses the rest in plain words, in pick order', () => {
    const picked = [
        file('one.jpg', 'image/jpeg'),
        file('clip.gif', 'image/gif'),
        file('huge.png', 'image/png', MAX_PIECE_PHOTO_BYTES + 1),
        file('two.webp', 'image/webp'),
        file('three.png', 'image/png'),
        file('empty.jpg', 'image/jpeg', 0),
    ];
    const { accepted, refused } = checkPhotoPick(picked, 3);
    assert.deepEqual(accepted.map((entry) => entry.name), ['one.jpg', 'two.webp']);
    assert.deepEqual(refused, [
        { name: 'clip.gif', reason: 'is not a JPG, PNG or WEBP photo' },
        { name: 'huge.png', reason: 'is larger than 8 MB' },
        { name: 'three.png', reason: 'was not added: a piece can have at most 5 photos' },
        { name: 'empty.jpg', reason: 'is empty' },
    ]);
    assert.equal(refusedPhotosText(refused.slice(0, 2)),
        '“clip.gif” is not a JPG, PNG or WEBP photo. “huge.png” is larger than 8 MB.');
    assert.equal(refusedPhotosText([]), '');
    assert.equal(checkPhotoPick([file('a.jpg', 'image/jpeg')], MAX_PIECE_PHOTOS).accepted.length, 0, 'a full piece takes nothing');
    assert.equal(checkPhotoPick([file('a.jpg', 'image/jpeg', MAX_PIECE_PHOTO_BYTES)], 0).accepted.length, 1, 'exactly 8 MB is allowed');
    assert.equal(MAX_PIECE_PHOTOS, 5);
});

test('Add is disabled at five with a reason, and the count is never a guessed 0', () => {
    assert.equal(addPhotosBlockedReason({ count: 4, loaded: true }), '');
    assert.equal(addPhotosBlockedReason({ count: 5, loaded: true }),
        'This piece has 5 photos, the most it can have. Remove one to add another.');
    assert.match(addPhotosBlockedReason({ count: 0, loaded: false }), /once the current ones have loaded/);
    assert.equal(photoCountText(2), '2 of 5 photos');
    assert.equal(photoCountText(0), '0 of 5 photos');
    assert.equal(photoCountText(null), '');
    assert.equal(photoCountText(undefined), '');
});

test('upload progress is a whole percent, or unknown', () => {
    assert.equal(uploadPercent({ loaded: 50, total: 200 }), 25);
    assert.equal(uploadPercent({ loaded: 300, total: 200 }), 100);
    assert.equal(uploadPercent({ loaded: 10 }), null);
    assert.equal(uploadPercent(null), null);
});

test('the API calls name the piece the way the server reads it', async () => {
    const source = await fs.readFile(new URL('../src/api/sales.js', import.meta.url), 'utf8');
    const transformed = source.replace(
        "import { api } from './client.js';",
        `export const calls=[]; const api={
            get:async (url)=>{calls.push({method:'get',url});return {data:{photos:[]}};},
            post:async (url,body,config)=>{calls.push({method:'post',url,body,config});return {data:{photos:[]}};},
            delete:async (url)=>{calls.push({method:'delete',url});return {data:{photos:[]}};},
        };`,
    );
    const module = await import(`data:text/javascript;base64,${Buffer.from(transformed).toString('base64')}`);
    const key = pieceKeyOf(ROW);
    await module.salesApi.whatIsSoldPhotos(key);
    assert.equal(module.calls.at(-1).url, '/sales/what-is-sold/photos?saleDate=2026-10-02&branchCode=HQ1&invoiceNo=INV-77&tagId=TG-0042');
    await module.salesApi.whatIsSoldRemovePhoto(41, key);
    assert.equal(module.calls.at(-1).method, 'delete');
    assert.equal(module.calls.at(-1).url, '/sales/what-is-sold/photos/41?saleDate=2026-10-02&branchCode=HQ1&invoiceNo=INV-77&tagId=TG-0042');
    const progress = () => {};
    const blobs = [new Blob(['a'], { type: 'image/jpeg' }), new Blob(['b'], { type: 'image/png' })];
    await module.salesApi.whatIsSoldAddPhotos(key, blobs, { onUploadProgress: progress });
    const posted = module.calls.at(-1);
    assert.equal(posted.url, '/sales/what-is-sold/photos');
    assert.equal(posted.config.onUploadProgress, progress);
    assert.deepEqual(['saleDate', 'branchCode', 'invoiceNo', 'tagId'].map((name) => posted.body.get(name)),
        ['2026-10-02', 'HQ1', 'INV-77', 'TG-0042']);
    assert.equal(posted.body.getAll('photos').length, 2);
});

test('the component removes only after the app ConfirmDialog, never window.confirm, and uses tokens only', async () => {
    const component = await fs.readFile(new URL('../src/pages/sales/components/WhatIsSoldPhotos.jsx', import.meta.url), 'utf8');
    const css = await fs.readFile(new URL('../src/anvatrix/piece-photos.css', import.meta.url), 'utf8');
    assert.doesNotMatch(component, /window\.confirm|\bconfirm\(/);
    assert.match(component, /<ConfirmDialog[\s\S]*onConfirm=\{confirmRemove\}/);
    assert.match(component, /export function WhatIsSoldPhotos\(\{ piece, canEdit = false \}\)/);
    for (const source of [component, css]) assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'no literal colours');
});
