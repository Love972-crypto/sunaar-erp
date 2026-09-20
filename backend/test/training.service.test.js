import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import * as XLSX from 'xlsx';

import {
    parseDriveLink,
    parseDriveFileId,
    classifyDriveFile,
    canonicalDriveUrl,
    buildPublicDriveDownloadUrl,
    buildPublicGoogleDocExportUrl,
    buildPublicGoogleSlidesExportUrl,
    inferPublicDriveMimeType,
    parseContentDispositionFilename,
    preflightDriveUrl,
    verifyStoredDriveResource,
    openDriveVideoStream,
    openDriveDocumentStream,
    assertDriveSourceRevision,
    mapDriveError,
} from '../src/services/trainingDrive.service.js';
import {
    assertInternalTrainingActor,
    issueTrainingMediaTicket,
    verifyTrainingMediaTicket,
    normalizeMediaRange,
} from '../src/services/trainingMedia.service.js';
import {
    normalizeHeartbeatDelta,
    planTrainingSessionPulse,
    normalizeTrainingReportFilters,
    buildTrainingReportWorkbook,
    serializeTrainingResource,
    heartbeatTrainingSession,
    endTrainingSession,
    listTrainingReportSessions,
} from '../src/services/training.service.js';
import { pipeDriveResponse } from '../src/controllers/training.controller.js';
import trainingRouter from '../src/routes/training.routes.js';
import { pool } from '../src/config/db.js';

const publicResponse = ({
    status = 206,
    url = 'https://drive.usercontent.google.com/download?id=publicFile12345&export=download',
    headers = {},
    body = new Uint8Array([0]),
} = {}) => {
    const response = new Response(body, { status, headers });
    Object.defineProperty(response, 'url', { value: url });
    return response;
};

test('Drive parser accepts supported Drive, Google Docs and Google Slides URL shapes', () => {
    const id = '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1';
    const resourceKey = '0-example_Public-Key';
    assert.equal(parseDriveFileId(`https://drive.google.com/file/d/${id}/view?usp=sharing`), id);
    assert.equal(parseDriveFileId(`https://drive.google.com/open?id=${id}`), id);
    assert.equal(parseDriveFileId(`https://docs.google.com/document/d/${id}/edit`), id);
    assert.equal(parseDriveFileId(`https://docs.google.com/presentation/d/${id}/edit?usp=sharing`), id);
    assert.equal(canonicalDriveUrl(id, 'document'), `https://docs.google.com/document/d/${id}/edit`);
    assert.equal(
        canonicalDriveUrl(id, 'document', null, 'application/vnd.google-apps.presentation'),
        `https://docs.google.com/presentation/d/${id}/edit`,
    );
    assert.deepEqual(
        parseDriveLink(`https://drive.google.com/file/d/${id}/view?resourcekey=${resourceKey}`),
        { fileId: id, resourceKey },
    );
    assert.equal(
        canonicalDriveUrl(id, 'video', resourceKey),
        `https://drive.google.com/file/d/${id}/view?resourcekey=${resourceKey}`,
    );
});

test('Drive parser rejects lookalike hosts and non-file links', () => {
    assert.throws(
        () => parseDriveFileId('https://drive.google.com.attacker.example/file/d/12345678901/view'),
        (error) => error.status === 422 && error.code === 'INVALID_DRIVE_URL',
    );
    assert.throws(
        () => parseDriveFileId('https://drive.google.com/drive/folders/12345678901'),
        (error) => error.status === 422 && error.code === 'INVALID_DRIVE_URL',
    );
});

test('Drive MIME classifier supports video, PDF, native Docs/Slides and rejects DOCX', () => {
    assert.equal(classifyDriveFile({ mimeType: 'video/mp4' }), 'video');
    assert.equal(classifyDriveFile({ mimeType: 'application/pdf' }), 'pdf');
    assert.equal(classifyDriveFile({ mimeType: 'application/vnd.google-apps.document' }), 'document');
    assert.equal(classifyDriveFile({ mimeType: 'application/vnd.google-apps.presentation' }), 'document');
    assert.throws(
        () => classifyDriveFile({ mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
        (error) => error.code === 'UNSUPPORTED_WORD_FILE',
    );
});

test('keyless public URLs retain resource keys and infer MIME from safe response headers', () => {
    const fileId = '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1';
    const resourceKey = '0-public_Key';
    const downloadUrl = new URL(buildPublicDriveDownloadUrl(fileId, resourceKey));
    assert.equal(downloadUrl.hostname, 'drive.google.com');
    assert.equal(downloadUrl.searchParams.get('id'), fileId);
    assert.equal(downloadUrl.searchParams.get('resourcekey'), resourceKey);
    assert.equal(downloadUrl.searchParams.get('key'), null, 'no Drive API key is sent');

    const exportUrl = new URL(buildPublicGoogleDocExportUrl(fileId, resourceKey));
    assert.equal(exportUrl.pathname, `/document/d/${fileId}/export`);
    assert.equal(exportUrl.searchParams.get('format'), 'pdf');
    assert.equal(exportUrl.searchParams.get('resourcekey'), resourceKey);

    const slidesExportUrl = new URL(buildPublicGoogleSlidesExportUrl(fileId, resourceKey));
    assert.equal(slidesExportUrl.pathname, `/presentation/d/${fileId}/export`);
    assert.equal(slidesExportUrl.searchParams.get('format'), 'pdf');
    assert.equal(slidesExportUrl.searchParams.get('resourcekey'), resourceKey);

    assert.equal(
        parseContentDispositionFilename('attachment; filename="Training Guide.pdf"'),
        'Training Guide.pdf',
    );
    assert.equal(inferPublicDriveMimeType('application/octet-stream', 'Training Guide.pdf'), 'application/pdf');
    assert.equal(inferPublicDriveMimeType('application/binary', 'lesson.mp4'), 'video/mp4');
    assert.throws(
        () => buildPublicDriveDownloadUrl(fileId, 'bad\r\nInjected: value'),
        (error) => error.status === 422 && error.code === 'INVALID_DRIVE_URL',
    );
});

test('keyless public-video preflight reads filename/type/size and permits unknown duration', async (t) => {
    const fileId = '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1';
    let requestedUrl = '';
    let requestedOptions = null;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requestedUrl = String(url);
        requestedOptions = options;
        return publicResponse({
            headers: {
                'content-type': 'video/mp4',
                'content-length': '1',
                'content-range': 'bytes 0-0/38342239',
                'content-disposition': 'attachment; filename="Training Lesson.mp4"',
                'last-modified': 'Tue, 16 Jun 2026 09:37:12 GMT',
                'accept-ranges': 'bytes',
            },
        });
    });

    const metadata = await preflightDriveUrl(
        `https://drive.google.com/file/d/${fileId}/view?resourcekey=0-public_Key`,
    );
    assert.match(requestedUrl, /drive\.google\.com\/uc/);
    assert.equal(new URL(requestedUrl).searchParams.get('key'), null);
    assert.equal(requestedOptions.headers.Range, 'bytes=0-4');
    assert.equal(metadata.sourceName, 'Training Lesson.mp4');
    assert.equal(metadata.driveMimeType, 'video/mp4');
    assert.equal(metadata.resourceType, 'video');
    assert.equal(metadata.durationSeconds, null);
    assert.match(metadata.sourceRevision, /^public-header:[a-f0-9]{64}$/);
});

