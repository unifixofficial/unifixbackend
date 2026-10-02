const express = require('express');
const router = express.Router();
const Joi = require('joi');
const validate = require('../middleware/validate');
const { contactLimiter } = require('../middleware/rateLimiter');
const { sendContactEmail } = require('../controllers/contactController');

const contactSchema = Joi.object({
  name: Joi.string().min(2).max(100).required(),
  email: Joi.string().email().required(),
  phone: Joi.string().max(20).allow('', null).optional(),
  userType: Joi.string().max(50).allow('', null).optional(),
  message: Joi.string().min(10).max(2000).required(),
});

router.post('/send', contactLimiter, validate(contactSchema), sendContactEmail);

module.exports = router;
