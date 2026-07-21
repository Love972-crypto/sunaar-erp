import { transporter, fromAddress, vendorTransporter, vendorFromAddress } from '../config/mailer.js';
import sharp from 'sharp';

/* Defensive scrub at send time — even if mailer.js's startup
 * sanitisation gets bypassed somehow (cached module, hot reload
 * skipped), force every outbound email through here so Gmail never
 * sees "Sunaar â€" The Jeweller" again. */
const cleanFrom = (from) => String(from || '')
    .replace(/[—–]/g, '-')
    .replace(/ /g, ' ')
    .replace(/[​-‍﻿]/g, '');

/* Modern, light, English OTP email — designed to render predictably
 * across Gmail / Outlook / Apple Mail (no CSS animations, no SVG
 * filters, no backdrop-filter — all stripped by mail clients).
 *
 * Layout:
 *   - White card with subtle gold rim
 *   - Plain sans-serif (system stack — Apple/Segoe/Roboto)
 *   - Big spaced OTP digits in a bordered box
 *   - One-line CTA hint + one-line security disclaimer
 *   - Tiny brand footer */
const otpTemplate = ({ name, otp, minutes }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your Sunaar verification code</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1f;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f7;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0"
               style="max-width:520px;width:100%;background:#ffffff;border-radius:16px;
                      box-shadow:0 4px 24px rgba(15,15,20,0.06),0 1px 3px rgba(15,15,20,0.04);
                      overflow:hidden;">

          <!-- Brand band -->
          <tr>
            <td style="padding:32px 40px 24px;background:linear-gradient(180deg,#fdfbf6 0%,#ffffff 100%);border-bottom:1px solid #efeae0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="font-size:18px;font-weight:700;letter-spacing:0.12em;color:#1a1a1f;text-transform:uppercase;">
                    Sunaar
                    <span style="font-weight:400;color:#8a7a55;">The Jeweller</span>
                  </td>
                  <td align="right" style="font-size:12px;color:#8a8a92;letter-spacing:0.08em;text-transform:uppercase;">
                    Security
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:36px 40px 8px;">
              <h1 style="margin:0 0 12px;font-size:22px;font-weight:600;color:#1a1a1f;letter-spacing:-0.01em;line-height:1.3;">
                Your verification code
              </h1>
              <p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#52525b;">
                Hi ${name || 'there'}, you requested a password reset for your Sunaar account.
                Use the code below to continue &mdash; it is valid for <strong style="color:#1a1a1f;">${minutes} minutes</strong>.
              </p>

              <!-- OTP box -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;">
                <tr>
                  <td align="center" style="padding:20px;background:#fafaf6;border:1px solid #e8e2d3;border-radius:12px;">
                    <div style="font-family:'SF Mono','Consolas','Roboto Mono',monospace;font-size:32px;font-weight:700;letter-spacing:14px;color:#1a1a1f;line-height:1;">
                      ${otp}
                    </div>
                    <div style="margin-top:8px;font-size:11px;color:#8a8a92;letter-spacing:0.18em;text-transform:uppercase;">
                      One-time code
                    </div>
                  </td>
                </tr>
              </table>

              <!-- Security note -->
              <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#71717a;">
                If you did not request this, you can safely ignore this email. Your account remains secure.
              </p>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#71717a;">
                Never share this code with anyone &mdash; Sunaar staff will never ask for it.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px 32px;border-top:1px solid #efeae0;background:#fdfbf6;">
              <p style="margin:0;font-size:11px;color:#8a8a92;letter-spacing:0.1em;text-transform:uppercase;text-align:center;line-height:1.6;">
                Sunaar &middot; The Jeweller
                <br>
                <span style="text-transform:none;letter-spacing:0;font-size:11px;color:#a3a3aa;">
                  This is an automated message &mdash; please do not reply.
                </span>
              </p>
            </td>
          </tr>
        </table>

        <!-- Off-card legal -->
        <p style="margin:16px 0 0;font-size:11px;color:#9a9aa1;text-align:center;">
          &copy; ${new Date().getFullYear()} Sunaar The Jeweller. All rights reserved.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

export const sendOtpEmail = ({ to, name, otp, minutes }) =>
    transporter.sendMail({
        from: cleanFrom(fromAddress),
        to,
        subject: 'Sunaar - Your verification code',
        text: `Hi ${name || 'there'},\n\nYour Sunaar verification code is: ${otp}\nIt is valid for ${minutes} minutes.\n\nIf you did not request this, you can ignore this email.\n\n- Sunaar The Jeweller`,
        html: otpTemplate({ name, otp, minutes }),
    });

/* Operational alert — fired when a scheduled data sync FAILS, so a broken
   pipeline (e.g. the upstream SP going missing) is noticed the SAME DAY
   instead of days later. Recipient: ALERT_EMAIL (falls back to MAIL_FROM_EMAIL). */
export const sendSyncAlert = ({ subject, detail }) => {
    const to = process.env.ALERT_EMAIL || process.env.MAIL_FROM_EMAIL;
    if (!to) return Promise.resolve();
    return transporter.sendMail({
        from: cleanFrom(fromAddress),
        to,
        subject: `[Sunaar ERP] Data sync FAILED — ${subject}`,
        text: `A scheduled data sync failed, so new data may not be reaching the dashboards.\n\n${detail}\n\nPlease check the upstream source (JewelDB) and the server logs (pm2 logs sunaar-erp-api).\n\n— Sunaar ERP automated alert`,
    });
};

/* ═══════════════════════ Vendor order emails ═══════════════════════
   Sent from the SEPARATE vendor mailbox (vendorTransporter / vendorFromAddress).
   No customer PII — vendor brief, inline order photos, and a login button. */

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const appBase = () => (process.env.APP_URL || 'https://erp.anvatrix.cloud').replace(/\/+$/, '');

const KIND = {
    assigned:   { subject: 'New advance order assigned', heading: 'You have a new advance order',
                  intro: 'A new advance order has been assigned to you. Please log in to confirm it.' },
    reassigned: { subject: 'An advance order was assigned to you', heading: 'An advance order was moved to you',
                  intro: 'An advance order has been assigned to you. Please log in to confirm it.' },
    reminder:   { subject: 'Advance orders pending your action', heading: 'Orders waiting for your action',
                  intro: 'You have advance orders that still need your attention.' },
};

const CATEGORY_LABEL = {
    pjws: 'PJWS Jewellery',
    gold_plain: 'Gold Plain',
    diamond: 'Diamond',
};

const rangeText = (min, max, unit) => min == null || max == null ? null : `${min}–${max} ${unit}`;

export const vendorSpecRows = ({ category, specifications } = {}) => {
    const specs = specifications || {};
    const rows = [];
    if (category) rows.push(['Category', CATEGORY_LABEL[category] || category]);
    if (category === 'pjws') {
        rows.push(['Gross weight', rangeText(specs.grossWeightMin, specs.grossWeightMax, 'g')]);
        rows.push(['Net weight', rangeText(specs.netWeightMin, specs.netWeightMax, 'g')]);
    } else if (category === 'gold_plain') {
        rows.push(['Net weight', rangeText(specs.netWeightMin, specs.netWeightMax, 'g')]);
    } else if (category === 'diamond') {
        rows.push(['Gold carat', specs.goldCarat]);
        rows.push(['Diamond color', specs.diamondColor]);
        rows.push(['Clarity', specs.clarity]);
        rows.push(['Gold color', specs.goldColor]);
        rows.push(['Diamond carat', rangeText(specs.diamondCaratMin, specs.diamondCaratMax, 'ct')]);
    }
    return rows.filter(([, value]) => value != null && value !== '');
};

const emailAttachments = async (photos = []) => {
    const attachments = [];
    for (let index = 0; index < photos.length; index++) {
        const photo = photos[index];
        if (!photo?.buffer) continue;
        const content = await sharp(photo.buffer)
            .rotate()
            .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#ffffff' })
            .jpeg({ quality: 78, mozjpeg: true })
            .toBuffer();
        const cid = `advance-order-${photo.kind || 'photo'}-${photo.id || index}@sunaar`;
        attachments.push({
            filename: `${photo.kind === 'reference' ? 'reference' : 'additional'}-${index + 1}.jpg`,
            content,
            contentType: 'image/jpeg',
            contentDisposition: 'inline',
            cid,
        });
    }
    return attachments;
};

const vendorOrderTemplate = ({
    kind, vendorName, orderNo, product, category, specifications, weightG, remark,
    items = [], toConfirm = 0, toDispatch = 0, appUrl, photoCids = [],
}) => {
    const c = KIND[kind] || KIND.assigned;
    const link = `${appUrl}/vendor/advance-orders`;
    const specHtml = vendorSpecRows({ category, specifications })
        .map(([label, value]) => `${esc(label)}: <strong style="color:#1a1a1f;">${esc(value)}</strong><br>`)
        .join('');
    const photoBlock = photoCids.length ? `
        <p style="margin:0 0 8px;font-size:13px;color:#71717a;">Order photos</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;"><tr>
          ${photoCids.map((cid) => `<td width="${Math.floor(100 / photoCids.length)}%" style="padding:3px;vertical-align:top;"><img src="cid:${esc(cid)}" alt="Order photo" style="display:block;width:100%;height:auto;max-height:180px;object-fit:contain;border:1px solid #e8e2d3;border-radius:8px;"></td>`).join('')}
        </tr></table>` : '';
    const detailBlock = kind === 'reminder'
        ? `
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;">
              <tr>
                <td align="center" style="padding:16px;background:#fafaf6;border:1px solid #e8e2d3;border-radius:12px;">
                  <span style="font-size:26px;font-weight:700;color:#1a1a1f;">${toConfirm}</span>
                  <span style="font-size:12px;color:#8a8a92;letter-spacing:0.1em;text-transform:uppercase;"> to confirm</span>
                  <span style="display:inline-block;width:18px;"></span>
                  <span style="font-size:26px;font-weight:700;color:#1a1a1f;">${toDispatch}</span>
                  <span style="font-size:12px;color:#8a8a92;letter-spacing:0.1em;text-transform:uppercase;"> to dispatch</span>
                </td>
              </tr>
            </table>
            ${items.length ? `<p style="margin:0 0 8px;font-size:13px;color:#71717a;">Orders: ${items.map((i) => `<strong style="color:#1a1a1f;">#${esc(i.order_no)}</strong>`).join(', ')}</p>` : ''}`
        : `
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;background:#fafaf6;border:1px solid #e8e2d3;border-radius:12px;">
              <tr><td style="padding:16px 20px;font-size:14px;line-height:1.9;color:#52525b;">
                <strong style="color:#1a1a1f;">Order #${esc(orderNo)}</strong><br>
                Product: <strong style="color:#1a1a1f;">${esc(product) || '—'}</strong><br>
                ${specHtml}
                ${weightG ? `Approx. weight: <strong style="color:#1a1a1f;">${esc(weightG)} g</strong><br>` : ''}
                ${remark ? `Note: <em>${esc(remark)}</em>` : ''}
              </td></tr>
            </table>`;
    return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${c.subject}</title></head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1f;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f4f7;padding:40px 16px;"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;width:100%;background:#ffffff;border-radius:16px;box-shadow:0 4px 24px rgba(15,15,20,0.06);overflow:hidden;">
      <tr><td style="padding:32px 40px 24px;background:linear-gradient(180deg,#fdfbf6 0%,#ffffff 100%);border-bottom:1px solid #efeae0;font-size:18px;font-weight:700;letter-spacing:0.12em;color:#1a1a1f;text-transform:uppercase;">Sunaar <span style="font-weight:400;color:#8a7a55;">The Jeweller</span></td></tr>
      <tr><td style="padding:36px 40px 8px;">
        <h1 style="margin:0 0 12px;font-size:21px;font-weight:600;color:#1a1a1f;line-height:1.3;">${c.heading}</h1>
        <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#52525b;">Hi ${esc(vendorName) || 'there'}, ${c.intro}</p>
        ${detailBlock}
        ${kind === 'reminder' ? '' : photoBlock}
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;"><tr><td align="center" style="border-radius:10px;background:linear-gradient(135deg,#4f46e5,#7c3aed);">
          <a href="${link}" style="display:inline-block;padding:12px 28px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">View / confirm order</a>
        </td></tr></table>
        <p style="margin:0;font-size:13px;line-height:1.6;color:#71717a;">Log in to Sunaar to confirm, reject or dispatch. Reply to this email if you have any question.</p>
      </td></tr>
      <tr><td style="padding:24px 40px 32px;border-top:1px solid #efeae0;background:#fdfbf6;text-align:center;font-size:11px;color:#8a8a92;letter-spacing:0.1em;text-transform:uppercase;line-height:1.6;">Sunaar &middot; The Jeweller<br><span style="text-transform:none;letter-spacing:0;color:#a3a3aa;">Automated order notification.</span></td></tr>
    </table>
  </td></tr></table>
</body></html>`;
};

/** Build a vendor order email. kind is assigned, reassigned, or reminder. */
export const buildVendorOrderEmailMessage = async ({ kind = 'assigned', ...data }) => {
    const c = KIND[kind] || KIND.assigned;
    const appUrl = appBase();
    const link = `${appUrl}/vendor/advance-orders`;
    const attachments = kind === 'reminder' ? [] : await emailAttachments(data.photos || []);
    const specsText = vendorSpecRows({ category: data.category, specifications: data.specifications })
        .map(([label, value]) => `${label}: ${value}`)
        .join('\n');
    const text = kind === 'reminder'
        ? `Hi ${data.vendorName || 'there'},\n\nYou have ${data.toConfirm || 0} order(s) to confirm and ${data.toDispatch || 0} to dispatch on Sunaar.\n\nView them: ${link}\n\n— Sunaar The Jeweller`
        : `Hi ${data.vendorName || 'there'},\n\n${c.intro}\n\nOrder #${data.orderNo}\nProduct: ${data.product || '-'}${specsText ? `\n${specsText}` : ''}${data.weightG ? `\nApprox. weight: ${data.weightG} g` : ''}${data.remark ? `\nNote: ${data.remark}` : ''}\nPhotos: ${attachments.length}\n\nConfirm it here: ${link}\n\n— Sunaar The Jeweller`;
    return {
        subject: `Sunaar - ${c.subject}`,
        text,
        html: vendorOrderTemplate({ kind, appUrl, ...data, photoCids: attachments.map((item) => item.cid) }),
        attachments,
    };
};

/** Send a vendor order email. kind is assigned, reassigned, or reminder. */
export const sendVendorOrderEmail = async ({ to, kind = 'assigned', ...data }) => {
    if (!to) return undefined;
    const message = await buildVendorOrderEmailMessage({ kind, ...data });
    return vendorTransporter.sendMail({
        from: cleanFrom(vendorFromAddress),
        to,
        ...message,
    });
};