test('keyless native Google Doc preflight uses public PDF export without revision claims', async (t) => {
    const fileId = '1MPm4fG_RVwwoc3sqQhC_NBjJ_T0eVVGqUBHyS0MSUVY';
    let requestedUrl = '';
    t.mock.method(globalThis, 'fetch', async (url) => {
        requestedUrl = String(url);
        return publicResponse({
            status: 200,
            url: 'https://doc-00-44-docstext.googleusercontent.com/export/public-document',
            headers: {
                'content-type': 'application/pdf',
                'content-disposition': "attachment; filename*=UTF-8''Training%20Guide.pdf",
            },
            body: Buffer.from('%PDF-'),
        });
    });

    const metadata = await preflightDriveUrl(`https://docs.google.com/document/d/${fileId}/edit`);
    assert.match(requestedUrl, /docs\.google\.com\/document\/d\//);
    assert.equal(new URL(requestedUrl).searchParams.get('format'), 'pdf');
    assert.equal(metadata.sourceName, 'Training Guide');
    assert.equal(metadata.driveMimeType, 'application/vnd.google-apps.document');
    assert.equal(metadata.resourceType, 'document');
    assert.equal(metadata.sourceRevision, null);
});

test('keyless Google Slides preflight exports the shared deck as a tracked document', async (t) => {
    const fileId = '1O1g1BGDiFT9l30_C9NpmAQ9Ckhf8LKHe';
    let requestedUrl = '';
    t.mock.method(globalThis, 'fetch', async (url) => {
        requestedUrl = String(url);
        return publicResponse({
            status: 200,
            url: 'https://doc-00-44-slides.googleusercontent.com/export/public-presentation',
            headers: {
                'content-type': 'application/pdf',
                'content-disposition': 'attachment; filename="Greeter KRA.pdf"',
            },
            body: Buffer.from('%PDF-'),
        });
    });

    const metadata = await preflightDriveUrl(
        `https://docs.google.com/presentation/d/${fileId}/edit?usp=sharing&ouid=111324981043239707242&rtpof=true&sd=true`,
    );
    const exportUrl = new URL(requestedUrl);
    assert.equal(exportUrl.pathname, `/presentation/d/${fileId}/export`);
    assert.equal(exportUrl.searchParams.get('format'), 'pdf');
    assert.equal(metadata.sourceName, 'Greeter KRA');
    assert.equal(metadata.driveMimeType, 'application/vnd.google-apps.presentation');
    assert.equal(metadata.resourceType, 'document');
    assert.equal(metadata.sourceRevision, null);
    assert.equal(metadata.canonicalUrl, `https://docs.google.com/presentation/d/${fileId}/edit`);
});

test('stored Google Slides revalidation keeps the presentation export path', async (t) => {
    const fileId = '1O1g1BGDiFT9l30_C9NpmAQ9Ckhf8LKHe';
    let requestedUrl = '';
    t.mock.method(globalThis, 'fetch', async (url) => {
        requestedUrl = String(url);
        return publicResponse({
            status: 200,
            url: 'https://doc-00-44-slides.googleusercontent.com/export/public-presentation',
            headers: {
                'content-type': 'application/pdf',
                'content-disposition': 'attachment; filename="Greeter KRA.pdf"',
            },
            body: Buffer.from('%PDF-'),
        });
    });

    const metadata = await verifyStoredDriveResource({
        drive_file_id: fileId,
        drive_resource_key: null,
        drive_mime_type: 'application/vnd.google-apps.presentation',
        drive_source_revision: null,
        resource_type: 'document',
    });

    assert.equal(new URL(requestedUrl).pathname, `/presentation/d/${fileId}/export`);
    assert.equal(metadata.driveMimeType, 'application/vnd.google-apps.presentation');
});

test('document preflight times out while waiting for a stalled PDF body', async (t) => {
    const fileId = '1stalledSlidesFile_123456';
    t.mock.method(globalThis, 'fetch', async () => publicResponse({
        status: 200,
        url: 'https://doc-00-44-slides.googleusercontent.com/export/public-presentation',
        headers: {
            'content-type': 'application/pdf',
            'content-disposition': 'attachment; filename="Stalled deck.pdf"',
        },
        body: new ReadableStream({
            pull() { return new Promise(() => {}); },
        }),
    }));

    await assert.rejects(
        preflightDriveUrl(
            `https://docs.google.com/presentation/d/${fileId}/edit`,
            { prefixTimeoutMs: 10 },
        ),
        (error) => error.status === 504 && error.code === 'DRIVE_TIMEOUT',
    );
});

test('keyless PDF preflight accepts generic binary MIME only with a PDF signature', async (t) => {
    const fileId = '1publicPdfFile_123456789';
    t.mock.method(globalThis, 'fetch', async () => publicResponse({
        headers: {
            'content-type': 'application/octet-stream',
            'content-range': 'bytes 0-4/10517',
            'content-disposition': 'attachment; filename="Training Guide.pdf"',
            'last-modified': 'Tue, 16 Jun 2026 09:37:12 GMT',
        },
        body: Buffer.from('%PDF-'),
    }));

    const metadata = await preflightDriveUrl(`https://drive.google.com/file/d/${fileId}/view`);
    assert.equal(metadata.resourceType, 'pdf');
    assert.equal(metadata.driveMimeType, 'application/pdf');
});

test('keyless PDF preflight rejects a renamed non-PDF file', async (t) => {
    const fileId = '1invalidPdfFile_1234567';
    t.mock.method(globalThis, 'fetch', async () => publicResponse({
        headers: {
            'content-type': 'application/octet-stream',
            'content-range': 'bytes 0-4/10517',
            'content-disposition': 'attachment; filename="Not Really.pdf"',
        },
        body: Buffer.from('HELLO'),
    }));

    await assert.rejects(
        () => preflightDriveUrl(`https://drive.google.com/file/d/${fileId}/view`),
        (error) => error.status === 422 && error.code === 'INVALID_PDF_FILE',
    );
});

test('keyless fetch rejects a non-Google redirect before contacting it', async (t) => {
    const fileId = '1publicRedirect_12345678';
    let requestCount = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        requestCount += 1;
        return publicResponse({
            status: 302,
            url: 'https://drive.google.com/uc',
            headers: { location: 'https://attacker.example/training.mp4' },
        });
    });

    await assert.rejects(
        () => preflightDriveUrl(`https://drive.google.com/file/d/${fileId}/view`),
        (error) => error.status === 502 && error.code === 'DRIVE_UNAVAILABLE',
    );
    assert.equal(requestCount, 1);
});

