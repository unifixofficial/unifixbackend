const { Queue } = require('bullmq');
const redisModule = require('../config/redis');

const queueConnection = () => {
  if (typeof redisModule.createRedisConnection === 'function') {
    return redisModule.createRedisConnection();
  }
  return redisModule;
};

const notificationQueue = new Queue('notifications', {
  connection: queueConnection(),
  defaultJobOptions: {
    removeOnComplete: 100,
    removeOnFail: 100,
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
  },
});

const enqueueBulkPush = async (tokens, title, body, data = {}) => {
  if (!Array.isArray(tokens) || tokens.length === 0) return null;
  const unique = [...new Set(tokens.filter((t) => typeof t === 'string' && t.length > 0))];
  if (unique.length === 0) return null;
  const batchSize = 500;
  const jobs = [];
  for (let i = 0; i < unique.length; i += batchSize) {
    const batch = unique.slice(i, i + batchSize);
    const jobId = `bulk-${Date.now()}-${i}`;
    jobs.push(await notificationQueue.add('bulk-push', { tokens: batch, title, body, data }, { jobId, removeOnComplete: true }));
  }
  return jobs;
};

module.exports = { notificationQueue, enqueueBulkPush };
