const { Worker } = require('bullmq');
const redisModule = require('../config/redis');
const prisma = require('../config/prisma');
const logger = require('../services/logger');

const THREE_MONTHS_MS = 3 * 30 * 24 * 60 * 60 * 1000;

const workerConnection = typeof redisModule.createRedisConnection === 'function' ? redisModule.createRedisConnection() : redisModule;

const worker = new Worker(
  'cleanup',
  async (job) => {
    if (job.name !== 'daily-cleanup') return;
    const threeMonthsAgo = new Date(Date.now() - THREE_MONTHS_MS);
    const BATCH = 500;
    let totalReports = 0;
    let totalItems = 0;
    for (let i = 0; i < 20; i++) {
      const batchReports = await prisma.lostReport.findMany({
        where: { postedAt: { lt: threeMonthsAgo } },
        select: { id: true },
        take: BATCH,
      });
      if (batchReports.length === 0) break;
      const deleted = await prisma.lostReport.deleteMany({
        where: { id: { in: batchReports.map((r) => r.id) } },
      });
      totalReports += deleted.count;
      if (batchReports.length < BATCH) break;
    }
    for (let i = 0; i < 20; i++) {
      const batchItems = await prisma.lostFound.findMany({
        where: { createdAt: { lt: threeMonthsAgo }, status: 'handed_over' },
        select: { id: true },
        take: BATCH,
      });
      if (batchItems.length === 0) break;
      const deleted = await prisma.lostFound.deleteMany({
        where: { id: { in: batchItems.map((r) => r.id) } },
      });
      totalItems += deleted.count;
      if (batchItems.length < BATCH) break;
    }
    logger.info('[Cleanup] Daily cleanup complete', {
      deletedLostReports: totalReports,
      deletedFoundItems: totalItems,
    });
  },
  { connection: workerConnection, concurrency: 1, lockDuration: 60000 }
);

worker.on('completed', (job) => logger.info('[Cleanup] Job completed', { jobId: job.id }));
worker.on('failed', (job, err) => {
  logger.error('[Cleanup] Job failed', { jobId: job?.id });
  const Sentry = require('@sentry/node');
  Sentry.captureException(err, { extra: { jobId: job?.id, jobName: job?.name } });
});

module.exports = worker;