test('keyless public download rejects HTML/login pages and maps Drive failures', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => publicResponse({
        status: 200,
        url: 'https://drive.google.com/uc?export=download&id=privateFile12345',
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<html>Sign in</html>',
    }));
    await assert.rejects(
        () => preflightDriveUrl('https://drive.google.com/file/d/privateFile12345/view'),
        (error) => error.status === 422 && error.code === 'DRIVE_ACCESS_DENIED',
    );

    assert.equal(mapDriveError({ response: { status: 403 } }).code, 'DRIVE_ACCESS_DENIED');
    assert.equal(mapDriveError({ status: 413 }).code, 'GOOGLE_DOC_EXPORT_TOO_LARGE');
    assert.equal(mapDriveError(Object.assign(new Error('request aborted'), { name: 'AbortError' })).code, 'DRIVE_TIMEOUT');
});

test('keyless video stream forwards Range and resourcekey while returning 206 headers', async (t) => {
    const fileId = '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1';
    let requestedUrl = '';
    let requestedRange = '';
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requestedUrl = String(url);
        requestedRange = options.headers.Range;
        return publicResponse({
            headers: {
                'content-type': 'video/mp4',
                'content-length': '100',
                'content-range': 'bytes 100-199/38342239',
                'content-disposition': 'attachment; filename="Training Lesson.mp4"',
                'last-modified': 'Tue, 16 Jun 2026 09:37:12 GMT',
                'accept-ranges': 'bytes',
            },
            body: new Uint8Array(100),
        });
    });
    const result = await openDriveVideoStream({
        drive_file_id: fileId,
        drive_resource_key: '0-public_Key',
    }, 'bytes=100-199');
    assert.equal(requestedRange, 'bytes=100-199');
    assert.equal(new URL(requestedUrl).searchParams.get('resourcekey'), '0-public_Key');
    assert.equal(result.status, 206);
    assert.equal(result.headers.contentRange, 'bytes 100-199/38342239');
    result.stream.destroy();
});

test('keyless document stream uses the Google Slides PDF export for presentation MIME', async (t) => {
    const fileId = '1O1g1BGDiFT9l30_C9NpmAQ9Ckhf8LKHe';
    let requestedUrl = '';
    let requestedRange = '';
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requestedUrl = String(url);
        requestedRange = options.headers.Range;
        return publicResponse({
            status: 200,
            url: 'https://doc-00-44-slides.googleusercontent.com/export/public-presentation',
            headers: { 'content-type': 'application/pdf' },
            body: Buffer.from('%PDF-'),
        });
    });

    const result = await openDriveDocumentStream({
        drive_file_id: fileId,
        drive_resource_key: null,
        drive_mime_type: 'application/vnd.google-apps.presentation',
        resource_type: 'document',
    }, 'bytes=0-65535');
    const exportUrl = new URL(requestedUrl);
    assert.equal(exportUrl.pathname, `/presentation/d/${fileId}/export`);
    assert.equal(exportUrl.searchParams.get('format'), 'pdf');
    assert.equal(requestedRange, 'bytes=0-65535');
    assert.equal(result.status, 200, 'Workspace exports may ignore Range and return a full stream');
    assert.equal(result.headers.contentType, 'application/pdf');
    result.stream.destroy();
});

