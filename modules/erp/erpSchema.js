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

module.exports = {
  erpLoginSchema,
};
