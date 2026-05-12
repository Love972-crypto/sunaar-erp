import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

export const generateOtp = (length = 6) => {
    const digits = '0123456789';
    let otp = '';
    const bytes = crypto.randomBytes(length);
    for (let i = 0; i < length; i++) otp += digits[bytes[i] % 10];
    return otp;
};

export const hashOtp    = (otp) => bcrypt.hash(otp, 10);
export const compareOtp = (otp, hash) => bcrypt.compare(otp, hash);