test('keyless PDF document stream forwards Range and validates revision without a preflight request', async (t) => {
    const fileId = '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1';
    let requestCount = 0;
    let requestedRange = '';
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        requestCount += 1;
        requestedRange = options.headers.Range;
        return publicResponse({
            headers: {
                'content-type': 'application/pdf',
                'content-length': '65536',
                'content-range': 'bytes 0-65535/4234782',
                'content-disposition': 'attachment; filename="Training Guide.pdf"',
                'accept-ranges': 'bytes',
            },
            body: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(65531)]),
        });
    });

    const result = await openDriveDocumentStream({
        drive_file_id: fileId,
        drive_resource_key: null,
        drive_mime_type: 'application/pdf',
        drive_source_revision: null,
        resource_type: 'pdf',
    }, 'bytes=0-65535');

    assert.equal(requestCount, 1);
    assert.equal(requestedRange, 'bytes=0-65535');
    assert.equal(result.status, 206);
    assert.equal(result.headers.contentRange, 'bytes 0-65535/4234782');
    result.stream.destroy();
});

test('document stream rejects an invalid PDF signature without a second Drive request', async (t) => {
    let requestCount = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        requestCount += 1;
        return publicResponse({
            status: 200,
            headers: {
                'content-type': 'application/pdf',
                'content-length': '5',
            },
            body: Buffer.from('NOTPD'),
        });
    });

    await assert.rejects(
        () => openDriveDocumentStream({
            drive_file_id: '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1',
            drive_resource_key: null,
            drive_mime_type: 'application/pdf',
            drive_source_revision: null,
            resource_type: 'pdf',
        }),
        (error) => error.status === 409 && error.code === 'DRIVE_SOURCE_TYPE_CHANGED',
    );
    assert.equal(requestCount, 1);
});

test('non-zero PDF ranges reuse the stored source name when Drive omits Content-Disposition', async (t) => {
    const sourceName = 'Training Guide.pdf';
    const lastModified = 'Tue, 16 Jun 2026 09:37:12 GMT';
    const totalLength = 1000;
    const sourceRevision = `public-header:${createHash('sha256')
        .update([lastModified, totalLength, 'application/pdf', sourceName].join('|'))
        .digest('hex')}`;

    t.mock.method(globalThis, 'fetch', async () => publicResponse({
        headers: {
            'content-type': 'application/pdf',
            'content-length': '100',
            'content-range': `bytes 100-199/${totalLength}`,
            'last-modified': lastModified,
            'accept-ranges': 'bytes',
        },
        body: Buffer.alloc(100),
    }));

    const result = await openDriveDocumentStream({
        drive_file_id: '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1',
        drive_resource_key: null,
        drive_mime_type: 'application/pdf',
        drive_source_revision: sourceRevision,
        source_name: sourceName,
        resource_type: 'pdf',
    }, 'bytes=100-199');

    assert.equal(result.status, 206);
    assert.equal(result.headers.contentRange, `bytes 100-199/${totalLength}`);
    result.stream.destroy();
});

test('source revision compares available keyless validators but tolerates unavailable Doc revision', () => {
    const revision = `public-header:${'a'.repeat(64)}`;
    assert.doesNotThrow(() => assertDriveSourceRevision(revision, revision));
    assert.doesNotThrow(() => assertDriveSourceRevision(revision, null));
    assert.throws(
        () => assertDriveSourceRevision(revision, `public-header:${'b'.repeat(64)}`),
        (error) => error.status === 409 && error.code === 'DRIVE_SOURCE_REVISION_CHANGED',
    );
});

test('internal-role gate includes every staff role and excludes vendors', () => {
    for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'inventory', 'user']) {
        assert.doesNotThrow(() => assertInternalTrainingActor({
            sub: 12,
            account_type: ['super_admin', 'admin'].includes(role) ? 'admin' : 'employee',
            role,
        }));
    }
    assert.throws(
        () => assertInternalTrainingActor({ sub: 8, account_type: 'vendor', role: 'vendor' }),
        (error) => error.status === 403 && error.code === 'TRAINING_FORBIDDEN',
    );
});

test('staff resource serialization does not expose Drive IDs or source URLs', () => {
    const row = {
        id: '5', title: 'Demo', topic: 'CRM', description: null,
        resource_type: 'video', duration_seconds: 30, status: 'published',
        source_name: 'demo.mp4', drive_file_id: 'secretDriveFile12345',
        drive_resource_key: '0-secretResourceKey',
        drive_mime_type: 'video/mp4', created_by_name: 'Admin',
        published_at: null, archived_at: null, created_at: null, updated_at: null,
    };
    const staff = serializeTrainingResource(row);
    assert.equal(staff.driveFileId, undefined);
    assert.equal(staff.driveResourceKey, undefined);
    assert.equal(staff.sourceUrl, undefined);
    const admin = serializeTrainingResource(row, { admin: true });
    assert.equal(admin.driveFileId, row.drive_file_id);
    assert.match(admin.sourceUrl, /drive\.google\.com/);
    assert.match(admin.sourceUrl, /resourcekey=0-secretResourceKey/);
});

test('admin serialization preserves a Google Slides canonical source URL', () => {
    const row = {
        id: '6', title: 'Greeter KRA', topic: 'KRA', description: null,
        resource_type: 'document', duration_seconds: null, status: 'published',
        source_name: 'Greeter KRA', drive_file_id: '1O1g1BGDiFT9l30_C9NpmAQ9Ckhf8LKHe',
        drive_resource_key: null,
        drive_mime_type: 'application/vnd.google-apps.presentation', created_by_name: 'Admin',
        published_at: null, archived_at: null, created_at: null, updated_at: null,
    };
    const staff = serializeTrainingResource(row);
    assert.equal(staff.sourceUrl, undefined);
    const admin = serializeTrainingResource(row, { admin: true });
    assert.equal(
        admin.sourceUrl,
        `https://docs.google.com/presentation/d/${row.drive_file_id}/edit`,
    );
});

