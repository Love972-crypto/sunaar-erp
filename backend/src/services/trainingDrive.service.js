import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

const DRIVE_DOWNLOAD_URL = 'https://drive.google.com/uc';
const GOOGLE_DOC_EXPORT_URL = 'https://docs.google.com/document/d';
const GOOGLE_SLIDES_EXPORT_URL = 'https://docs.google.com/presentation/d';
const PUBLIC_REQUEST_TIMEOUT_MS = 20_000;
const MAX_PUBLIC_REDIRECTS = 6;

const PDF_MIME = 'application/pdf';
const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';
const GOOGLE_SLIDES_MIME = 'application/vnd.google-apps.presentation';
const RAW_DOC_MIMES = new Set([
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const GENERIC_BINARY_MIMES = new Set([
    'application/binary',
    'application/octet-stream',
    'binary/octet-stream',
]);
const MIME_BY_EXTENSION = new Map([
    ['.mp4', 'video/mp4'],
    ['.m4v', 'video/x-m4v'],
    ['.mov', 'video/quicktime'],
    ['.webm', 'video/webm'],
    ['.pdf', PDF_MIME],
    ['.doc', 'application/msword'],
    ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
]);

const httpError = (status, message, code) =>
    Object.assign(new Error(message), { status, expose: true, ...(code ? { code } : {}) });

const cleanFileId = (value) => {
    const id = String(value || '').trim();
    if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) {
        throw httpError(422, 'Enter a valid Google Drive, Google Docs or Google Slides file link.', 'INVALID_DRIVE_URL');
    }
    return id;
};

const cleanResourceKey = (value) => {
    const key = String(value || '').trim();
    if (!key) return null;
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(key)) {
        throw httpError(422, 'Enter a valid Google Drive share link.', 'INVALID_DRIVE_URL');
    }
    return key;
};

const parseDriveUrl = (rawUrl) => {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        throw httpError(422, 'Enter a valid Google Drive, Google Docs or Google Slides file link.', 'INVALID_DRIVE_URL');
    }

    if (parsed.protocol !== 'https:') {
        throw httpError(422, 'Google Drive links must use HTTPS.', 'INVALID_DRIVE_URL');
    }

    const host = parsed.hostname.toLowerCase();
    let id = '';
    let sourceKind = 'blob';
    if (host === 'drive.google.com') {
        const pathMatch = parsed.pathname.match(/^\/file\/d\/([^/]+)/i);
        id = pathMatch?.[1] || parsed.searchParams.get('id') || '';
    } else if (host === 'docs.google.com') {
        const docMatch = parsed.pathname.match(/^\/document\/d\/([^/]+)/i);
        const slidesMatch = parsed.pathname.match(/^\/presentation\/d\/([^/]+)/i);
        id = docMatch?.[1] || slidesMatch?.[1] || '';
        sourceKind = slidesMatch ? 'google_slides' : 'google_doc';
    } else {
        throw httpError(422, 'Only Google Drive, Google Docs and Google Slides file links are supported.', 'INVALID_DRIVE_URL');
    }

    return {
        fileId: cleanFileId(id),
        resourceKey: cleanResourceKey(parsed.searchParams.get('resourcekey')),
        sourceKind,
    };
};

/** Accept only Google Drive files and native Google Docs/Slides URLs. */
export const parseDriveLink = (rawUrl) => {
    const { fileId, resourceKey } = parseDriveUrl(rawUrl);
    return { fileId, resourceKey };
};

export const parseDriveFileId = (rawUrl) => parseDriveLink(rawUrl).fileId;

export const canonicalDriveUrl = (fileId, resourceType, resourceKey = null, driveMimeType = null) => {
    const id = cleanFileId(fileId);
    const baseUrl = driveMimeType === GOOGLE_SLIDES_MIME
        ? `https://docs.google.com/presentation/d/${id}/edit`
        : resourceType === 'document'
            ? `https://docs.google.com/document/d/${id}/edit`
            : `https://drive.google.com/file/d/${id}/view`;
    const key = cleanResourceKey(resourceKey);
    return key ? `${baseUrl}?resourcekey=${encodeURIComponent(key)}` : baseUrl;
};

