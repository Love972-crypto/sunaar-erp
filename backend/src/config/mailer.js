import 'dotenv/config';
import nodemailer from 'nodemailer';

export const transporter = nodemailer.createTransport({
    host: process.env.MAIL_HOST,
    port: Number(process.env.MAIL_PORT),
    secure: false,           // STARTTLS on 587
    auth: {
        user: process.env.MAIL_USER,
        pass: process.env.MAIL_PASSWORD,
    },
});

export const fromAddress = `"${process.env.MAIL_FROM_NAME}" <${process.env.MAIL_FROM_EMAIL}>`;

// Verify on boot (non-blocking, logs only)
transporter.verify().then(
    () => console.log('✓ Mailer ready  (' + process.env.MAIL_USER + ')'),
    (err) => console.warn('⚠ Mailer not ready:', err.message)
);