test('media tickets are four-hour resource/user-bound JWTs and expired tickets fail', () => {
    const previousSecret = process.env.TRAINING_MEDIA_TOKEN_SECRET;
    const previousLoginSecret = process.env.JWT_SECRET;
    process.env.TRAINING_MEDIA_TOKEN_SECRET = 'training-test-secret-with-enough-entropy';
    process.env.JWT_SECRET = 'different-login-test-secret-with-enough-entropy';
    try {
        const actor = { sub: 17, account_type: 'employee', role: 'user' };
        const resource = {
            id: 91,
            drive_file_id: '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1',
            resource_type: 'video',
            status: 'published',
        };
        const issued = issueTrainingMediaTicket({ resource, actor });
        const payload = verifyTrainingMediaTicket(issued.token);
        assert.equal(payload.resourceId, '91');
        assert.equal(payload.accountId, '17');
        assert.equal(payload.driveFileId, undefined, 'staff-visible ticket must not expose the Drive file ID');
        assert.ok(new Date(issued.expiresAt).getTime() > Date.now() + (3 * 60 * 60 * 1000));

        const expired = jwt.sign({
            purpose: 'training_media', resourceId: '91',
            accountType: 'employee', accountId: '17', role: 'user',
        }, process.env.TRAINING_MEDIA_TOKEN_SECRET, {
            algorithm: 'HS256', subject: '17', issuer: 'sunaar-erp',
            audience: 'sunaar-training-media', expiresIn: -1,
        });
        assert.throws(
            () => verifyTrainingMediaTicket(expired),
            (error) => error.status === 401 && error.code === 'MEDIA_TICKET_EXPIRED',
        );
    } finally {
        if (previousSecret === undefined) delete process.env.TRAINING_MEDIA_TOKEN_SECRET;
        else process.env.TRAINING_MEDIA_TOKEN_SECRET = previousSecret;
        if (previousLoginSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousLoginSecret;
    }
});

test('media tickets derive a stable domain-separated key when the dedicated override is missing or blank', () => {
    const previousMedia = process.env.TRAINING_MEDIA_TOKEN_SECRET;
    const previousLogin = process.env.JWT_SECRET;
    const actor = { sub: 17, account_type: 'employee', role: 'user' };
    const resource = { id: 91, resource_type: 'video', status: 'published' };
    try {
        process.env.JWT_SECRET = 'login-secret-that-is-longer-than-thirty-two-characters';
        delete process.env.TRAINING_MEDIA_TOKEN_SECRET;

        const missingOverrideTicket = issueTrainingMediaTicket({ resource, actor });
        process.env.TRAINING_MEDIA_TOKEN_SECRET = '   ';
        const blankOverrideTicket = issueTrainingMediaTicket({ resource, actor });

        for (const issued of [missingOverrideTicket, blankOverrideTicket]) {
            const payload = verifyTrainingMediaTicket(issued.token);

            assert.equal(payload.resourceId, '91');
            assert.equal(payload.accountId, '17');
            assert.throws(
                () => jwt.verify(issued.token, process.env.JWT_SECRET, { algorithms: ['HS256'] }),
                (error) => error?.name === 'JsonWebTokenError',
                'the media ticket must not be signed directly with the login JWT secret',
            );
        }
    } finally {
        if (previousMedia === undefined) delete process.env.TRAINING_MEDIA_TOKEN_SECRET;
        else process.env.TRAINING_MEDIA_TOKEN_SECRET = previousMedia;
        if (previousLogin === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousLogin;
    }
});

test('configured media ticket override must be strong and distinct from the login secret', () => {
    const previousMedia = process.env.TRAINING_MEDIA_TOKEN_SECRET;
    const previousLogin = process.env.JWT_SECRET;
    const actor = { sub: 17, account_type: 'employee', role: 'user' };
    const resource = { id: 91, resource_type: 'video', status: 'published' };
    try {
        process.env.JWT_SECRET = 'login-secret-that-is-longer-than-thirty-two-characters';
        process.env.TRAINING_MEDIA_TOKEN_SECRET = 'short';
        assert.throws(
            () => issueTrainingMediaTicket({ resource, actor }),
            (error) => error.status === 503 && error.code === 'MEDIA_TICKET_NOT_CONFIGURED',
        );
        process.env.JWT_SECRET = 'login-secret-that-is-longer-than-thirty-two-characters';
        process.env.TRAINING_MEDIA_TOKEN_SECRET = '<optional-independent-random-secret-at-least-32-characters>';
        assert.throws(
            () => issueTrainingMediaTicket({ resource, actor }),
            (error) => error.status === 503 && error.code === 'MEDIA_TICKET_NOT_CONFIGURED',
        );
        process.env.TRAINING_MEDIA_TOKEN_SECRET = process.env.JWT_SECRET;
        assert.throws(
            () => issueTrainingMediaTicket({ resource, actor }),
            (error) => error.status === 503 && error.code === 'MEDIA_TICKET_SECRET_REUSED',
        );
        process.env.TRAINING_MEDIA_TOKEN_SECRET = '';
        process.env.JWT_SECRET = 'short';
        assert.throws(
            () => issueTrainingMediaTicket({ resource, actor }),
            (error) => error.status === 503 && error.code === 'MEDIA_TICKET_NOT_CONFIGURED',
        );
    } finally {
        if (previousMedia === undefined) delete process.env.TRAINING_MEDIA_TOKEN_SECRET;
        else process.env.TRAINING_MEDIA_TOKEN_SECRET = previousMedia;
        if (previousLogin === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousLogin;
    }
});

test('media Range validator permits one byte range only', () => {
    assert.equal(normalizeMediaRange(undefined), null);
    assert.equal(normalizeMediaRange('bytes=0-1023'), 'bytes=0-1023');
    assert.equal(normalizeMediaRange('bytes=1024-'), 'bytes=1024-');
    assert.throws(() => normalizeMediaRange('bytes=0-10,20-30'), (error) => error.status === 416);
});

test('Drive proxy forwards 206 headers and destroys upstream on cancellation', async () => {
    const request = new EventEmitter();
    request.aborted = false;
    const upstream = new PassThrough();
    const response = new PassThrough();
    response.status = (status) => { response.statusCode = status; return response; };
    response.headers = {};
    response.setHeader = (name, value) => { response.headers[name.toLowerCase()] = value; };
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));

    pipeDriveResponse(request, response, {
        status: 206,
        stream: upstream,
        headers: {
            contentType: 'video/mp4', contentLength: '4',
            contentRange: 'bytes 4-7/20', acceptRanges: 'bytes',
        },
    }, { allowCrossOrigin: true });
    upstream.end('test');
    await once(response, 'finish');
    assert.equal(response.statusCode, 206);
    assert.equal(response.headers['content-range'], 'bytes 4-7/20');
    assert.equal(response.headers['content-length'], '4');
    assert.equal(response.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.equal(Buffer.concat(chunks).toString(), 'test');

    const pdfUpstream = new PassThrough();
    const pdfResponse = new PassThrough();
    pdfResponse.status = (status) => { pdfResponse.statusCode = status; return pdfResponse; };
    pdfResponse.headers = {};
    pdfResponse.setHeader = (name, value) => { pdfResponse.headers[name.toLowerCase()] = value; };
    pipeDriveResponse(new EventEmitter(), pdfResponse, {
        status: 200,
        stream: pdfUpstream,
        headers: { contentType: 'application/octet-stream' },
    }, { contentType: 'application/pdf', forceContentType: true });
    pdfUpstream.end('%PDF-');
    await once(pdfResponse, 'finish');
    assert.equal(pdfResponse.headers['content-type'], 'application/pdf');

    const cancelledUpstream = new PassThrough();
    const cancelledResponse = new PassThrough();
    cancelledResponse.status = (status) => { cancelledResponse.statusCode = status; return cancelledResponse; };
    cancelledResponse.setHeader = () => {};
    pipeDriveResponse(new EventEmitter(), cancelledResponse, {
        status: 200,
        stream: cancelledUpstream,
        headers: {},
    });
    cancelledResponse.emit('close');
    assert.equal(cancelledUpstream.destroyed, true);
});

test('heartbeat delta is integer, non-negative, and capped at 20 seconds', () => {
    assert.equal(normalizeHeartbeatDelta(14.9), 14);
    assert.equal(normalizeHeartbeatDelta(-4), 0);
    assert.equal(normalizeHeartbeatDelta(500), 20);
    assert.throws(() => normalizeHeartbeatDelta('not-a-number'), (error) => error.code === 'INVALID_HEARTBEAT');
});

test('heartbeat sequence makes retried pulses idempotent', () => {
    const current = { last_heartbeat_sequence: 4, last_position_seconds: 31 };
    assert.deepEqual(planTrainingSessionPulse(current, {
        sequence: 5, activeSeconds: 15, playbackPositionSeconds: 46,
    }), {
        isNewSequence: true, addedSeconds: 15, nextPosition: 46, nextSequence: 5,
    });
    assert.deepEqual(planTrainingSessionPulse(current, {
        sequence: 4, activeSeconds: 15, playbackPositionSeconds: 99,
    }), {
        isNewSequence: false, addedSeconds: 0, nextPosition: 31, nextSequence: 4,
    });
});

test('heartbeat planning prevents active time exceeding server session elapsed time', () => {
    assert.equal(planTrainingSessionPulse({
        last_heartbeat_sequence: 4,
        last_position_seconds: 31,
        active_seconds: 30,
        elapsed_seconds: 30,
    }, {
        sequence: 5, activeSeconds: 20, playbackPositionSeconds: 51,
    }).addedSeconds, 0);

    assert.equal(planTrainingSessionPulse({
        last_heartbeat_sequence: 5,
        last_position_seconds: 51,
        active_seconds: 30,
        elapsed_seconds: 44.8,
    }, {
        sequence: 6, activeSeconds: 15, playbackPositionSeconds: 66,
    }).addedSeconds, 15);
});

test('session updates enforce ownership and close server-stale sessions at the last heartbeat', async () => {
    const originalConnect = pool.connect;
    let mode = 'foreign';
    let rolledBack = false;
    let timeoutSql = '';
    const fakeClient = {
        query: async (sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
            if (sql === 'ROLLBACK') { rolledBack = true; return { rows: [] }; }
            if (sql.includes('AS seconds_since_last_heartbeat')) {
                return { rows: [{
                    id: 7,
                    account_type: 'employee',
                    account_id: mode === 'foreign' ? 99 : 17,
                    session_status: 'open',
                    active_seconds: 10,
                    last_position_seconds: 12,
                    last_heartbeat_sequence: 1,
                    last_heartbeat_active_seconds: 10,
                    last_heartbeat_at: new Date('2026-07-20T04:30:00Z'),
                    seconds_since_last_heartbeat: mode === 'stale' ? 61 : 15,
                    elapsed_seconds: 75,
                    ended_at: null,
                    end_reason: null,
                }] };
            }
            if (sql.includes("SET session_status = 'timeout'")) {
                timeoutSql = sql;
                return { rows: [{
                    id: 7, active_seconds: 10, last_position_seconds: 12,
                    session_status: 'timeout', ended_at: new Date('2026-07-20T04:30:00Z'),
                    end_reason: 'timeout',
                }] };
            }
            throw new Error(`Unexpected SQL in fake client: ${sql}`);
        },
        release: () => {},
    };
    pool.connect = async () => fakeClient;
    try {
        await assert.rejects(
            () => heartbeatTrainingSession(7, {
                sequence: 2, activeSeconds: 15, playbackPositionSeconds: 27,
            }, { sub: 17, account_type: 'employee', role: 'user' }),
            (error) => error.status === 403 && error.code === 'TRAINING_SESSION_FORBIDDEN',
        );
        assert.equal(rolledBack, true);

        mode = 'stale';
        const result = await heartbeatTrainingSession(7, {
            sequence: 2, activeSeconds: 15, playbackPositionSeconds: 27,
        }, { sub: 17, account_type: 'employee', role: 'user' });
        assert.equal(result.status, 'timeout');
        assert.equal(result.endReason, 'timeout');
        assert.match(timeoutSql, /ended_at = last_heartbeat_at/);
    } finally {
        pool.connect = originalConnect;
    }
});

test('same-sequence retries acknowledge prior time and pagehide end reconciles in-flight time once', async () => {
    const originalConnect = pool.connect;
    let lastUpdateParams = null;
    const fakeClient = {
        query: async (sql, params) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
            if (sql.includes('AS seconds_since_last_heartbeat')) {
                return { rows: [{
                    id: 8, account_type: 'employee', account_id: 17,
                    session_status: 'open', active_seconds: 15,
                    last_position_seconds: 15, last_heartbeat_sequence: 1,
                    last_heartbeat_active_seconds: 15,
                    last_heartbeat_at: new Date('2026-07-20T04:30:00Z'),
                    seconds_since_last_heartbeat: 1, elapsed_seconds: 30,
                    ended_at: null, end_reason: null,
                }] };
            }
            if (sql.includes('UPDATE training.engagement_sessions')) {
                lastUpdateParams = params;
                const shouldEnd = Boolean(params[5]);
                return { rows: [{
                    id: 8,
                    active_seconds: 15 + Number(params[0]),
                    last_position_seconds: params[1],
                    session_status: shouldEnd ? 'ended' : 'open',
                    ended_at: shouldEnd ? new Date('2026-07-20T04:30:30Z') : null,
                    end_reason: shouldEnd ? params[6] : null,
                }] };
            }
            throw new Error(`Unexpected SQL in fake client: ${sql}`);
        },
        release: () => {},
    };
    pool.connect = async () => fakeClient;
    const actor = { sub: 17, account_type: 'employee', role: 'user' };
    try {
        const retried = await heartbeatTrainingSession(8, {
            sequence: 1, activeSeconds: 15, playbackPositionSeconds: 15,
        }, actor);
        assert.equal(retried.acceptedSeconds, 15);
        assert.equal(retried.status, 'open');

        const ended = await endTrainingSession(8, {
            sequence: 1, activeSeconds: 18, playbackPositionSeconds: 18,
            endReason: 'page_hidden',
        }, actor);
        assert.equal(lastUpdateParams[0], 3, 'only the unacknowledged remainder is added');
        assert.equal(lastUpdateParams[5], true, 'same-sequence pagehide request closes the session');
        assert.equal(ended.acceptedSeconds, 18, 'response acknowledges the full sequence payload');
        assert.equal(ended.activeSeconds, 18);
    } finally {
        pool.connect = originalConnect;
    }
});

test('training routes apply global staff and admin-only mutation/report guards', () => {
    const callGuard = (guard, role, accountType = 'employee') => {
        let nextCalled = false;
        const result = { status: 200, body: null };
        const response = {
            status(code) { result.status = code; return this; },
            json(body) { result.body = body; return this; },
        };
        guard({ user: { role, account_type: accountType, sub: 1 } }, response, () => { nextCalled = true; });
        return { ...result, nextCalled };
    };

    const internalRoleGuard = trainingRouter.stack.filter((layer) => !layer.route).at(-1).handle;
    for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'inventory', 'user']) {
        assert.equal(callGuard(internalRoleGuard, role).nextCalled, true);
    }
    assert.equal(callGuard(internalRoleGuard, 'vendor', 'vendor').status, 403);

    for (const [path, method] of [
        ['/resources/validate-drive', 'post'],
        ['/resources', 'post'],
        ['/resources/:id', 'patch'],
        ['/reports/summary', 'get'],
        ['/reports/snapshot', 'get'],
        ['/reports/sessions', 'get'],
        ['/reports/export.xlsx', 'get'],
    ]) {
        const layer = trainingRouter.stack.find((candidate) => (
            candidate.route?.path === path && candidate.route.methods[method]
        ));
        assert.ok(layer, `${method.toUpperCase()} ${path} route should exist`);
        const adminGuard = layer.route.stack[0].handle;
        assert.equal(callGuard(adminGuard, 'user').status, 403);
        assert.equal(callGuard(adminGuard, 'inventory').status, 403);
        assert.equal(callGuard(adminGuard, 'admin', 'admin').nextCalled, true);
        assert.equal(callGuard(adminGuard, 'super_admin', 'admin').nextCalled, true);
    }
});

