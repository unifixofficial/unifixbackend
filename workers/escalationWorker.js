const { Worker } = require('bullmq');
const redisModule = require('../config/redis');
const prisma = require('../config/prisma');
const logger = require('../services/logger');
const { sendPushNotification, getTokensByRole } = require('../services/notificationService');

const workerConnection = typeof redisModule.createRedisConnection === 'function' ? redisModule.createRedisConnection() : redisModule;

const worker = new Worker(
  'escalation',
  async (job) => {
    const { complaintId } = job.data;
    if (!complaintId || typeof complaintId !== 'string') {
      return;
    }
    const complaint = await prisma.complaint.findUnique({ where: { id: complaintId } });
    if (!complaint) {
      return;
    }
    if (complaint.status === 'completed' || complaint.status === 'rejected' || complaint.flagResolved) {
      return;
    }
    if (job.name === 'flag-complaint' && !complaint.flagged) {
      const adminTokens = await getTokensByRole(['admin']);
      const updated = await prisma.complaint.updateMany({
        where: { id: complaintId, flagged: false },
        data: {
          flagged: true,
          flaggedAt: new Date(),
          flagReason: complaint.acceptedAt ? 'unresolved' : 'no_acceptance',
          flagResolved: false,
          adminHandling: false,
          hodEmailSent: false,
          hodResolutionEmailSent: false,
        },
      });
      if (updated.count === 0) {
        return;
      }
      if (adminTokens.length > 0) {
        await sendPushNotification(adminTokens, 'Complaint Flagged', `${complaint.category} complaint exceeded time limit.`, { type: 'escalation', complaintId });
      }
      const { scheduleHodEmail } = require('../services/schedulerService');
      await scheduleHodEmail(complaintId);
    }
    if (job.name === 'hod-email') {
      const refetched = await prisma.complaint.findUnique({ where: { id: complaintId } });
      if (refetched && refetched.flagged && !refetched.hodEmailSent && !refetched.flagResolved && refetched.status !== 'completed' && refetched.status !== 'rejected') {
        const { sendEscalationHODEmail } = require('../controllers/escalationController');
        await sendEscalationHODEmail(refetched);
        await prisma.complaint.updateMany({
          where: { id: complaintId, hodEmailSent: false },
          data: { hodEmailSent: true, hodEmailSentAt: new Date() },
        });
      }
    }
  },
  { connection: workerConnection, concurrency: 5, lockDuration: 30000, stalledInterval: 30000 }
);

worker.on('completed', (job) => logger.info(`[Worker] Job ${job.id} completed`));
worker.on('failed', (job, err) => {
  logger.error(`[Worker] Job failed`, { jobId: job?.id, jobName: job?.name });
  const Sentry = require('@sentry/node');
  Sentry.captureException(err, { extra: { jobId: job?.id, jobName: job?.name } });
});
worker.on('error', (err) => logger.error('[Worker] Worker error', { error: err.message }));
worker.on('active', (job) => logger.info(`[Worker] Job active`, { jobId: job.id }));

module.exports = worker;
