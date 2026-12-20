const { Worker } = require('bullmq');
const redisModule = require('../config/redis');
const prisma = require('../config/prisma');
const logger = require('../services/logger');

const THREE_MONTHS_MS = 3 * 30 * 24 * 60 * 60 * 1000;

const workerConnection = typeof redisModule.createRedisConnection === 'function' ? redisModule.createRedisConnection() : redisModule;

async function runDailyCleanup(prismaClient = prisma, nowMs = Date.now()) {
  const threeMonthsAgo = new Date(nowMs - THREE_MONTHS_MS);
  const BATCH = 500;
  let totalReports = 0;
  let totalItems = 0;

  for (let i = 0; i < 20; i++) {
    const batchReports = await prismaClient.lostReport.findMany({
      where: { postedAt: { lt: threeMonthsAgo } },
      select: { id: true },
      take: BATCH,
    });
    if (batchReports.length === 0) break;
    const deleted = await prismaClient.lostReport.deleteMany({
      where: { id: { in: batchReports.map((r) => r.id) } },
    });
    totalReports += deleted.count;
    if (batchReports.length < BATCH) break;
  }

  // Only delete expired handed_over items that have no Claim records so active
  // claims and handover history are preserved without violating Claim_itemId_fkey.
  for (let i = 0; i < 20; i++) {
    const deletedCount = await prismaClient.$transaction(async (tx) => {
      const batchItems = await tx.lostFound.findMany({
        where: {
          createdAt: { lt: threeMonthsAgo },
          status: 'handed_over',
          claims: { none: {} },
        },
        select: { id: true },
        take: BATCH,
      });
      if (batchItems.length === 0) return 0;
      const deleted = await tx.lostFound.deleteMany({
        where: {
          id: { in: batchItems.map((r) => r.id) },
          status: 'handed_over',
          claims: { none: {} },
        },
      });
      return deleted.count;
    });
    totalItems += deletedCount;
    if (deletedCount < BATCH) break;
  }

  logger.info('[Cleanup] Daily cleanup complete', {
    deletedLostReports: totalReports,
    deletedFoundItems: totalItems,
  });

  return { deletedLostReports: totalReports, deletedFoundItems: totalItems };
}

const worker = new Worker(
  'cleanup',
  async (job) => {
    if (job.name !== 'daily-cleanup') return;
    await runDailyCleanup();
  },
  { connection: workerConnection, concurrency: 1, lockDuration: 60000 }
);

worker.runDailyCleanup = runDailyCleanup;

worker.on('completed', (job) => logger.info('[Cleanup] Job completed', { jobId: job.id }));
worker.on('error', (err) => logger.error('[Cleanup] Worker error', { error: err.message }));
worker.on('failed', (job, err) => {
  logger.error('[Cleanup] Job failed', { jobId: job?.id });
  const Sentry = require('@sentry/node');
  Sentry.captureException(err, { extra: { jobId: job?.id, jobName: job?.name } });
});

module.exports = worker;