test('report filters preserve explicit IST range and reject reversed ranges', () => {
    assert.deepEqual(normalizeTrainingReportFilters({
        from: '2026-07-01', to: '2026-07-20', resourceId: '5', branchId: '2', type: 'pdf', role: 'manager', q: 'Samir',
    }), {
        from: '2026-07-01', to: '2026-07-20', resourceId: 5, branchId: 2,
        type: 'pdf', role: 'manager', q: 'Samir',
    });
    assert.throws(
        () => normalizeTrainingReportFilters({ from: '2026-07-21', to: '2026-07-20' }),
        (error) => error.code === 'INVALID_REPORT_RANGE',
    );
    assert.throws(
        () => normalizeTrainingReportFilters({ from: '2026-02-30', to: '2026-03-01' }),
        (error) => error.code === 'INVALID_REPORT_RANGE',
    );
});

test('session report SQL applies inclusive calendar boundaries in Asia/Kolkata', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    pool.connect = async () => ({
        query: (sql, params) => /^(BEGIN|COMMIT|ROLLBACK)/.test(sql)
            ? Promise.resolve({ rows: [] }) : pool.query(sql, params),
        release() {},
    });
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        return sql.includes('COUNT(*)') ? { rows: [{ total: 0 }] } : { rows: [] };
    };
    try {
        await listTrainingReportSessions({ from: '2026-07-01', to: '2026-07-20' });
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
    assert.equal(calls.length, 2);
    assert.ok(calls.every(({ sql }) => sql.includes("AT TIME ZONE 'Asia/Kolkata'")));
    assert.deepEqual(calls[0].params.slice(0, 2), ['2026-07-01', '2026-07-20']);
});

