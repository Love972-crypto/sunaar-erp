import express, { Router } from 'express';

import { receiveWebhook, verifyWebhook } from '../controllers/whatsappBusiness.controller.js';

const router = Router();

router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
});

router.get('/', verifyWebhook);
router.post(
    '/',
    express.raw({ type: ['application/json', 'application/*+json'], limit: '512kb' }),
    receiveWebhook,
);

export default router;

