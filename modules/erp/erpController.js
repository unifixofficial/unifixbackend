const { ErpService } = require('./erpService');
const { sendSuccess } = require('../../utils/response');
const logger = require('../../services/logger');

const defaultService = new ErpService();

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractErpSessionId(req) {
  const raw = req.headers['x-erp-session'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

function isRefreshRequested(req) {
  return req.query?.refresh === 'true' || req.query?.refresh === '1';
}

function handleErpError(res, err) {
  const status = err?.status && Number.isInteger(err.status) ? err.status : 500;
  const code = err?.code || 'ERP_ERROR';

  res.setHeader('X-Auth-Scope', 'erp');

  if (status >= 500) {
    logger.error('[ERP] Request failed', { code, status, message: err?.message });
  } else {
    logger.warn('[ERP] Client/session error', { code, status });
  }

  return res.status(status).json({
    error: status === 500 ? 'Unable to reach VCET ERP right now. Please try again.' : err.message,
    code,
    authScope: 'erp',
  });
}

function createErpController(service = defaultService) {
  return {
    getStatus: async (req, res) => {
      try {
        const verifyUpstream = req.query?.verify === 'true' || req.query?.verify === '1';
        const result = await service.getStatus({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          verifyUpstream,
        });
        return sendSuccess(res, result);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    login: async (req, res) => {
      try {
        const { loginId, password } = req.body;
        const result = await service.login({
          uid: req.user.uid,
          loginId: String(loginId).trim(),
          password: String(password),
        });
        return sendSuccess(res, result);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getAttendance: async (req, res) => {
      try {
        const data = await service.getAttendance({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { attendance: data });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getSubjectAttendanceLogs: async (req, res) => {
      try {
        const logs = await service.getSubjectAttendanceLogs({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          subjectCode: req.params.subjectCode,
          termId: req.query?.termId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { logs });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getOverview: async (req, res) => {
      try {
        const overview = await service.getOverview({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { overview });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getTerms: async (req, res) => {
      try {
        const data = await service.getTerms({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, data);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getSubjects: async (req, res) => {
      try {
        const data = await service.getSubjects({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          termId: req.query?.termId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, data);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getSyllabus: async (req, res) => {
      try {
        const syllabus = await service.getSyllabus({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          subjectId: req.params.subjectId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { syllabus });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getResults: async (req, res) => {
      try {
        const results = await service.getResults({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          examScheduleId: req.query?.examScheduleId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { results });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getAssignments: async (req, res) => {
      try {
        const data = await service.getAssignments({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          termId: req.query?.termId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, data);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getFees: async (req, res) => {
      try {
        const fees = await service.getFees({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { fees });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getTransactions: async (req, res) => {
      try {
        const data = await service.getTransactions({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          fromDate: req.query?.fromDate,
          toDate: req.query?.toDate,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, data);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getFeeReceiptPdf: async (req, res) => {
      try {
        const { buffer, filename } = await service.getFeeReceiptPdf({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          studentBillId: req.params.studentBillId,
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.setHeader('Content-Length', String(buffer.length));
        return res.status(200).send(buffer);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getUpdates: async (req, res) => {
      try {
        const updates = await service.getUpdates({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          month: req.query?.month,
          year: req.query?.year,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { updates });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getProfile: async (req, res) => {
      try {
        const profile = await service.getProfile({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { profile });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getProfilePhoto: async (req, res) => {
      try {
        const photo = await service.getProfilePhoto({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { photo });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getDocuments: async (req, res) => {
      try {
        const documents = await service.getDocuments({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          categoryId: req.query?.categoryId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { documents });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    downloadDocumentFile: async (req, res) => {
      try {
        const { buffer, contentType, filename } = await service.getDocumentFile({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          source: req.query.source,
          id: req.query.id,
          type: req.query.type,
          name: req.query.name,
        });
        res.setHeader('Content-Type', contentType || 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.setHeader('Content-Length', String(buffer.length));
        return res.status(200).send(buffer);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getHallTickets: async (req, res) => {
      try {
        const hallTickets = await service.getHallTickets({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          examScheduleId: req.query?.examScheduleId,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { hallTickets });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getHallTicketPdf: async (req, res) => {
      try {
        const { buffer, filename } = await service.getHallTicketPdf({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          examScheduleId: req.query.examScheduleId,
          examScheduleSyllabusId: req.query.examScheduleSyllabusId,
          semesterId: req.query.semesterId,
          isHandicapExam: req.query.isHandicapExam === 'true' || req.query.isHandicapExam === '1',
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.setHeader('Content-Length', String(buffer.length));
        return res.status(200).send(buffer);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getTimetable: async (req, res) => {
      try {
        const timetable = await service.getTimetable({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          termId: req.query?.termId,
          startDate: req.query?.startDate,
          endDate: req.query?.endDate,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { timetable });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    getBulletinBoard: async (req, res) => {
      try {
        const bulletin = await service.getBulletinBoard({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          limit: req.query?.limit,
          offset: req.query?.offset,
          refresh: isRefreshRequested(req),
        });
        return sendSuccess(res, { bulletin });
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    downloadBulletinAttachment: async (req, res) => {
      try {
        const { buffer, contentType, filename } = await service.getBulletinAttachment({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
          id: req.query.id,
          name: req.query.name,
        });
        res.setHeader('Content-Type', contentType || 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.setHeader('Content-Length', String(buffer.length));
        return res.status(200).send(buffer);
      } catch (err) {
        return handleErpError(res, err);
      }
    },

    logout: async (req, res) => {
      try {
        const result = await service.logout({
          uid: req.user.uid,
          sessionId: extractErpSessionId(req),
        });
        return sendSuccess(res, result);
      } catch (err) {
        return handleErpError(res, err);
      }
    },
  };
}

module.exports = {
  ...createErpController(),
  createErpController,
};