test('XLSX export includes all supplied rows, IST columns, and formula-safe text', () => {
    const buffer = buildTrainingReportWorkbook({
        filters: { from: '2026-07-01', to: '2026-07-20' },
        summary: {
            kpis: { uniqueViewers: 1, sessions: 1, resourcesViewed: 1, totalActiveSeconds: 30 },
            byResource: [{
                title: '=HYPERLINK("https://bad.example")', topic: 'CRM', resourceType: 'video', sessions: 1,
                uniqueViewers: 1, totalActiveSeconds: 30, averageActiveSeconds: 30,
            }],
            byUser: [{
                userName: 'Test User', employeeCode: 'EMP1', role: 'user',
                branchIds: [2], branches: [{ id: 2, code: 'BR1', name: 'Andheri' }],
                sessions: 1, resourcesViewed: 1, totalActiveSeconds: 30,
            }],
        },
        sessions: [{
            sessionId: 10, userName: 'Test User', employeeCode: 'EMP1', role: 'user',
            branchIds: [2], branches: [{ id: 2, code: 'BR1', name: 'Andheri' }],
            resourceTitle: 'Demo', topic: 'CRM', resourceType: 'video',
            startedAt: '2026-07-20T10:00:00+05:30', endedAt: '2026-07-20T10:00:45+05:30',
            elapsedSeconds: 45, activeSeconds: 30, lastPositionSeconds: 30,
            status: 'ended', endReason: 'ended',
        }, {
            sessionId: 11, userName: '\t=2+2', employeeCode: 'EMP2', role: 'manager',
            branchIds: [], branches: [], resourceTitle: '+SUM(1,2)', topic: 'General',
            resourceType: 'pdf', startedAt: '2026-07-20T11:00:00+05:30',
            endedAt: '2026-07-20T11:00:05+05:30', elapsedSeconds: 5,
            activeSeconds: 3, lastPositionSeconds: 0, status: 'ended', endReason: 'navigation',
        }],
    });
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    /* Report info (period, filters, IST generation time) comes first (SEC-19). */
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Session Details']);
    const details = XLSX.utils.sheet_to_json(workbook.Sheets['Session Details'], { header: 1 });
    assert.ok(details[0].includes('Started (IST)'));
    assert.equal(details.length, 3, 'all matching session rows must be present');
    assert.match(details[2][1], /^'/, 'leading-whitespace formula text must be escaped');
    assert.match(details[2][5], /^'/, 'resource formula text must be escaped');
    const summaryRows = XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1 });
    assert.ok(summaryRows.flat().some((cell) => String(cell).startsWith("'=HYPERLINK")));
    assert.ok(details[1].includes('BR1 — Andheri'));
});

