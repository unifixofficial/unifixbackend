const ALLOWED_IMAGE_HOSTS = ['res.cloudinary.com'];

const isSafeHttpUrl = (value, maxLength = 2048) => {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) return false;
  let parsed = null;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return true;
};

const isAllowedImageUrl = (value, maxLength = 2048) => {
  if (!isSafeHttpUrl(value, maxLength)) return false;
  let parsed = null;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (!ALLOWED_IMAGE_HOSTS.includes(parsed.hostname)) return false;
  if (!/\.(jpg|jpeg|png|webp|gif|heic|heif)(\?.*)?$/i.test(parsed.pathname) && !parsed.pathname.includes('/image/upload/')) return false;
  return true;
};

const isValidImageList = (value, maxItems = 5) => {
  if (!Array.isArray(value)) return false;
  if (value.length > maxItems) return false;
  return value.every((v) => isAllowedImageUrl(v));
};

const escapeHtml = (value) => {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

module.exports = { isSafeHttpUrl, isAllowedImageUrl, isValidImageList, escapeHtml, ALLOWED_IMAGE_HOSTS };
