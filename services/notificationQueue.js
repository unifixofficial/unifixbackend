const { Queue } = require('bullmq');
const redis = require('../config/redis');
const logger = require('./logger');

let bulkSeq = 0;

// BullMQ Queue producers only issue non-blocking commands, so they can safely
// share the primary non-blocking Redis connection.
const notificationQueue = new Queue('notifications', {
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: 100,
    removeOnFail: 100,
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
  },
});

notificationQueue.on('error', (err) => {
  logger.error('[Queue] Notification queue error', { error: err.message });
});

const enqueueBulkPush = async (tokens, title, body, data = {}) => {
  if (!Array.isArray(tokens) || tokens.length === 0) return null;
  const unique = [...new Set(tokens.filter((t) => typeof t === 'string' && t.length > 0))];
  if (unique.length === 0) return null;
  const batchSize = 500;
  const ts = Date.now();
  const seq = ++bulkSeq;
  const bulkJobs = [];
  for (let i = 0; i < unique.length; i += batchSize) {
    const batch = unique.slice(i, i + batchSize);
    const jobId = `bulk-${ts}-${seq}-${i}`;
    bulkJobs.push({
      name: 'bulk-push',
      data: { tokens: batch, title, body, data },
      opts: { jobId, removeOnComplete: true },
    });
  }
  return notificationQueue.addBulk(bulkJobs);
};

module.exports = { notificationQueue, enqueueBulkPush };
