import {
    getWhatsAppOverview,
    listWhatsAppGroups,
    lookupWhatsAppNumberGroups,
    saveWhatsAppConnection,
    subscribeWhatsAppWebhook,
    syncWhatsAppGroups,
    validateWhatsAppConnection,
    verifyAndParseWhatsAppWebhook,
    verifyWhatsAppWebhookChallenge,
} from '../services/whatsappBusiness.service.js';

const requestMeta = (req) => ({
    ip: req.ip,
    userAgent: req.get('user-agent'),
});

const sendError = (res, error) => {
    const status = Number(error?.status) || 500;
    const code = String(error?.code || 'WHATSAPP_OPERATION_FAILED');
    /* Never log error.message here: a future database/provider error could
       echo request context. Codes are sufficient for operational correlation. */
    if (status >= 500) console.error(`[whatsapp] ${code} (HTTP ${status})`);
    return res.status(status).json({
        message: status >= 500
            ? 'WhatsApp Business service is temporarily unavailable. Try again.'
            : (error?.message || 'WhatsApp Business operation failed.'),
        code,
        ...(Number(error?.metaCode) ? { metaCode: Number(error.metaCode) } : {}),
    });
};

export const overview = async (_req, res) => {
    try { return res.json(await getWhatsAppOverview()); }
    catch (error) { return sendError(res, error); }
};

export const save = async (req, res) => {
    try {
        const result = await saveWhatsAppConnection(req.body || {}, req.user, requestMeta(req));
        return res.json(result);
    } catch (error) { return sendError(res, error); }
};

export const validate = async (req, res) => {
    try { return res.json(await validateWhatsAppConnection(req.user, requestMeta(req))); }
    catch (error) { return sendError(res, error); }
};

export const subscribe = async (req, res) => {
    try { return res.json(await subscribeWhatsAppWebhook(req.user, requestMeta(req))); }
    catch (error) { return sendError(res, error); }
};

export const listGroups = async (req, res) => {
    try {
        return res.json(await listWhatsAppGroups({
            page: req.query?.page,
            search: req.query?.search,
        }));
    } catch (error) { return sendError(res, error); }
};

export const syncGroups = async (req, res) => {
    try { return res.json(await syncWhatsAppGroups(req.user, requestMeta(req))); }
    catch (error) { return sendError(res, error); }
};

export const lookupNumber = async (req, res) => {
    try { return res.json(await lookupWhatsAppNumberGroups(req.query?.number)); }
    catch (error) { return sendError(res, error); }
};

/* Meta calls this unauthenticated endpoint during callback verification. */
export const verifyWebhook = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const valid = await verifyWhatsAppWebhookChallenge({
            mode: req.query?.['hub.mode'],
            verifyToken: req.query?.['hub.verify_token'],
        });
        if (!valid) return res.status(403).type('text/plain').send('Verification failed');
        return res.status(200).type('text/plain').send(String(req.query?.['hub.challenge'] || ''));
    } catch (error) {
        const status = Number(error?.status) || 503;
        return res.status(status).type('text/plain').send('Verification unavailable');
    }
};

/* `req.body` is a Buffer supplied by express.raw in the public router.
   Signature validation happens inside the service before JSON.parse. */
export const receiveWebhook = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        await verifyAndParseWhatsAppWebhook({
            rawBody: req.body,
            signature: req.get('x-hub-signature-256'),
        });
        return res.status(200).json({ received: true });
    } catch (error) {
        const status = Number(error?.status) || 500;
        if (status >= 500) console.error(`[whatsapp-webhook] ${error?.code || 'FAILED'}`);
        return res.status(status).json({
            message: status === 401 ? 'Invalid webhook signature.' : 'Webhook could not be accepted.',
            code: error?.code || 'WHATSAPP_WEBHOOK_FAILED',
        });
    }
};
