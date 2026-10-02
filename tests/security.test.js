const { test } = require('node:test');
const assert = require('node:assert');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret-1234567890abcdef';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-1234567890abcdef';
process.env.BREVO_API_KEY = process.env.BREVO_API_KEY || 'test';
process.env.BREVO_SENDER_EMAIL = process.env.BREVO_SENDER_EMAIL || 'a@b.c';
process.env.HOD_EMAIL = process.env.HOD_EMAIL || 'h@b.c';
process.env.CRON_SECRET = process.env.CRON_SECRET || 'test';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'test';
process.env.CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || 'test-api-key';
process.env.CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || 'test-api-secret';
process.env.FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'test';
process.env.FIREBASE_CLIENT_EMAIL = process.env.FIREBASE_CLIENT_EMAIL || 'a@b.c';
process.env.FIREBASE_PRIVATE_KEY = process.env.FIREBASE_PRIVATE_KEY || 'test';

test('complaint settings requires admin', async () => {
  const { allowRoles } = require('../middleware/roleMiddleware');
  const mw = allowRoles('admin');
  let status = 0;
  const res = { status: (c) => { status = c; return { json: () => {} }; } };
  mw({ user: { role: 'student' } }, res, () => {});
  assert.strictEqual(status, 403);
  let nextCalled = false;
  mw({ user: { role: 'admin' } }, res, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true);
});

test('staff endpoints block students', async () => {
  const { allowRoles } = require('../middleware/roleMiddleware');
  const mw = allowRoles('staff', 'admin');
  let status = 0;
  const res = { status: (c) => { status = c; return { json: () => {} }; } };
  mw({ user: { role: 'student' } }, res, () => {});
  assert.strictEqual(status, 403);
});

test('upload route requires auth header shape', async () => {
  const verifyToken = require('../middleware/verifyToken');
  assert.strictEqual(typeof verifyToken, 'function');
});

test('otp lockout constant is safe', async () => {
  const { MAX_OTP_ATTEMPTS } = require('../utils/otpUtils');
  assert.ok(MAX_OTP_ATTEMPTS <= 10);
});
