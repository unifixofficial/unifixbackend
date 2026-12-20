const argon2 = require('argon2');
const crypto = require('crypto');
const prisma = require('../config/prisma');
const { signAccessToken, signRefreshToken, getRefreshExpiry } = require('../utils/jwt');
const { sendRejectionEmail, sendIdCardRejectionEmail } = require('../services/emailService');
const { sendSuccess, sendError } = require('../utils/response');
const { createAuditLog } = require('../services/auditLogService');
const logger = require('../services/logger');
const cacheService = require('../services/cacheService');

const login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return sendError(res, 'Email and password required', 400);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.role !== 'admin') return sendError(res, 'Invalid admin credentials', 401);
    if (user.accountStatus !== 'active') return sendError(res, 'Account suspended', 403);
    if (!user.passwordHash) return sendError(res, 'Invalid admin credentials', 401);

    const valid = await argon2.verify(user.passwordHash, password);
    if (!valid) return sendError(res, 'Invalid admin credentials', 401);

    const tokenPayload = { uid: user.id, role: user.role, tokenVersion: user.tokenVersion };
    const token = signAccessToken(tokenPayload);
    const refreshToken = signRefreshToken({ uid: user.id });

    await prisma.$transaction([
      prisma.refreshToken.create({
        data: { userId: user.id, token: refreshToken, expiresAt: getRefreshExpiry() },
      }),
      prisma.user.update({ where: { id: user.id }, data: { lastLogin: new Date() } }),
    ]);

    sendSuccess(res, { token, refreshToken });
  } catch (error) {
    logger.error('[Admin] login failed', { error: error.message });
    sendError(res, 'Request failed. Please try again.');
  }
};

const staffSelect = {
  id: true, fullName: true, email: true, phone: true, role: true,
  gender: true, profileCompleted: true, verificationStatus: true,
  rejectionMessage: true, department: true, employeeId: true,
  designation: true, experience: true, avgRating: true, ratingCount: true,
  createdAt: true, updatedAt: true, lastLogin: true, accountStatus: true,
};

