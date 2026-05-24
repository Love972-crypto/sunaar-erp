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

/* MAIL_FROM_NAME may contain em-dashes or other Unicode (e.g.
 * "Sunaar — The Jeweller"). Some legacy mail transports send the
 * header in Latin-1 even when the body is UTF-8, which surfaces in
 * Gmail as the mojibake "â€"". Sanitise to plain ASCII (em/en dash
 * → hyphen, NBSP → space) so the sender name always renders cleanly
 * across every client. */
const sanitiseFromName = (raw = 'Sunaar The Jeweller') => raw
    .replace(/[—–]/g, '-')
    .replace(/ /g, ' ')
    .trim();

const safeFromName = sanitiseFromName(process.env.MAIL_FROM_NAME);
export const fromAddress = `"${safeFromName}" <${process.env.MAIL_FROM_EMAIL}>`;

// Verify on boot (non-blocking, logs only)
transporter.verify().then(
    () => console.log('✓ Mailer ready  (' + process.env.MAIL_USER + ')'),
    (err) => console.warn('⚠ Mailer not ready:', err.message)
);