export const buildPublicDriveDownloadUrl = (fileId, resourceKey = null) => {
    const url = new URL(DRIVE_DOWNLOAD_URL);
    url.searchParams.set('export', 'download');
    url.searchParams.set('id', cleanFileId(fileId));
    const key = cleanResourceKey(resourceKey);
    if (key) url.searchParams.set('resourcekey', key);
    return url.toString();
};

export const buildPublicGoogleDocExportUrl = (fileId, resourceKey = null) => {
    const url = new URL(`${GOOGLE_DOC_EXPORT_URL}/${encodeURIComponent(cleanFileId(fileId))}/export`);
    url.searchParams.set('format', 'pdf');
    const key = cleanResourceKey(resourceKey);
    if (key) url.searchParams.set('resourcekey', key);
    return url.toString();
};

export const buildPublicGoogleSlidesExportUrl = (fileId, resourceKey = null) => {
    const url = new URL(`${GOOGLE_SLIDES_EXPORT_URL}/${encodeURIComponent(cleanFileId(fileId))}/export`);
    url.searchParams.set('format', 'pdf');
    const key = cleanResourceKey(resourceKey);
    if (key) url.searchParams.set('resourcekey', key);
    return url.toString();
};

export const classifyDriveFile = (metadata = {}) => {
    const mimeType = String(metadata.mimeType || '').trim().toLowerCase();
    if (RAW_DOC_MIMES.has(mimeType)) {
        throw httpError(
            422,
            'Word DOC/DOCX files are not supported. Convert the file to a Google Doc or PDF, then add its Drive link.',
            'UNSUPPORTED_WORD_FILE',
        );
    }
    if (mimeType.startsWith('video/')) return 'video';
    if (mimeType === PDF_MIME) return 'pdf';
    if (mimeType === GOOGLE_DOC_MIME || mimeType === GOOGLE_SLIDES_MIME) return 'document';
    throw httpError(
        422,
        'This Drive file type is not supported. Add a video, PDF, native Google Doc or Google Slides deck.',
        'UNSUPPORTED_DRIVE_FILE',
    );
};

const normalizeMimeType = (value) => String(value || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

const cleanSourceName = (value, fallback = 'Untitled Drive file') => {
    const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    const withoutPath = text.split(/[\\/]/).at(-1)?.trim();
    return withoutPath || fallback;
};

export const parseContentDispositionFilename = (value) => {
    const disposition = String(value || '');
    const extended = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
    if (extended) {
        const encoded = extended.trim().replace(/^"|"$/g, '');
        try {
            return cleanSourceName(decodeURIComponent(encoded));
        } catch {
            return cleanSourceName(encoded);
        }
    }
    const quoted = disposition.match(/filename\s*=\s*"([^"]+)"/i)?.[1];
    if (quoted) return cleanSourceName(quoted);
    const plain = disposition.match(/filename\s*=\s*([^;]+)/i)?.[1];
    return plain ? cleanSourceName(plain.replace(/^"|"$/g, '')) : null;
};

const extensionOf = (name) => String(name || '').toLowerCase().match(/\.[a-z0-9]+$/)?.[0] || '';

export const inferPublicDriveMimeType = (contentType, sourceName) => {
    const normalized = normalizeMimeType(contentType);
    if (normalized && !GENERIC_BINARY_MIMES.has(normalized)) return normalized;
    return MIME_BY_EXTENSION.get(extensionOf(sourceName)) || normalized;
};

const totalLengthFromHeaders = (headers) => {
    const contentRange = String(headers?.get?.('content-range') || '');
    const total = Number(contentRange.match(/\/(\d+)$/)?.[1]);
    if (Number.isSafeInteger(total) && total >= 0) return total;
    const contentLength = Number(headers?.get?.('content-length'));
    return Number.isSafeInteger(contentLength) && contentLength >= 0 ? contentLength : null;
};

