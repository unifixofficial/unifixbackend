const express = require('express');
const router = express.Router();
const verifyToken = require('../../middleware/verifyToken');
const { allowRoles } = require('../../middleware/roleMiddleware');
const validate = require('../../middleware/validate');
const { sendError } = require('../../utils/response');
const { erpAuthLimiter, erpLimiter } = require('../../middleware/rateLimiter');
const {
  erpLoginSchema,
  termQuerySchema,
  resultsQuerySchema,
  transactionsQuerySchema,
  updatesQuerySchema,
  subjectParamsSchema,
  attendanceLogsParamsSchema,
  billParamsSchema,
  billQuerySchema,
  timetableQuerySchema,
  bulletinQuerySchema,
  bulletinAttachmentQuerySchema,
} = require('./erpSchema');
const erpController = require('./erpController');

const validateQuery = (schema) => (req, res, next) => {
  const { error } = schema.validate(req.query, { abortEarly: false, stripUnknown: true });
  if (error) {
    return sendError(res, error.details.map((d) => d.message).join(', '), 400);
  }
  next();
};

const validateParams = (schema) => (req, res, next) => {
  const { error } = schema.validate(req.params, { abortEarly: false, stripUnknown: true });
  if (error) {
    return sendError(res, error.details.map((d) => d.message).join(', '), 400);
  }
  next();
};

// All ERP endpoints require an authenticated UniFiX student session.
router.use(verifyToken, allowRoles('student'));

router.get('/auth/status', erpLimiter, erpController.getStatus);
router.post('/auth/login', erpAuthLimiter, validate(erpLoginSchema), erpController.login);
router.post('/auth/restore', erpAuthLimiter, erpController.restore);
router.post('/auth/logout', erpLimiter, erpController.logout);

router.get('/overview', erpLimiter, erpController.getOverview);
router.get('/terms', erpLimiter, erpController.getTerms);
router.get('/attendance', erpLimiter, erpController.getAttendance);
router.get(
  '/attendance/logs/:subjectCode',
  erpLimiter,
  validateParams(attendanceLogsParamsSchema),
  validateQuery(termQuerySchema),
  erpController.getSubjectAttendanceLogs
);
router.get('/subjects', erpLimiter, validateQuery(termQuerySchema), erpController.getSubjects);
router.get('/syllabus/:subjectId', erpLimiter, validateParams(subjectParamsSchema), erpController.getSyllabus);
router.get('/results', erpLimiter, validateQuery(resultsQuerySchema), erpController.getResults);
router.get('/results/pdf', erpLimiter, validateQuery(resultsQuerySchema), erpController.getResultPdf);
router.get('/assignments', erpLimiter, validateQuery(termQuerySchema), erpController.getAssignments);
router.get('/quizzes', erpLimiter, validateQuery(termQuerySchema), erpController.getQuizzes);
router.get('/fees', erpLimiter, erpController.getFees);
router.get(
  '/fees/receipt/:studentBillId',
  erpLimiter,
  validateParams(billParamsSchema),
  validateQuery(billQuerySchema),
  erpController.getFeeReceiptPdf
);
router.get('/transactions', erpLimiter, validateQuery(transactionsQuerySchema), erpController.getTransactions);
router.get('/updates', erpLimiter, validateQuery(updatesQuerySchema), erpController.getUpdates);
router.get('/profile', erpLimiter, erpController.getProfile);
router.get('/profile/photo', erpLimiter, erpController.getProfilePhoto);
router.get('/timetable', erpLimiter, validateQuery(timetableQuerySchema), erpController.getTimetable);
router.get('/bulletin', erpLimiter, validateQuery(bulletinQuerySchema), erpController.getBulletinBoard);
router.get(
  '/bulletin/attachment',
  erpLimiter,
  validateQuery(bulletinAttachmentQuerySchema),
  erpController.downloadBulletinAttachment
);

module.exports = router;
