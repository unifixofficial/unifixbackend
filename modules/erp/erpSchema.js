const Joi = require('joi');

const erpLoginSchema = Joi.object({
  loginId: Joi.string().trim().min(2).max(120).required().messages({
    'string.empty': 'Please enter your VCET ERP Login ID.',
    'any.required': 'Please enter your VCET ERP Login ID.',
  }),
  password: Joi.string().min(1).max(200).required().messages({
    'string.empty': 'Please enter your VCET ERP Password.',
    'any.required': 'Please enter your VCET ERP Password.',
  }),
});

const refreshFlag = Joi.string().valid('true', 'false', '1', '0').optional();

const termQuerySchema = Joi.object({
  termId: Joi.string().trim().pattern(/^[0-9a-zA-Z_-]{1,32}$/).optional(),
  refresh: refreshFlag,
});

const resultsQuerySchema = Joi.object({
  examScheduleId: Joi.string().trim().pattern(/^[0-9a-zA-Z_=-]{1,128}$/).optional(),
  refresh: refreshFlag,
});

const transactionsQuerySchema = Joi.object({
  fromDate: Joi.string().isoDate().optional(),
  toDate: Joi.string().isoDate().optional(),
  refresh: refreshFlag,
});

const updatesQuerySchema = Joi.object({
  month: Joi.number().integer().min(1).max(12).optional(),
  year: Joi.number().integer().min(2020).max(2035).optional(),
  refresh: refreshFlag,
});

const subjectParamsSchema = Joi.object({
  subjectId: Joi.string().trim().pattern(/^[0-9a-zA-Z_-]{1,32}$/).required(),
});

const attendanceLogsParamsSchema = Joi.object({
  subjectCode: Joi.string().trim().pattern(/^[0-9a-zA-Z_-]{1,32}$/).required(),
});

const billParamsSchema = Joi.object({
  studentBillId: Joi.string().trim().pattern(/^[0-9a-fA-F_-]{8,64}$/).required(),
});

const documentsQuerySchema = Joi.object({
  categoryId: Joi.string().trim().pattern(/^[0-9a-zA-Z_-]{1,32}$/).optional(),
  refresh: refreshFlag,
});

const documentDownloadQuerySchema = Joi.object({
  source: Joi.string().valid('dms', 'office').required(),
  id: Joi.string().trim().pattern(/^[0-9a-zA-Z_=.-]{1,128}$/).required(),
  type: Joi.string().trim().pattern(/^[0-9a-zA-Z_-]{1,32}$/).optional(),
  name: Joi.string().trim().max(180).optional(),
});

const hallTicketsQuerySchema = Joi.object({
  examScheduleId: Joi.string().trim().pattern(/^[0-9a-zA-Z_=-]{1,128}$/).optional(),
  refresh: refreshFlag,
});

const hallTicketPdfQuerySchema = Joi.object({
  examScheduleId: Joi.string().trim().pattern(/^[0-9a-zA-Z_=-]{1,128}$/).required(),
  examScheduleSyllabusId: Joi.string().trim().pattern(/^[0-9a-zA-Z_=-]{1,128}$/).required(),
  semesterId: Joi.string().trim().pattern(/^[0-9a-zA-Z_=-]{1,128}$/).required(),
  isHandicapExam: Joi.string().valid('true', 'false', '1', '0').optional(),
});

const timetableQuerySchema = Joi.object({
  termId: Joi.string().trim().pattern(/^[0-9a-zA-Z_-]{1,32}$/).optional(),
  startDate: Joi.string().isoDate().optional(),
  endDate: Joi.string().isoDate().optional(),
  refresh: refreshFlag,
});

const bulletinQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).optional(),
  offset: Joi.number().integer().min(0).max(500).optional(),
  refresh: refreshFlag,
});

const bulletinAttachmentQuerySchema = Joi.object({
  id: Joi.string().trim().pattern(/^[0-9a-zA-Z_=.-]{1,128}$/).required(),
  name: Joi.string().trim().max(180).optional(),
});

module.exports = {
  erpLoginSchema,
  termQuerySchema,
  resultsQuerySchema,
  transactionsQuerySchema,
  updatesQuerySchema,
  subjectParamsSchema,
  attendanceLogsParamsSchema,
  billParamsSchema,
  documentsQuerySchema,
  documentDownloadQuerySchema,
  hallTicketsQuerySchema,
  hallTicketPdfQuerySchema,
  timetableQuerySchema,
  bulletinQuerySchema,
  bulletinAttachmentQuerySchema,
};
