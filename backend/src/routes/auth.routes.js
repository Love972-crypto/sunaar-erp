import { Router } from 'express';
import { body } from 'express-validator';
import rateLimit from 'express-rate-limit';
import {
    login, forgotPassword, verifyOtp, resetPassword, me,
} from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';

const router = Router();

const loginLimiter  = rateLimit({ windowMs: 15 * 60_000, max: 10, standardHeaders: true, legacyHeaders: false });
const otpLimiter    = rateLimit({ windowMs: 60 * 60_000, max: 5,  standardHeaders: true, legacyHeaders: false,
                                  message: { message: 'Too many OTP requests. Try again later.' } });
const verifyLimiter = rateLimit({ windowMs: 15 * 60_000, max: 20, standardHeaders: true, legacyHeaders: false });

router.post(
    '/login',
    loginLimiter,
    [
        body('identifier')
            .isString().withMessage('Email or employee code required.')
            .trim().notEmpty().withMessage('Email or employee code required.')
            .isLength({ max: 180 }),
        body('password')
            .isString().isLength({ min: 6 }).withMessage('Password must be at least 6 characters.'),
    ],
    login,
);

router.post(
    '/forgot-password',
    otpLimiter,
    [body('email').isEmail().withMessage('Valid email required.')],
    forgotPassword,
);

router.post(
    '/verify-otp',
    verifyLimiter,
    [
        body('email').isEmail(),
        body('otp').isLength({ min: 4, max: 8 }).withMessage('OTP must be 4–8 digits.'),
    ],
    verifyOtp,
);

router.post(
    '/reset-password',
    verifyLimiter,
    [
        body('reset_token').isString().notEmpty(),
        body('new_password')
            .isLength({ min: 8 }).withMessage('Password must be at least 8 characters.')
            .matches(/[A-Z]/).withMessage('Include at least one uppercase letter.')
            .matches(/[a-z]/).withMessage('Include at least one lowercase letter.')
            .matches(/[0-9]/).withMessage('Include at least one number.'),
    ],
    resetPassword,
);

router.get('/me', requireAuth, me);

export default router;
