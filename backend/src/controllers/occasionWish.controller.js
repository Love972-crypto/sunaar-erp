import multer from 'multer';
import { getOccasionWish, getWishAttachment, requireWishEmployee, saveOccasionWish, WISH_FILE_LIMIT } from '../services/occasionWish.service.js';
import { sendError } from '../utils/httpError.js';

const parse = multer({ storage: multer.memoryStorage(),
    limits: { fileSize: WISH_FILE_LIMIT, files: 1, fields: 5, parts: 7, fieldSize: 8192, fieldNameSize: 40 } }).single('attachment');

export function guardWish(req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    try { requireWishEmployee(req.user); next(); }
    catch (error) { sendError(res, error, 'Could not open this occasion.'); }
}

export function parseWish(req, res, next) {
    parse(req, res, error => {
        if (!error) return next();
        const large = error.code === 'LIMIT_FILE_SIZE';
        return res.status(large ? 413 : 400).json({ message: large
            ? 'Choose an attachment up to 10 MB.' : 'Choose one attachment and check the wish details.' });
    });
}

export async function detail(req, res) {
    try { res.json(await getOccasionWish(req.user, req.query)); }
    catch (error) { sendError(res, error, 'Could not load this occasion.'); }
}

export async function save(req, res) {
    try { res.json(await saveOccasionWish(req.user, req.body || {}, req.file)); }
    catch (error) { sendError(res, error, 'Could not save the wish. Please try again.'); }
}

export async function attachment(req, res) {
    try {
        const file = await getWishAttachment(req.user, req.params.id);
        return res.attachment(file.name).set('Content-Type', file.type)
            .set('X-Content-Type-Options', 'nosniff').set('Content-Security-Policy', "default-src 'none'; sandbox").send(file.data);
    } catch (error) { sendError(res, error, 'Could not open the attachment.'); }
}