const stablePublicRevision = ({ lastModified, totalLength, mimeType, sourceName }) => {
    if (!lastModified || !Number.isSafeInteger(totalLength)) return null;
    const digest = createHash('sha256')
        .update([lastModified, totalLength, mimeType, sourceName].join('|'))
        .digest('hex');
    return `public-header:${digest}`;
};

const isAllowedGoogleResponseUrl = (rawUrl) => {
    if (!rawUrl) return true;
    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        return parsed.protocol === 'https:' && (
            host === 'drive.google.com'
            || host === 'docs.google.com'
            || host === 'drive.usercontent.google.com'
            || host === 'googleusercontent.com'
            || host.endsWith('.googleusercontent.com')
        );
    } catch {
        return false;
    }
};

const driveErrorStatus = (error) => Number(
    error?.response?.status
    || error?.status
    || error?.statusCode
    || (Number.isFinite(Number(error?.code)) ? error.code : 0)
    || 0,
);

export const mapDriveError = (error) => {
    if (error?.status && error?.expose === true) return error;
    const status = driveErrorStatus(error);
    const signal = [error?.name, error?.code, error?.message]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

    if (status === 413 || signal.includes('exportsizelimit')) {
        return httpError(
            422,
            'This Google document is too large to export as PDF. Split it or upload a smaller PDF.',
            'GOOGLE_DOC_EXPORT_TOO_LARGE',
        );
    }
    if (status === 429) {
        return httpError(429, 'Google Drive is receiving too many requests. Wait a moment and try again.', 'DRIVE_RATE_LIMITED');
    }
    if ([400, 401, 403, 404].includes(status)) {
        return httpError(
            422,
            'This Drive file is restricted or unavailable. Set General access to Anyone with the link (Viewer), allow downloads, then try again.',
            'DRIVE_ACCESS_DENIED',
        );
    }
    if (status === 416) {
        return httpError(416, 'The requested video byte range is not available.', 'INVALID_MEDIA_RANGE');
    }
    if (signal.includes('abort')) {
        return httpError(504, 'Google Drive took too long to respond. Try again.', 'DRIVE_TIMEOUT');
    }
    return httpError(502, 'Google Drive could not provide this public file right now. Try again.', 'DRIVE_UNAVAILABLE');
};

const discardResponseBody = async (response) => {
    if (!response?.body || response.body.locked) return;
    try {
        await response.body.cancel();
    } catch (error) {
        // A response may finish between the header check and cancellation.
        if (error?.code !== 'ERR_INVALID_STATE' && error?.name !== 'TypeError') {
            throw mapDriveError(error);
        }
    }
};

const readResponsePrefix = async (response, byteCount, timeoutMs = PUBLIC_REQUEST_TIMEOUT_MS) => {
    if (!response?.body || response.body.locked) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    const deadline = Date.now() + timeoutMs;
    try {
        while (length < byteCount) {
            const remainingMs = Math.max(1, deadline - Date.now());
            let timeout;
            const { done, value } = await Promise.race([
                reader.read(),
                new Promise((_, reject) => {
                    timeout = setTimeout(() => reject(httpError(
                        504,
                        'Google Drive took too long to provide this file. Try again.',
                        'DRIVE_TIMEOUT',
                    )), remainingMs);
                    timeout.unref?.();
                }),
            ]).finally(() => clearTimeout(timeout));
            if (done) break;
            const chunk = Buffer.from(value);
            const remaining = byteCount - length;
            chunks.push(chunk.subarray(0, remaining));
            length += Math.min(chunk.length, remaining);
        }
        return Buffer.concat(chunks, length);
    } finally {
        try {
            await reader.cancel();
        } catch {
            // The small ranged response may already be fully consumed.
        }
        reader.releaseLock();
    }
};