test('XLSX Session ID is a number cell that sorts 1, 2, 10; codes stay text (owner decision U139)', () => {
    const session = (sessionId, employeeCode) => ({
        sessionId, userName: 'Test User', employeeCode, role: 'user',
        branchIds: [], branches: [], resourceTitle: 'Demo', topic: 'CRM', resourceType: 'video',
        startedAt: '2026-07-20T10:00:00+05:30', endedAt: '2026-07-20T10:00:45+05:30',
        elapsedSeconds: 45, activeSeconds: 30, lastPositionSeconds: 30, status: 'ended', endReason: 'ended',
    });
    const buffer = buildTrainingReportWorkbook({
        filters: { from: '2026-07-01', to: '2026-07-20' },
        summary: {
            kpis: { uniqueViewers: 1, sessions: 4, resourcesViewed: 1, totalActiveSeconds: 120 },
            byResource: [],
            byUser: [],
        },
        /* A bigint id can arrive from PostgreSQL as a numeric string ('2'). */
        sessions: [session(10, '0012'), session('2', 'EMP2'), session(1, 'EMP1'), session(null, 'EMP3')],
    });
    const sheet = XLSX.read(buffer, { type: 'buffer' }).Sheets['Session Details'];
    assert.equal(sheet.A1.v, 'Session ID');
    assert.deepEqual(
        ['A2', 'A3', 'A4'].map((ref) => [sheet[ref]?.t, sheet[ref]?.v]),
        [['n', 10], ['n', 2], ['n', 1]],
        'every present Session ID is a number cell with its own value',
    );
    assert.ok(!sheet.A5 || sheet.A5.v === '', 'a missing Session ID stays blank, never 0');
    const sorted = ['A2', 'A3', 'A4'].map((ref) => sheet[ref].v).sort((left, right) => left - right);
    assert.deepEqual(sorted, [1, 2, 10], 'numeric cells sort 1, 2, 10, not 1, 10, 2');
    assert.equal(sheet.C2.t, 's', 'the employee code stays a text cell');
    assert.equal(sheet.C2.v, '0012', 'the employee code keeps its leading zeros');
});
