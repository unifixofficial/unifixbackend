const Redis = require('ioredis');

const redisOptions = {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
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

const redis = new Redis(process.env.REDIS_URL, redisOptions);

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