const getPendingStaff = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [staff, total] = await Promise.all([
      prisma.user.findMany({
        where: { role: 'staff', verificationStatus: 'pending' },
        select: staffSelect,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip,
      }),
      prisma.user.count({ where: { role: 'staff', verificationStatus: 'pending' } }),
    ]);
    sendSuccess(res, { staff, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getAllStaff = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [staff, total] = await Promise.all([
      prisma.user.findMany({
        where: { role: 'staff' },
        select: staffSelect,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip,
      }),
      prisma.user.count({ where: { role: 'staff' } }),
    ]);

    const hashInput = staff.map(s => `${s.id}:${s.verificationStatus}:${s.updatedAt?.getTime() ?? 0}`).join('|');
    const hash = crypto.createHash('md5').update(hashInput).digest('hex');

    const clientHash = req.headers['x-client-hash'];
    if (clientHash && clientHash === hash) {
      return res.status(200).json({ upToDate: true, hash });
    }

    sendSuccess(res, { staff, hash, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getStaffById = async (req, res) => {
  try {
    const { uid } = req.params;
    if (!uid || typeof uid !== 'string' || uid.length > 100) return sendError(res, 'Invalid staff id', 400);
    const staff = await prisma.user.findUnique({ where: { id: uid }, select: staffSelect });
    if (!staff) return sendError(res, 'Staff not found', 404);
    sendSuccess(res, { staff });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const approveStaff = async (req, res) => {
  try {
    const { uid } = req.body;
    if (!uid) return sendError(res, 'UID required', 400);
    const staff = await prisma.user.findUnique({ where: { id: uid } });
    if (!staff) return sendError(res, 'Staff not found', 404);

    await prisma.user.update({
      where: { id: uid },
      data: { verificationStatus: 'approved', rejectionMessage: null, approvedAt: new Date() },
    });
    cacheService.invalidateAuthUser(uid);
    invalidateStatsCache();

    await createAuditLog({ action: 'staff_approved', performedBy: req.admin?.uid, performedByRole: 'admin', targetId: uid, targetType: 'user' });
    logger.info('[Admin] Staff approved', { uid });
    sendSuccess(res, { message: 'Staff approved successfully' });
  } catch (error) {
    logger.error('[Admin] approveStaff failed', { error: error.message });
    sendError(res, 'Request failed. Please try again.');
  }
};

const rejectStaff = async (req, res) => {
  try {
    const { uid, rejectionMessage } = req.body;
    if (!uid || !rejectionMessage) return sendError(res, 'UID and rejection message required', 400);

    const staff = await prisma.user.findUnique({ where: { id: uid } });
    if (!staff) return sendError(res, 'Staff not found', 404);

    await prisma.user.update({
      where: { id: uid },
      data: { verificationStatus: 'rejected', rejectionMessage: rejectionMessage.trim(), profileCompleted: false, rejectedAt: new Date() },
    });
    cacheService.invalidateAuthUser(uid);
    invalidateStatsCache();

    try { await sendRejectionEmail(staff.email, staff.fullName, rejectionMessage.trim()); } catch {}

    await createAuditLog({ action: 'staff_rejected', performedBy: req.admin?.uid, performedByRole: 'admin', targetId: uid, targetType: 'user', metadata: { rejectionMessage: rejectionMessage.trim() } });
    logger.info('[Admin] Staff rejected', { uid });
    sendSuccess(res, { message: 'Staff rejected and notified' });
  } catch (error) {
    logger.error('[Admin] rejectStaff failed', { error: error.message });
    sendError(res, 'Request failed. Please try again.');
  }
};

let statsCache = { data: null, expiresAt: 0 };
const STATS_CACHE_TTL_MS = 30 * 1000;
const invalidateStatsCache = () => {
  statsCache.expiresAt = 0;
  statsCache.data = null;
  cacheService.invalidateStats();
};

const getStats = async (req, res) => {
  try {
    const payload = await cacheService.getOrSet('admin:stats', 30 * 1000, async () => {
      const [userGroups, complaints, idCards, deletions, security] = await Promise.all([
        prisma.user.groupBy({
          by: ['role', 'verificationStatus'],
          _count: { _all: true },
        }),
        prisma.complaint.groupBy({ by: ['status'], _count: { status: true } }),
        prisma.idCardRequest.count({ where: { status: 'pending' } }),
        prisma.deletionRequest.count({ where: { status: 'pending' } }),
        prisma.securityIssue.count({ where: { status: 'open' } }),
      ]);

      let pending = 0;
      let approved = 0;
      let rejected = 0;
      let students = 0;
      let teachers = 0;
      for (const g of userGroups) {
        if (g.role === 'staff') {
          if (g.verificationStatus === 'pending') pending += g._count._all;
          else if (g.verificationStatus === 'approved') approved += g._count._all;
          else if (g.verificationStatus === 'rejected') rejected += g._count._all;
        } else if (g.role === 'student') {
          students += g._count._all;
        } else if (g.role === 'teacher') {
          teachers += g._count._all;
        }
      }

      const complaintStats = { total: 0, pending: 0, assigned: 0, in_progress: 0, completed: 0, rejected: 0 };
      complaints.forEach(g => {
        complaintStats[g.status] = g._count.status;
        complaintStats.total += g._count.status;
      });

      return {
        stats: {
          pending, approved, rejected,
          total: pending + approved + rejected,
          students, teachers,
          complaints: complaintStats,
          pendingIdCardRequests: idCards,
          pendingDeletionRequests: deletions,
          openSecurityIssues: security,
        },
      };
    });
    sendSuccess(res, payload);
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getAllComplaints = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const since = req.query.since ? new Date(parseInt(req.query.since, 10)) : null;
    const validSince = since instanceof Date && !Number.isNaN(since.getTime()) ? since : null;
    const where = validSince ? { updatedAt: { gt: validSince } } : {};
    const [complaints, total] = await Promise.all([
      prisma.complaint.findMany({ where, orderBy: { updatedAt: 'desc' }, take: limit, skip }),
      prisma.complaint.count({ where }),
    ]);
    sendSuccess(res, { complaints, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getAllUsers = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        select: {
          id: true, fullName: true, email: true, phone: true, role: true,
          gender: true, profileCompleted: true, verificationStatus: true,
          rejectionMessage: true, year: true, branch: true, rollNumber: true,
          studentIdCardUrl: true, studentIdCardName: true, department: true,
          teacherIdCardUrl: true, teacherIdCardName: true, employeeId: true,
          designation: true, avgRating: true, ratingCount: true,
          createdAt: true, lastLogin: true, accountStatus: true,
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip,
      }),
      prisma.user.count(),
    ]);
    sendSuccess(res, { users, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getUserIdCard = async (req, res) => {
  try {
    const { uid } = req.params;
    const user = await prisma.user.findUnique({
      where: { id: uid },
      select: { role: true, fullName: true, studentIdCardUrl: true, studentIdCardName: true, teacherIdCardUrl: true, teacherIdCardName: true },
    });
    if (!user) return sendError(res, 'User not found', 404);
    sendSuccess(res, { idCard: user });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getIdCardRequests = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [requests, total] = await Promise.all([
      prisma.idCardRequest.findMany({ orderBy: { requestedAt: 'desc' }, take: limit, skip }),
      prisma.idCardRequest.count(),
    ]);
    sendSuccess(res, { requests, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const approveIdCard = async (req, res) => {
  try {
    const { requestId } = req.body;
    if (!requestId) return sendError(res, 'Request ID required', 400);

    const request = await prisma.idCardRequest.findUnique({ where: { id: requestId } });
    if (!request) return sendError(res, 'Request not found', 404);
    if (request.status !== 'pending') return sendError(res, 'Request already processed', 400);

    const updateField = request.role === 'student' ? 'studentIdCardUrl' : 'teacherIdCardUrl';
    const updateNameField = request.role === 'student' ? 'studentIdCardName' : 'teacherIdCardName';

    await prisma.$transaction([
      prisma.user.update({
        where: { id: request.userId },
        data: { [updateField]: request.newIdCardUrl, [updateNameField]: request.newIdCardName || null, idCardUpdatedAt: new Date() },
      }),
      prisma.idCardRequest.update({
        where: { id: requestId },
        data: { status: 'approved', processedAt: new Date() },
      }),
    ]);

    sendSuccess(res, { message: 'ID card approved and updated successfully' });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const rejectIdCard = async (req, res) => {
  try {
    const { requestId, reason } = req.body;
    if (!requestId) return sendError(res, 'Request ID required', 400);

    const request = await prisma.idCardRequest.findUnique({ where: { id: requestId } });
    if (!request) return sendError(res, 'Request not found', 404);
    if (request.status !== 'pending') return sendError(res, 'Request already processed', 400);

    await prisma.idCardRequest.update({
      where: { id: requestId },
      data: { status: 'rejected', rejectionReason: reason || 'Not specified', processedAt: new Date() },
    });

    try { await sendIdCardRejectionEmail(request.email, request.fullName, reason || 'Not specified'); } catch {}
    sendSuccess(res, { message: 'ID card request rejected' });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getDeletionRequests = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [staffRequests, userDeletions, total] = await Promise.all([
      prisma.deletionRequest.findMany({ orderBy: { requestedAt: 'desc' }, take: limit, skip }),
      prisma.deletionLog.findMany({ orderBy: { deletedAt: 'desc' }, take: 50 }),
      prisma.deletionRequest.count(),
    ]);
    sendSuccess(res, { staffRequests, userDeletions, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const approveDeletion = async (req, res) => {
  try {
    const { requestId } = req.body;
    if (!requestId) return sendError(res, 'Request ID required', 400);

    const request = await prisma.deletionRequest.findUnique({ where: { id: requestId } });
    if (!request) return sendError(res, 'Request not found', 404);
    if (request.status !== 'pending') return sendError(res, 'Request already processed', 400);

    await prisma.$transaction([
      prisma.deletionRequest.update({ where: { id: requestId }, data: { status: 'approved', processedAt: new Date() } }),
      prisma.deletionLog.create({
        data: { uid: request.userId, email: request.email, fullName: request.fullName, role: request.role, designation: request.designation || null, deletedBy: 'admin' },
      }),
      prisma.user.update({ where: { id: request.userId }, data: { accountStatus: 'deleted' } }),
    ]);
    cacheService.invalidateAuthUser(request.userId);
    invalidateStatsCache();

    sendSuccess(res, { message: 'Staff account deleted successfully' });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const rejectDeletion = async (req, res) => {
  try {
    const { requestId, reason } = req.body;
    if (!requestId) return sendError(res, 'Request ID required', 400);

    const request = await prisma.deletionRequest.findUnique({ where: { id: requestId } });
    if (!request) return sendError(res, 'Request not found', 404);
    if (request.status !== 'pending') return sendError(res, 'Request already processed', 400);

    await prisma.deletionRequest.update({
      where: { id: requestId },
      data: { status: 'rejected', rejectionReason: reason || 'Not specified', processedAt: new Date() },
    });

    sendSuccess(res, { message: 'Deletion request rejected' });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getSecurityIssues = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [issues, total] = await Promise.all([
      prisma.securityIssue.findMany({ orderBy: { reportedAt: 'desc' }, take: limit, skip }),
      prisma.securityIssue.count(),
    ]);
    sendSuccess(res, { issues, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const resolveSecurityIssue = async (req, res) => {
  try {
    const { issueId, resolution } = req.body;
    if (!issueId) return sendError(res, 'Issue ID required', 400);

    const issue = await prisma.securityIssue.findUnique({ where: { id: issueId } });
    if (!issue) return sendError(res, 'Issue not found', 404);

    await prisma.securityIssue.update({
      where: { id: issueId },
      data: { status: 'resolved', resolution: resolution || 'Resolved by admin', resolvedAt: new Date() },
    });

    sendSuccess(res, { message: 'Security issue resolved' });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const getAllLostFound = async (req, res) => {
  try {
    const { getPagination } = require('../utils/pagination');
    const { limit, page, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const [items, total] = await Promise.all([
      prisma.lostFound.findMany({ orderBy: { createdAt: 'desc' }, take: limit, skip }),
      prisma.lostFound.count(),
    ]);
    sendSuccess(res, { items, page, limit, total });
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

const iwillhandle = async (req, res) => {
  try {
    const { complaintId } = req.body;
    if (!complaintId) return sendError(res, 'Complaint ID required', 400);

    const complaint = await prisma.complaint.findUnique({ where: { id: complaintId } });
    if (!complaint) return sendError(res, 'Complaint not found', 404);

    const { cancelEscalation } = require('../services/schedulerService');
    await cancelEscalation(complaintId);

    await prisma.complaint.update({
      where: { id: complaintId },
      data: { adminHandling: true, adminHandledAt: new Date() },
    });

    if (complaint.submittedById) {
      const { sendPushNotification, getTokenForUid } = require('../services/notificationService');
      const tokens = await getTokenForUid(complaint.submittedById);
      if (tokens.length > 0) {
        await sendPushNotification(tokens, 'Admin is handling your complaint', 'The admin has taken ownership of your complaint.', {
          type: 'complaint_accepted',
          complaintId,
        });
      }
    }

    await createAuditLog({ action: 'admin_iwillhandle', performedBy: req.admin?.uid, performedByRole: 'admin', targetId: complaintId, targetType: 'complaint' });
    logger.info('[Admin] iwillhandle', { complaintId });
    sendSuccess(res, { message: 'Marked as admin handling' });
  } catch (error) {
    logger.error('[Admin] iwillhandle failed', { error: error.message });
    sendError(res, 'Request failed. Please try again.');
  }
};

const markFlagResolved = async (req, res) => {
  try {
    const { complaintId } = req.body;
    if (!complaintId) return sendError(res, 'Complaint ID required', 400);

    const complaint = await prisma.complaint.findUnique({ where: { id: complaintId } });
    if (!complaint) return sendError(res, 'Complaint not found', 404);

    const resolvedAt = new Date();
    await prisma.complaint.update({
      where: { id: complaintId },
      data: {
        status: 'completed',
        flagResolved: true,
        flagResolvedBy: 'admin',
        flagResolvedAt: resolvedAt,
        completedAt: resolvedAt,
        hodResolutionEmailSent: true,
        ratingDisabled: true,
      },
    });

    if (complaint.submittedById) {
      const { sendPushNotification, getTokenForUid } = require('../services/notificationService');
      const tokens = await getTokenForUid(complaint.submittedById);
      if (tokens.length > 0) {
        await sendPushNotification(tokens, 'Complaint Resolved', 'Your complaint has been resolved by the admin.', {
          type: 'complaint_completed',
          complaintId,
        });
      }
    }

    try {
      const { sendHODResolutionEmail } = require('./escalationController');
      await sendHODResolutionEmail({ ...complaint, id: complaintId, flagResolvedAt: resolvedAt, flagResolvedBy: 'admin' }, 'admin');
    } catch (emailErr) {
      logger.error('[Admin] HOD resolution email failed', { complaintId, error: emailErr.message });
    }

    await createAuditLog({ action: 'admin_resolved_complaint', performedBy: req.admin?.uid, performedByRole: 'admin', targetId: complaintId, targetType: 'complaint' });
    logger.info('[Admin] markFlagResolved', { complaintId });
    sendSuccess(res, { message: 'Complaint marked as resolved' });
  } catch (error) {
    logger.error('[Admin] markFlagResolved failed', { error: error.message });
    sendError(res, 'Request failed. Please try again.');
  }
};

module.exports = {
  login,
  getPendingStaff,
  getAllStaff,
  getStaffById,
  approveStaff,
  rejectStaff,
  getStats,
  getAllComplaints,
  getAllUsers,
  getUserIdCard,
  getIdCardRequests,
  approveIdCard,
  rejectIdCard,
  getDeletionRequests,
  approveDeletion,
  rejectDeletion,
  getSecurityIssues,
  resolveSecurityIssue,
  getAllLostFound,
  iwillhandle,
  markFlagResolved,
};