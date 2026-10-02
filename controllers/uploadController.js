const multer = require('multer');
const { sendSuccess, sendError } = require('../utils/response');
const { processPhoto, isSupportedPhoto, isSupportedDocument, MAX_INPUT_BYTES } = require('../utils/imageProcessor');
const { uploadBuffer, buildSignature } = require('../services/cloudinaryService');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_INPUT_BYTES, files: 1 },
});

let activeJobs = 0;
const MAX_CONCURRENT_JOBS = 4;
const waiters = [];

const acquireSlot = () => {
  if (activeJobs < MAX_CONCURRENT_JOBS) {
    activeJobs++;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiters.push(resolve));
};

const releaseSlot = () => {
  activeJobs--;
  const next = waiters.shift();
  if (next) {
    activeJobs++;
    next();
  }
};

const uploadPhoto = async (req, res) => {
  await acquireSlot();
  try {
    if (!req.file || !req.file.buffer) return sendError(res, 'Photo is required', 400);
    const kind = typeof req.body.kind === 'string' ? req.body.kind : 'general';
    const allowedKinds = new Set(['profile', 'complaint', 'lostfound', 'general', 'idcard', 'document']);
    const folder = allowedKinds.has(kind) ? `unifix/${kind}` : 'unifix/general';
    if (kind === 'document') {
      if (!isSupportedDocument(req.file.mimetype, req.file.originalname)) return sendError(res, 'Only PDF documents are allowed', 400);
      const buf = req.file.buffer;
      req.file.buffer = null;
      const result = await uploadBuffer(buf, { folder: 'unifix/documents', resourceType: 'auto' });
      return sendSuccess(res, { url: result.secure_url, publicId: result.public_id, bytes: result.bytes, compressed: false, format: 'pdf' });
    }
    if (!isSupportedPhoto(req.file.mimetype, req.file.originalname)) return sendError(res, 'Only JPEG, PNG, or WebP photos are allowed', 400);
    const { buffer, compressed, format } = await processPhoto(req.file.buffer, req.file.mimetype);
    req.file.buffer = null;
    const result = await uploadBuffer(buffer, { folder });
    sendSuccess(res, { url: result.secure_url, publicId: result.public_id, bytes: result.bytes, compressed, format });
  } catch (err) {
    if (req.file) req.file.buffer = null;
    const status = err.statusCode || err.http_code || 500;
    if (status === 413) return sendError(res, 'Image too large to process', 413);
    if (status === 400 || status === 503) return sendError(res, err.message || 'Upload failed', status);
    return sendError(res, 'Request failed. Please try again.', 500);
  } finally {
    releaseSlot();
  }
};

const getSignature = async (req, res) => {
  try {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'general';
    const allowedKinds = new Set(['profile', 'complaint', 'lostfound', 'general', 'idcard', 'document']);
    const folder = allowedKinds.has(kind) ? `unifix/${kind}` : 'unifix/general';
    const sig = buildSignature({ folder });
    if (!sig) return sendError(res, 'Upload service not configured', 503);
    const { CLOUDINARY_CLOUD_NAME } = require('../config/cloudinary');
    sendSuccess(res, { cloudName: CLOUDINARY_CLOUD_NAME, ...sig });
  } catch (err) {
    return sendError(res, 'Request failed. Please try again.', 500);
  }
};

module.exports = { upload, uploadPhoto, getSignature };
