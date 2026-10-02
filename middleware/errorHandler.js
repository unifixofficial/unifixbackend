const logger = require('../services/logger');

const errorHandler = (err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) {
    logger.error('[ErrorHandler] Unhandled error', { message: err.message, stack: err.stack });
  } else {
    logger.warn('[ErrorHandler] Client error', { message: err.message, status });
  }
  const message = status < 500 ? (err.message || 'Request failed') : 'Internal server error';
  res.status(status).json({ error: message });
};

module.exports = errorHandler;