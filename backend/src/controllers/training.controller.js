import {
    listTrainingResources,
    getTrainingResource,
    validateTrainingDriveLink,
    createTrainingResource,
    updateTrainingResource,
    findTrainingResourceRecord,
    verifyTrainingResourceSource,
    isTrainingAdmin,
    startTrainingSession,
    heartbeatTrainingSession,
    endTrainingSession,
    getTrainingReportSummary,
    getTrainingReportSnapshot,
    listTrainingReportSessions,
    exportTrainingReport,
} from '../services/training.service.js';
import {
    openDriveVideoStream,
    openDriveDocumentStream,
} from '../services/trainingDrive.service.js';
import {
    issueTrainingMediaTicket,
    verifyTrainingMediaTicket,
    normalizeMediaRange,
} from '../services/trainingMedia.service.js';
import { operationalPagination } from '../utils/pagination.js';

const fail = (res, error, fallback = 'Training operation failed.') => {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('[training]', error);
    const safeKnownError = error?.expose === true;
    const message = safeKnownError ? (error?.message || fallback) : fallback;
    if (!res.headersSent) {
        return res.status(status).json({
            message,
            ...(safeKnownError && error?.code ? { code: error.code } : {}),
        });
    }
    return res.destroy(error);
};

export const pipeDriveResponse = (
    req,
    res,
    driveResponse,
    { contentType, filename, allowCrossOrigin = false, forceContentType = false } = {},
) => {
    res.status(driveResponse.status === 206 ? 206 : 200);
    res.setHeader(
        'Content-Type',
        (forceContentType ? contentType : driveResponse.headers.contentType)
            || contentType
            || 'application/octet-stream',
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (allowCrossOrigin) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (filename) res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    if (driveResponse.headers.contentLength) res.setHeader('Content-Length', driveResponse.headers.contentLength);
    if (driveResponse.headers.contentRange) res.setHeader('Content-Range', driveResponse.headers.contentRange);
    if (driveResponse.headers.acceptRanges || driveResponse.status === 206) {
        res.setHeader('Accept-Ranges', driveResponse.headers.acceptRanges || 'bytes');
    }

    const upstream = driveResponse.stream;
    upstream.once('error', (error) => {
        if (!res.headersSent) fail(res, error, 'Could not stream the training file.');
        else res.destroy(error);
    });
    const stopUpstream = () => {
        if (!upstream.destroyed) upstream.destroy();
    };
    req.once('aborted', stopUpstream);
    // Seeking, changing source, navigating, and cancelled PDF fetches close the
    // response without necessarily emitting `req.aborted`.
    res.once('close', () => {
        if (!res.writableEnded) stopUpstream();
    });
    upstream.pipe(res);
};

export const listResources = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        return res.json(await listTrainingResources({ ...req.query, page, perPage }, req.user));
    } catch (error) { return fail(res, error, 'Could not load training resources.'); }
};

export const getResource = async (req, res) => {
    try { return res.json({ data: await getTrainingResource(req.params.id, req.user) }); }
    catch (error) { return fail(res, error, 'Could not load the training resource.'); }
};

export const validateDrive = async (req, res) => {
    try {
        const driveUrl = req.body?.driveUrl ?? req.body?.drive_url;
        return res.json({ data: await validateTrainingDriveLink(driveUrl) });
    } catch (error) { return fail(res, error, 'Could not validate the Drive file.'); }
};

export const createResource = async (req, res) => {
    try { return res.status(201).json({ data: await createTrainingResource(req.body, req.user) }); }
    catch (error) { return fail(res, error, 'Could not create the training resource.'); }
};

export const updateResource = async (req, res) => {
    try { return res.json({ data: await updateTrainingResource(req.params.id, req.body, req.user) }); }
    catch (error) { return fail(res, error, 'Could not update the training resource.'); }
};