const requestPublicDrive = async (url, { rangeHeader = null } = {}) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PUBLIC_REQUEST_TIMEOUT_MS);
    timeout.unref?.();
    let response;
    try {
        let requestUrl = String(url);
        for (let redirectCount = 0; redirectCount <= MAX_PUBLIC_REDIRECTS; redirectCount += 1) {
            if (!isAllowedGoogleResponseUrl(requestUrl)) {
                throw httpError(502, 'Google Drive returned an unexpected download location.', 'DRIVE_UNAVAILABLE');
            }
            response = await fetch(requestUrl, {
                method: 'GET',
                redirect: 'manual',
                headers: rangeHeader ? { Range: rangeHeader } : undefined,
                signal: controller.signal,
            });
            if (![301, 302, 303, 307, 308].includes(response.status)) break;

            const location = response.headers.get('location');
            await discardResponseBody(response);
            if (!location || redirectCount === MAX_PUBLIC_REDIRECTS) {
                throw httpError(502, 'Google Drive returned an invalid download redirect.', 'DRIVE_UNAVAILABLE');
            }
            const nextUrl = new URL(location, requestUrl).toString();
            if (!isAllowedGoogleResponseUrl(nextUrl)) {
                throw httpError(502, 'Google Drive returned an unexpected download location.', 'DRIVE_UNAVAILABLE');
            }
            requestUrl = nextUrl;
        }
    } catch (error) {
        throw mapDriveError(error);
    } finally {
        clearTimeout(timeout);
    }

    if (!isAllowedGoogleResponseUrl(response.url)) {
        await discardResponseBody(response);
        throw httpError(502, 'Google Drive returned an unexpected download location.', 'DRIVE_UNAVAILABLE');
    }
    if (![200, 206].includes(response.status)) {
        await discardResponseBody(response);
        throw mapDriveError({ response: { status: response.status } });
    }

    const mimeType = normalizeMimeType(response.headers.get('content-type'));
    if (!mimeType || mimeType === 'text/html' || mimeType === 'application/xhtml+xml') {
        await discardResponseBody(response);
        throw httpError(
            422,
            'This Drive file is restricted or unavailable. Set General access to Anyone with the link (Viewer), allow downloads, then try again.',
            'DRIVE_ACCESS_DENIED',
        );
    }
    return response;
};

const publicResponseMetadata = (response, { fallbackName = 'Untitled Drive file' } = {}) => {
    const sourceName = parseContentDispositionFilename(response.headers.get('content-disposition'))
        || fallbackName;
    const driveMimeType = inferPublicDriveMimeType(
        response.headers.get('content-type'),
        sourceName,
    );
    const totalLength = totalLengthFromHeaders(response.headers);
    const lastModified = response.headers.get('last-modified');
    return {
        sourceName,
        driveMimeType,
        totalLength,
        sourceRevision: stablePublicRevision({
            lastModified,
            totalLength,
            mimeType: driveMimeType,
            sourceName,
        }),
    };
};

