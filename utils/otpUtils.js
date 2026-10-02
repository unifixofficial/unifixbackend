const crypto = require('crypto');
const prisma = require('../config/prisma');

const MAX_OTP_ATTEMPTS = 5;

const generateOTP = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

const storeOTP = async (email, otp, type) => {
  const otpType = type || 'email-verification';
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  const data = {
    otp: String(otp),
    expiresAt,
    used: false,
    createdAt: new Date(),
  };
  try {
    data.attempts = 0;
  } catch {}
  await prisma.otp.upsert({
    where: { email_type: { email, type: otpType } },
    update: data,
    create: {
      email,
      otp: String(otp),
      type: otpType,
      expiresAt,
    },
  });
};

const verifyOTP = async (email, otp, type) => {
  const otpType = type || 'email-verification';
  if (!email || !otp) return false;
  try {
    const record = await prisma.otp.findUnique({
      where: { email_type: { email, type: otpType } },
    });
    if (!record) return false;
    if (record.used) return false;
    if (new Date() > record.expiresAt) return false;
    if (typeof record.attempts === 'number' && record.attempts >= MAX_OTP_ATTEMPTS) {
      try {
        await prisma.otp.delete({ where: { email_type: { email, type: otpType } } });
      } catch {}
      return false;
    }
    if (String(record.otp).trim() !== String(otp).trim()) {
      try {
        if (typeof record.attempts === 'number') {
          await prisma.otp.update({
            where: { email_type: { email, type: otpType } },
            data: { attempts: { increment: 1 } },
          });
        }
      } catch {}
      return false;
    }
    await prisma.otp.delete({
      where: { email_type: { email, type: otpType } },
    });
    return true;
  } catch {
    return false;
  }
};

const deleteOTP = async (email, type) => {
  if (!email) return;
  try {
    const otpType = type || 'email-verification';
    await prisma.otp.deleteMany({ where: { email, type: otpType } });
  } catch {}
};

module.exports = {
  generateOTP,
  storeOTP,
  verifyOTP,
  deleteOTP,
  MAX_OTP_ATTEMPTS,
};
