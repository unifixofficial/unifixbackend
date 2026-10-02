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

const runController = (fn, req) => {
  return new Promise((resolve) => {
    const res = {
      status: (code) => ({ json: (body) => resolve({ code, body }) }),
    };
    fn(req, res);
  });
};

test('upload rejects missing file without secrets', async () => {
  const { uploadPhoto } = require('../controllers/uploadController');
  const out = await runController(uploadPhoto, { file: null, body: {} });
  assert.strictEqual(out.code, 400);
  assert.ok(!JSON.stringify(out.body).includes('SECRET'));
  assert.ok(!JSON.stringify(out.body).includes('stack'));
});

test('upload rejects non-image mime', async () => {
  const { uploadPhoto } = require('../controllers/uploadController');
  const out = await runController(uploadPhoto, {
    file: { buffer: Buffer.from('MZ fake exe'), mimetype: 'application/x-msdownload', originalname: 'evil.exe' },
    body: { kind: 'profile' },
  });
  assert.strictEqual(out.code, 400);
});

test('signature never exposes secret', async () => {
  const { getSignature } = require('../controllers/uploadController');
  const out = await runController(getSignature, { query: { kind: 'profile' } });
  const text = JSON.stringify(out.body);
  assert.ok(!text.includes('SECRET'));
  assert.ok(!text.includes('PRIVATE'));
});