export const createMediaTicket = async (req, res) => {
    try {
        const resource = await findTrainingResourceRecord(req.params.id);
        if (resource?.status === 'published' && resource?.resource_type === 'video') {
            await verifyTrainingResourceSource(resource);
        }
        const { token, expiresAt } = issueTrainingMediaTicket({ resource, actor: req.user });
        return res.json({
            data: {
                url: `/api/training/media/${encodeURIComponent(token)}`,
                expiresAt,
            },
        });
    } catch (error) { return fail(res, error, 'Could not open the training video.'); }
};

/** Ticket-authenticated endpoint used directly by the native <video> element. */
export const streamVideo = async (req, res) => {
    try {
        const ticket = verifyTrainingMediaTicket(req.params.ticket);
        const resource = await findTrainingResourceRecord(ticket.resourceId);
        if (!resource
            || resource.status !== 'published'
            || resource.resource_type !== 'video') {
            const error = Object.assign(new Error('Published training video not found.'), {
                status: 404, code: 'TRAINING_VIDEO_NOT_FOUND', expose: true,
            });
            throw error;
        }
        const range = normalizeMediaRange(req.headers.range);
        const driveResponse = await openDriveVideoStream(resource, range);
        return pipeDriveResponse(req, res, driveResponse, {
            contentType: resource.drive_mime_type || 'video/mp4',
            allowCrossOrigin: true,
        });
    } catch (error) { return fail(res, error, 'Could not stream the training video.'); }
};

export const streamDocument = async (req, res) => {
    try {
        const resource = await findTrainingResourceRecord(req.params.id);
        const canRead = resource && (resource.status === 'published' || isTrainingAdmin(req.user));
        if (!canRead) {
            throw Object.assign(new Error('Training document not found.'), {
                status: 404, code: 'TRAINING_DOCUMENT_NOT_FOUND', expose: true,
            });
        }
        if (!['pdf', 'document'].includes(resource.resource_type)) {
            throw Object.assign(new Error('This training resource is not a document.'), {
                status: 422, code: 'NOT_A_TRAINING_DOCUMENT', expose: true,
            });
        }
        // Validate type/revision from the same streamed response so PDF.js can
        // begin progressively without a second Drive request.
        const range = normalizeMediaRange(req.headers.range);
        const driveResponse = await openDriveDocumentStream(resource, range);
        return pipeDriveResponse(req, res, driveResponse, {
            contentType: 'application/pdf',
            filename: `training-resource-${resource.id}.pdf`,
            forceContentType: true,
        });
    } catch (error) { return fail(res, error, 'Could not load the training document.'); }
};

export const startSession = async (req, res) => {
    try { return res.status(201).json({ data: await startTrainingSession(req.params.id, req.user, req.body) }); }
    catch (error) { return fail(res, error, 'Could not start the training session.'); }
};

export const heartbeatSession = async (req, res) => {
    try { return res.json({ data: await heartbeatTrainingSession(req.params.id, req.body, req.user) }); }
    catch (error) { return fail(res, error, 'Could not record training activity.'); }
};

export const endSession = async (req, res) => {
    try { return res.json({ data: await endTrainingSession(req.params.id, req.body, req.user) }); }
    catch (error) { return fail(res, error, 'Could not close the training session.'); }
};

export const reportSummary = async (req, res) => {
    try {
        const { kpis, byResource, byUser } = await getTrainingReportSummary(req.query);
        return res.json({ data: { kpis, byResource, byUser } });
    } catch (error) { return fail(res, error, 'Could not load the training report.'); }
};

export const reportSnapshot = async (req, res) => {
    try {
        return res.json({ data: await getTrainingReportSnapshot(req.query) });
    } catch (error) { return fail(res, error, 'Could not load the training report.'); }
};

export const reportSessions = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        return res.json(await listTrainingReportSessions({ ...req.query, page, perPage }));
    } catch (error) { return fail(res, error, 'Could not load training sessions.'); }
};

export const exportReport = async (req, res) => {
    try {
        const { buffer, filename } = await exportTrainingReport(req.query);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        res.setHeader('Cache-Control', 'private, no-store');
        return res.end(buffer);
    } catch (error) { return fail(res, error, 'Could not export the training report.'); }
};
