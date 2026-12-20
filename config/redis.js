const Redis = require('ioredis');

const redisOptions = {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  connectTimeout: 5000,
  retryStrategy: (times) => Math.min(times * 500, 5000),
};

const createRedisConnection = () => {
  const instance = new Redis(process.env.REDIS_URL, redisOptions);
  instance.on('error', (err) => {
    const logger = require('../services/logger');
    logger.error('[Redis] Connection error', { message: err.message, code: err.code });
  });
  return instance;
};

// Shared non-blocking client (rate limiter, ERP cache/session, BullMQ Queue producers).
// Bounded commandTimeout prevents HTTP requests from hanging indefinitely on Redis stalls;
// BullMQ Workers must use createRedisConnection() because they issue blocking commands.
const redis = new Redis(process.env.REDIS_URL, {
  ...redisOptions,
  commandTimeout: 5000,
});

redis.on('connect', () => {
  const logger = require('../services/logger');
  logger.info('[Redis] Connected');
});
redis.on('ready', () => {
  const logger = require('../services/logger');
  logger.info('[Redis] Ready');
});
redis.on('error', (err) => {
  const logger = require('../services/logger');
  logger.error('[Redis] Error', { message: err.message, code: err.code });
});
redis.on('close', () => {
  const logger = require('../services/logger');
  logger.warn('[Redis] Connection closed');
});
redis.on('reconnecting', () => {
  const logger = require('../services/logger');
  logger.info('[Redis] Reconnecting');
});

module.exports = redis;
module.exports.createRedisConnection = createRedisConnection;
module.exports.redisOptions = redisOptions;
