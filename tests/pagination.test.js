const { test } = require('node:test');
const assert = require('node:assert');
const { getPagination } = require('../utils/pagination');
const { isAllowedImageUrl, isValidImageList, isSafeHttpUrl } = require('../utils/safeUrl');

test('pagination enforces max limit', () => {
  const r = getPagination({ limit: '1000000', page: '1' }, { defaultLimit: 20, maxLimit: 100 });
  assert.strictEqual(r.limit, 100);
  assert.strictEqual(r.page, 1);
});

test('pagination defaults on invalid input', () => {
  const r = getPagination({ limit: 'abc', page: '-5' }, { defaultLimit: 20, maxLimit: 100 });
  assert.strictEqual(r.limit, 20);
  assert.strictEqual(r.page, 1);
});

test('rejects non-https and non-cloudinary image urls', () => {
  assert.strictEqual(isSafeHttpUrl('http://example.com/a.jpg'), false);
  assert.strictEqual(isAllowedImageUrl('https://evil.com/image/upload/x.jpg'), false);
  assert.strictEqual(isAllowedImageUrl('https://res.cloudinary.com/demo/image/upload/v1/x.jpg'), true);
});

test('rejects oversized image lists', () => {
  const good = 'https://res.cloudinary.com/demo/image/upload/v1/x.jpg';
  assert.strictEqual(isValidImageList([good, good, good, good, good, good], 5), false);
  assert.strictEqual(isValidImageList([good], 5), true);
  assert.strictEqual(isValidImageList('not-array', 5), false);
});
