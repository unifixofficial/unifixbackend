const sharp = require('sharp');

const TARGET_BYTES = 500 * 1024;
const MAX_INPUT_BYTES = 15 * 1024 * 1024;
const MAX_DIMENSION = 1920;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_DOCUMENT_MIME = new Set(['application/pdf']);

const isSupportedPhoto = (mimetype, originalname) => {
  if (ALLOWED_MIME.has(mimetype)) return true;
  const lower = String(originalname || '').toLowerCase();
  return lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png') || lower.endsWith('.webp');
};

const isSupportedDocument = (mimetype, originalname) => {
  if (ALLOWED_DOCUMENT_MIME.has(mimetype)) return true;
  return String(originalname || '').toLowerCase().endsWith('.pdf');
};

const processPhoto = async (buffer, mimetype) => {
  if (!Buffer.isBuffer(buffer)) throw Object.assign(new Error('Invalid image'), { statusCode: 400 });
  if (buffer.length > MAX_INPUT_BYTES) throw Object.assign(new Error('Image too large to process'), { statusCode: 413 });
  let pipeline;
  try {
    pipeline = sharp(buffer, { failOn: 'none', unlimited: false });
    const meta = await pipeline.metadata();
    if (!meta || !meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('unsupported');
  } catch (err) {
    throw Object.assign(new Error('Invalid or unsupported image'), { statusCode: 400 });
  }
  if (buffer.length <= TARGET_BYTES) {
    try {
      const meta = await sharp(buffer, { failOn: 'none' }).metadata();
      const width = meta.width || 0;
      const height = meta.height || 0;
      if (width <= MAX_DIMENSION && height <= MAX_DIMENSION) {
        if (meta.format === 'png') {
          const out = await sharp(buffer, { failOn: 'none' }).png({ compressionLevel: 8, adaptiveFiltering: true }).toBuffer();
          if (out.length <= Math.max(buffer.length, TARGET_BYTES)) return { buffer: out.length < buffer.length ? out : buffer, compressed: out.length < buffer.length, format: 'png' };
          return { buffer, compressed: false, format: meta.format };
        }
        return { buffer, compressed: false, format: meta.format };
      }
    } catch {}
  }
  const base = sharp(buffer, { failOn: 'none', unlimited: false }).rotate();
  const meta = await base.metadata();
  let width = meta.width || MAX_DIMENSION;
  let height = meta.height || MAX_DIMENSION;
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    const ratio = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }
  const useWebp = true;
  let quality = 82;
  let out = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      if (useWebp) {
        out = await sharp(buffer, { failOn: 'none', unlimited: false }).rotate().resize(width, height, { fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
      } else {
        out = await sharp(buffer, { failOn: 'none', unlimited: false }).rotate().resize(width, height, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer();
      }
    } catch {
      throw Object.assign(new Error('Image processing failed'), { statusCode: 400 });
    }
    if (out.length <= TARGET_BYTES || quality <= 40) break;
    quality -= 12;
    if (attempt >= 2) {
      width = Math.round(width * 0.85);
      height = Math.round(height * 0.85);
    }
  }
  return { buffer: out, compressed: true, format: 'webp' };
};

module.exports = { processPhoto, isSupportedPhoto, isSupportedDocument, TARGET_BYTES, MAX_INPUT_BYTES, MAX_DIMENSION };
