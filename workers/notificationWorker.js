const { Worker } = require('bullmq');
const redisModule = require('../config/redis');
const logger = require('../services/logger');

const workerConnection = typeof redisModule.createRedisConnection === 'function' ? redisModule.createRedisConnection() : redisModule;

const worker = new Worker(
  'notifications',
  async (job) => {
    if (job.name !== 'bulk-push') return;
    const { tokens, title, body, data } = job.data || {};
    if (!Array.isArray(tokens) || tokens.length === 0) return;
    if (tokens.length > 500) return;
    const { sendPushNotification } = require('../services/notificationService');
    await sendPushNotification(tokens, title, body, data || {});
  },
  { connection: workerConnection, concurrency: 3, lockDuration: 30000, stalledInterval: 30000 }
);

worker.on('completed', (job) => logger.info('[NotifyWorker] completed', { jobId: job.id }));
worker.on('error', (err) => logger.error('[NotifyWorker] Worker error', { error: err.message }));
worker.on('failed', (job, err) => {
  logger.error('[NotifyWorker] failed', { jobId: job?.id });
  try {
    const Sentry = require('@sentry/node');
    Sentry.captureException(err, { extra: { jobId: job?.id } });
  } catch {}
});

module.exports = worker;
