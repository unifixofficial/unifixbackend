const { test } = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const { processPhoto, isSupportedPhoto, TARGET_BYTES } = require('../utils/imageProcessor');

const makeNoiseJpeg = async (w, h, quality = 100) => {
  const raw = Buffer.alloc(w * h * 3);
  let seed = 12345;
  for (let i = 0; i < raw.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = seed % 256;
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality }).toBuffer();
};

test('large photo compresses to target', async () => {
  const big = await makeNoiseJpeg(2000, 2000, 100);
  assert.ok(big.length > TARGET_BYTES);
  const out = await processPhoto(big, 'image/jpeg');
  assert.ok(out.buffer.length <= TARGET_BYTES + 20480);
});

test('small photo is not degraded', async () => {
  const small = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 30, g: 120, b: 60 } } }).jpeg({ quality: 80 }).toBuffer();
  assert.ok(small.length <= TARGET_BYTES);
  const out = await processPhoto(small, 'image/jpeg');
  assert.ok(out.buffer.length <= TARGET_BYTES);
});

test('unsupported file rejected', async () => {
  await assert.rejects(processPhoto(Buffer.from('not-an-image'), 'application/pdf'));
});

test('malicious buffer rejected', async () => {
  await assert.rejects(processPhoto(Buffer.from([0, 1, 2, 3, 4, 5]), 'image/jpeg'));
});

test('photo mime allowlist works', () => {
  assert.strictEqual(isSupportedPhoto('image/jpeg', 'a.jpg'), true);
  assert.strictEqual(isSupportedPhoto('application/pdf', 'a.pdf'), false);
});
