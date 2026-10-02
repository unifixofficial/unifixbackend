const cloudinary = require('cloudinary').v2;

let configured = false;

const getConfig = () => {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = require('../config/cloudinary');
  return { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET };
};

const ensureConfigured = () => {
  if (configured) return true;
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = getConfig();
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) return false;
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
    secure: true,
  });
  configured = true;
  return true;
};

const uploadBuffer = (buffer, options = {}) => {
  return new Promise((resolve, reject) => {
    if (!ensureConfigured()) return reject(Object.assign(new Error('Upload service not configured'), { statusCode: 503 }));
    const uploadOptions = {
      folder: options.folder || 'unifix',
      resource_type: options.resourceType || 'image',
      type: 'upload',
      ...options.overrides,
    };
    const stream = cloudinary.uploader.upload_stream(uploadOptions, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
    stream.end(buffer);
  });
};

const buildSignature = (params) => {
  const { CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = getConfig();
  if (!CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) return null;
  const timestamp = Math.round(Date.now() / 1000);
  const folder = params.folder || 'unifix';
  const signature = cloudinary.utils.api_sign_request({ timestamp, folder }, CLOUDINARY_API_SECRET);
  return { timestamp, folder, signature, apiKey: CLOUDINARY_API_KEY };
};

module.exports = { uploadBuffer, buildSignature, ensureConfigured };
