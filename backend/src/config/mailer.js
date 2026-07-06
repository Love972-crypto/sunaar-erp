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

/* ─── Vendor-facing sender ───────────────────────────────────────────────
   A SECOND, independent transporter so vendor order emails go from a separate
   mailbox (superadmin@sunaarthejeweller.com) WITHOUT touching the primary one
   (admin@anvatrix.org) used for OTP / alerts. Reuses MAIL_HOST/MAIL_PORT unless
   overridden. If VENDOR_MAIL_USER is not set, everything falls back to the
   primary transporter/from so nothing breaks before the account is configured. */
const hasVendorMailer = !!process.env.VENDOR_MAIL_USER;

export const vendorTransporter = hasVendorMailer
    ? nodemailer.createTransport({
        host: process.env.VENDOR_MAIL_HOST || process.env.MAIL_HOST,
        port: Number(process.env.VENDOR_MAIL_PORT || process.env.MAIL_PORT),
        secure: false,
        auth: {
            user: process.env.VENDOR_MAIL_USER,
            pass: process.env.VENDOR_MAIL_PASSWORD,
        },
    })
    : transporter;

const vendorFromName = sanitiseFromName(process.env.VENDOR_MAIL_FROM_NAME || process.env.MAIL_FROM_NAME);
export const vendorFromAddress = hasVendorMailer
    ? `"${vendorFromName}" <${process.env.VENDOR_MAIL_FROM_EMAIL || process.env.VENDOR_MAIL_USER}>`
    : fromAddress;

if (hasVendorMailer) {
    vendorTransporter.verify().then(
        () => console.log('✓ Vendor mailer ready  (' + process.env.VENDOR_MAIL_USER + ')'),
        (err) => console.warn('⚠ Vendor mailer not ready:', err.message)
    );
} else {
    console.log('· Vendor mailer not configured (VENDOR_MAIL_USER unset) — vendor emails use the primary sender.');
}
