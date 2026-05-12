import { transporter, fromAddress } from '../config/mailer.js';

const otpTemplate = ({ name, otp, minutes }) => `
<!doctype html>
<html><body style="margin:0;background:#0b0908;font-family:'Helvetica Neue',Arial,sans-serif;color:#f5e6d3;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0908;padding:48px 16px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0"
             style="background:linear-gradient(180deg,#14100c 0%,#0b0908 100%);
                    border:1px solid #3a2d1e;border-radius:14px;overflow:hidden;">

        <tr><td style="padding:36px 40px 8px 40px;text-align:center;border-bottom:1px solid #2a2014;">
          <div style="font-family:Georgia,'Times New Roman',serif;font-size:11px;letter-spacing:6px;color:#c9a961;text-transform:uppercase;">Sunaar</div>
          <div style="font-family:Georgia,'Times New Roman',serif;font-size:26px;letter-spacing:8px;color:#f5e6d3;margin-top:6px;">THE&nbsp;JEWELLER</div>
          <div style="height:1px;width:60px;background:#c9a961;margin:14px auto 0;"></div>
        </td></tr>

        <tr><td style="padding:36px 40px 8px;">
          <p style="margin:0 0 12px;font-size:14px;color:#cdb88e;letter-spacing:1px;text-transform:uppercase;">Password Reset</p>
          <p style="margin:0 0 24px;font-size:16px;line-height:1.6;color:#e9d9bf;">
            Namaste ${name || 'there'},<br/>
            Aapne password reset request kiya hai. Neeche diya gaya code aapka OTP hai —
            kripya isse <b>${minutes} minute</b> ke andar use karein.
          </p>

          <div style="margin:24px 0 8px;text-align:center;">
            <div style="display:inline-block;padding:18px 28px;border:1px solid #c9a961;
                        border-radius:10px;background:#1a1410;">
              <span style="font-family:'Courier New',monospace;font-size:34px;letter-spacing:14px;color:#f1d99a;">${otp}</span>
            </div>
          </div>

          <p style="margin:24px 0 0;font-size:13px;color:#9a8870;line-height:1.6;">
            Agar yeh aapne request nahi kiya, toh is email ko ignore karein —
            aapka account safe hai.
          </p>
        </td></tr>

        <tr><td style="padding:28px 40px 36px;border-top:1px solid #2a2014;">
          <p style="margin:0;font-size:11px;color:#7a6a52;letter-spacing:1.5px;text-transform:uppercase;text-align:center;">
            Sunaar — The Jeweller &nbsp;•&nbsp; Heritage of Heirlooms
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

export const sendOtpEmail = ({ to, name, otp, minutes }) =>
    transporter.sendMail({
        from: fromAddress,
        to,
        subject: 'Sunaar — Your Password Reset OTP',
        text: `Your OTP is ${otp}. It will expire in ${minutes} minutes.`,
        html: otpTemplate({ name, otp, minutes }),
    });
