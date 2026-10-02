const express = require('express');
const router = express.Router();
const Joi = require('joi');
const validate = require('../middleware/validate');
const { contactLimiter } = require('../middleware/rateLimiter');
const { sendDeletionRequest } = require('../controllers/deleteAccountController');

const deletionSchema = Joi.object({
  name: Joi.string().min(2).max(100).required(),
  email: Joi.string().email().required(),
  role: Joi.string().valid('student', 'teacher', 'staff', 'other').required(),
  reason: Joi.string().min(5).max(1000).required(),
  feedback: Joi.string().max(1000).allow('', null).optional(),
});

router.post('/request', contactLimiter, validate(deletionSchema), sendDeletionRequest);

module.exports = router;