export const preflightDriveUrl = async (
    rawUrl,
    { prefixTimeoutMs = PUBLIC_REQUEST_TIMEOUT_MS } = {},
) => {
    const { fileId, resourceKey, sourceKind } = parseDriveUrl(rawUrl);
    const isGoogleDoc = sourceKind === 'google_doc';
    const isGoogleSlides = sourceKind === 'google_slides';
    const isGoogleWorkspaceDocument = isGoogleDoc || isGoogleSlides;
    const requestUrl = isGoogleSlides
        ? buildPublicGoogleSlidesExportUrl(fileId, resourceKey)
        : isGoogleDoc
            ? buildPublicGoogleDocExportUrl(fileId, resourceKey)
            : buildPublicDriveDownloadUrl(fileId, resourceKey);
    const response = await requestPublicDrive(requestUrl, { rangeHeader: 'bytes=0-4' });
    try {
        const responseMeta = publicResponseMetadata(response, {
            fallbackName: isGoogleSlides
                ? 'Untitled Google Slides.pdf'
                : isGoogleDoc
                    ? 'Untitled Google Doc.pdf'
                    : 'Untitled Drive file',
        });
        if (isGoogleWorkspaceDocument && responseMeta.driveMimeType !== PDF_MIME) {
            throw httpError(
                422,
                'This Google document could not be exported as PDF. Check its public Viewer sharing.',
                'DRIVE_ACCESS_DENIED',
            );
        }
        const driveMimeType = isGoogleSlides
            ? GOOGLE_SLIDES_MIME
            : isGoogleDoc
                ? GOOGLE_DOC_MIME
                : responseMeta.driveMimeType;
        const resourceType = isGoogleWorkspaceDocument
            ? 'document'
            : classifyDriveFile({ mimeType: driveMimeType });
        if (isGoogleWorkspaceDocument || resourceType === 'pdf') {
            const signature = await readResponsePrefix(response, 5, prefixTimeoutMs);
            if (signature.toString('ascii') !== '%PDF-') {
                throw httpError(
                    422,
                    'This Drive file is not a valid PDF. Upload a PDF or use a native Google Doc or Google Slides link.',
                    'INVALID_PDF_FILE',
                );
            }
        }
        const sourceName = isGoogleWorkspaceDocument
            ? cleanSourceName(
                responseMeta.sourceName.replace(/\.pdf$/i, ''),
                isGoogleSlides ? 'Untitled Google Slides' : 'Untitled Google Doc',
            )
            : cleanSourceName(responseMeta.sourceName);
        return {
            driveFileId: fileId,
            driveResourceKey: resourceKey,
            driveMimeType,
            sourceRevision: isGoogleWorkspaceDocument ? null : responseMeta.sourceRevision,
            sourceName,
            resourceType,
            durationSeconds: null,
            canonicalUrl: canonicalDriveUrl(fileId, resourceType, resourceKey, driveMimeType),
        };
    } finally {
        await discardResponseBody(response);
    }
};

export const assertDriveSourceRevision = (expectedRevision, actualRevision) => {
    const expected = String(expectedRevision || '').trim();
    const actual = String(actualRevision || '').trim();
    if (expected && actual && actual !== expected) {
        throw httpError(
            409,
            'This Drive file changed after it was published. Archive this resource and create a new one from the updated file.',
            'DRIVE_SOURCE_REVISION_CHANGED',
        );
    }
};

/** Re-check public sharing and the strongest keyless source headers available. */
export const verifyStoredDriveResource = async (resource) => {
    const expectedType = String(resource?.resource_type || '');
    const metadata = await preflightDriveUrl(canonicalDriveUrl(
        resource?.drive_file_id,
        expectedType,
        resource?.drive_resource_key,
        resource?.drive_mime_type,
    ));
    if (metadata.resourceType !== expectedType) {
        throw httpError(
            409,
            'This Drive file type changed after publishing. Archive this resource and create a new one.',
            'DRIVE_SOURCE_TYPE_CHANGED',
        );
    }
    assertDriveSourceRevision(resource?.drive_source_revision, metadata.sourceRevision);
    return metadata;
};

const normalizeStreamResponse = (response, { body = response.body, stream = null } = {}) => {
    if (!body && !stream) {
        throw httpError(502, 'Google Drive returned an empty response.', 'DRIVE_UNAVAILABLE');
    }
    return {
        status: Number(response.status || 200),
        stream: stream || Readable.fromWeb(body),
        headers: {
            contentType: response.headers.get('content-type') || undefined,
            contentLength: response.headers.get('content-length') || undefined,
            contentRange: response.headers.get('content-range') || undefined,
            acceptRanges: response.headers.get('accept-ranges') || undefined,
        },
    };
};

const responseStartsAtBeginning = (response, requestedRange) => {
    if (Number(response?.status) !== 206) return true;
    const contentRange = String(response?.headers?.get?.('content-range') || '');
    if (contentRange) return /^bytes\s+0-/i.test(contentRange);
    return /^bytes=0-/i.test(String(requestedRange || ''));
};

