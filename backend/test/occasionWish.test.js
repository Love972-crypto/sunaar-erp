import test from 'node:test';
import assert from 'node:assert/strict';
import { requireWishEmployee, wishLink, wishAttachment, wishMobile, WISH_FILE_LIMIT } from '../src/services/occasionWish.service.js';

test('only an employee RSO signed in on the current IST day can access a private wish', () => {
    const now = Date.parse('2026-12-06T18:30:12Z');
    const employee = { account_type: 'employee', role: 'user', iat: Math.floor(now / 1000) - 12 };
    assert.doesNotThrow(() => requireWishEmployee(employee, now));
    for (const iat of [employee.iat - 1, Math.ceil(now / 1000) + 1, undefined]) {
        assert.throws(() => requireWishEmployee({ ...employee, iat }, now), { status: 401 });
    }
    assert.throws(() => requireWishEmployee({ ...employee, role: 'manager' }, now), { status: 403 });
});

test('private link accepts an HTTPS URL including its opaque fragment and never embeds login credentials', () => {
    const link = 'https://files.example.org/document?id=12&access=A%2B1#key';
    assert.equal(wishLink('  ' + link + ' '), link);
    for (const empty of [null, undefined, '', ' ']) assert.equal(wishLink(empty), null);
    for (const invalid of ['http://files.example.org', 'javascript:alert(1)', 'https://employee:secret@files.example.org',
        'https://example.org/\r\ninvalid', 'https://', 'https://example.org/' + 'a'.repeat(2048), ['https://example.org']]) {
        assert.throws(() => wishLink(invalid), { status: 400 });
    }
});

test('a wish may omit a file or attach a supported file with a matching signature within 10 MiB', () => {
    assert.equal(wishAttachment(), null);
    const file = (name, value, mime = 'application/octet-stream') => ({ originalname: name, buffer: Buffer.from(value, 'latin1'), mimetype: mime });
    const sample = file('call.WAV', 'RIFF\x20\0\0\0WAVEfmt ');
    assert.equal(wishAttachment(sample).type, 'audio/wav');
    assert.equal(wishAttachment(file('wish shot.PNG', '\x89PNG\r\n\x1a\n\0')).type, 'image/png');
    assert.equal(wishAttachment(file('wish.pdf', '%PDF-1.7\n')).type, 'application/pdf');
    for (const invalid of [file('masked.pdf', '<html>'), file('run.exe','MZ'), file('call','ID3'), file('test.wav', 'RIFF')]) {
        assert.throws(() => wishAttachment(invalid), { status: 415 });
    }
    assert.throws(() => wishAttachment(file('call.wav','')), { status: 400 });
    assert.throws(() => wishAttachment({ ...sample, buffer: Buffer.alloc(WISH_FILE_LIMIT + 1) }), { status: 413 });
});

test('dialler receives only valid India numbers or explicit international numbers, never service codes or placeholders', () => {
    for (const [input, wanted] of [
        ['+1 (202) 555-0101', '+12025550101'], ['98765 12340','+919876512340'], ['+91 98765-12340','+919876512340'],
        ['9999999999',null], ['+91 9876543210',null], ['98765;12340',null], ['*123#',null], ['+44xyz12345678',null], [null,null],
    ]) assert.equal(wishMobile(input), wanted);
});
