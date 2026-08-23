import { Router } from 'express';

import * as controller from '../controllers/whatsappBusiness.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';

const router = Router();

/* Credential/status responses must never enter browser, proxy or service-
   worker caches. Run this before auth so 401/403 responses are protected too. */
router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    next();
});
router.use(requireAuth);
router.use(requireRole('super_admin', 'admin'));

router.get('/', controller.overview);
router.put('/', controller.save);
router.post('/validate', controller.validate);
router.post('/subscribe', controller.subscribe);

router.get('/groups', controller.listGroups);
router.post('/groups/sync', controller.syncGroups);
router.get('/groups/lookup', controller.lookupNumber);

export default router;