const verifiedPdfStream = async (response) => {
    if (!response?.body || response.body.locked) {
        throw httpError(502, 'Google Drive returned an empty response.', 'DRIVE_UNAVAILABLE');
    }
    const reader = response.body.getReader();
    const initialChunks = [];
    let initialLength = 0;
    const deadline = Date.now() + PUBLIC_REQUEST_TIMEOUT_MS;

    try {
        while (initialLength < 5) {
            const remainingMs = Math.max(1, deadline - Date.now());
            let timeout;
            const { done, value } = await Promise.race([
                reader.read(),
                new Promise((_, reject) => {
                    timeout = setTimeout(() => reject(httpError(
                        504,
                        'Google Drive took too long to provide this file. Try again.',
                        'DRIVE_TIMEOUT',
                    )), remainingMs);
                    timeout.unref?.();
                }),
            ]).finally(() => clearTimeout(timeout));
            if (done) break;
            const chunk = Buffer.from(value);
            initialChunks.push(chunk);
            initialLength += chunk.length;
        }

        const signature = Buffer.concat(initialChunks, initialLength).subarray(0, 5);
        if (signature.toString('ascii') !== '%PDF-') {
            throw httpError(
                409,
                'This Drive source is no longer a valid PDF document.',
                'DRIVE_SOURCE_TYPE_CHANGED',
            );
        }
    } catch (error) {
        try { await reader.cancel(); } catch { /* already closed */ }
        reader.releaseLock();
        throw error;
    }

    const stream = Readable.from((async function* streamPdf() {
        try {
            for (const chunk of initialChunks) yield chunk;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                yield Buffer.from(value);
            }
        } finally {
            try { await reader.cancel(); } catch { /* already closed */ }
            reader.releaseLock();
        }
    }()));
    return stream;
};

export const openDriveVideoStream = async (resource, rangeHeader) => {
    const fileId = cleanFileId(resource?.drive_file_id || resource);
    const resourceKey = typeof resource === 'object' ? resource?.drive_resource_key : null;
    const response = await requestPublicDrive(
        buildPublicDriveDownloadUrl(fileId, resourceKey),
        { rangeHeader },
    );
    const responseMeta = publicResponseMetadata(response);
    if (!responseMeta.driveMimeType.startsWith('video/')) {
        await discardResponseBody(response);
        throw httpError(409, 'This Drive source is no longer a playable video.', 'DRIVE_SOURCE_TYPE_CHANGED');
    }
    return normalizeStreamResponse(response);
};

export const openDriveDocumentStream = async ({
    drive_file_id: fileId,
    drive_resource_key: resourceKey,
    drive_mime_type: driveMimeType,
    resource_type: resourceType,
    drive_source_revision: sourceRevision,
    source_name: sourceName,
}, rangeHeader = null) => {
    const id = cleanFileId(fileId);
    const isGoogleDoc = resourceType === 'document';
    const isGoogleSlides = driveMimeType === GOOGLE_SLIDES_MIME;
    const response = await requestPublicDrive(
        isGoogleSlides
            ? buildPublicGoogleSlidesExportUrl(id, resourceKey)
            : isGoogleDoc
                ? buildPublicGoogleDocExportUrl(id, resourceKey)
                : buildPublicDriveDownloadUrl(id, resourceKey),
        { rangeHeader },
    );
    const responseMeta = publicResponseMetadata(response, {
        fallbackName: cleanSourceName(sourceName, 'training-resource.pdf'),
    });
    if (responseMeta.driveMimeType !== PDF_MIME) {
        await discardResponseBody(response);
        throw httpError(409, 'This Drive source is no longer a PDF document.', 'DRIVE_SOURCE_TYPE_CHANGED');
    }
    if (!isGoogleDoc) assertDriveSourceRevision(sourceRevision, responseMeta.sourceRevision);
    const stream = responseStartsAtBeginning(response, rangeHeader)
        ? await verifiedPdfStream(response)
        : null;
    return normalizeStreamResponse(response, { stream });
};

export const TRAINING_DRIVE_MIME_TYPES = Object.freeze({
    PDF_MIME,
    GOOGLE_DOC_MIME,
    GOOGLE_SLIDES_MIME,
});
