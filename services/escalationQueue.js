const { Queue } = require('bullmq');
const redis = require('../config/redis');
const logger = require('./logger');
const { ESCALATION_LIMITS, HOD_EMAIL_DELAY } = require('../config/escalationLimits');

// BullMQ Queue producers only issue non-blocking commands, so they can safely
// share the primary non-blocking Redis connection instead of opening 2 extra sockets.
const escalationQueue = new Queue('escalation', {
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: 50,
    removeOnFail: 100,
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
  },
});

escalationQueue.on('error', (err) => {
  logger.error('[Queue] Escalation queue error', { error: err.message });
});

async function scheduleEscalation(complaintId, category, startTime) {
  const normalizedCategory = category?.toLowerCase().trim();
  const limit = ESCALATION_LIMITS[normalizedCategory];
  if (!limit) {
    return;
  }
  const elapsed = Date.now() - startTime;
  const remaining = Math.max(limit - elapsed, 0);
  const jobId = `escalate-${complaintId}`;
  try {
    await escalationQueue.add(
      'flag-complaint',
      { complaintId, category },
      { delay: remaining, jobId, removeOnComplete: true }
    );
  } catch (err) {
    if (err && err.message && err.message.includes('JobId')) {
      return;
    }
    throw err;
  }
}

async function scheduleHodEmail(complaintId) {
  const jobId = `hod-${complaintId}`;
  try {
    await escalationQueue.add(
      'hod-email',
      { complaintId },
      { delay: HOD_EMAIL_DELAY, jobId, removeOnComplete: true }
    );
  } catch (err) {
    if (err && err.message && err.message.includes('JobId')) {
      return;
    }
    throw err;
  }
}

async function cancelEscalation(complaintId) {
  try {
    const flagJobId = `escalate-${complaintId}`;
    const hodJobId = `hod-${complaintId}`;
    const flagJob = await escalationQueue.getJob(flagJobId);
    if (flagJob) {
      const state = await flagJob.getState();
      if (state === 'delayed' || state === 'waiting' || state === 'prioritized') {
        await flagJob.remove();
      }
    }
    const hodJob = await escalationQueue.getJob(hodJobId);
    if (hodJob) {
      const hodState = await hodJob.getState();
      if (hodState === 'delayed' || hodState === 'waiting' || hodState === 'prioritized') {
        await hodJob.remove();
      }
    }
  } catch (err) {
    const logger = require('./logger');
    logger.error('[Queue] Cancel failed', { complaintId });
  }
}

const cleanupQueue = new Queue('cleanup', {
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: 10,
    removeOnFail: 20,
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
  },
});

cleanupQueue.on('error', (err) => {
  logger.error('[Queue] Cleanup queue error', { error: err.message });
});

async function scheduleCleanup() {
  await cleanupQueue.add(
    'daily-cleanup',
    {},
    {
      repeat: { cron: '30 18 * * *' },
      jobId: 'daily-cleanup',
    }
  );
}

module.exports = { escalationQueue, cleanupQueue, scheduleEscalation, scheduleHodEmail, cancelEscalation, scheduleCleanup };
