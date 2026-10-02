const express = require('express');
const router = express.Router();
const Joi = require('joi');
const verifyToken = require('../middleware/verifyToken');
const validate = require('../middleware/validate');
const { authLimiter, otpLimiter, refreshLimiter, strictLimiter } = require('../middleware/rateLimiter');
const {
  signupSchema, loginSchema, verifyOtpSchema,
  forgotPasswordSchema, verifyResetOtpSchema,
  changePasswordSchema, savePushTokenSchema,
} = require('../schemas/authSchema');
const { raggingSchema } = require('../schemas/raggingSchema');
const {
  signup, verifyOtp, resendOtp, forgotPassword, verifyResetOtp,
  validateResetOtp, login, refreshToken, changePassword, updateProfile, completeProfile,
  logoutAllDevices, deleteAccount, reportSecurityIssue,
  requestIdCardUpdate, myProfile, savePushToken, removePushToken, reportRagging,
  notifyStaffSignup, firebaseAuth, selectRole,
} = require('../controllers/authController');
const { firebaseAuthSchema, selectRoleSchema } = require('../schemas/authSchema');

const resendOtpSchema = Joi.object({
  email: Joi.string().email().required(),
  fullName: Joi.string().min(2).max(100).required(),
  type: Joi.string().valid('email-verification', 'password-reset').optional(),
});

const validateResetOtpSchema = Joi.object({
  email: Joi.string().email().required(),
  otp: Joi.string().length(6).required(),
});

const updateProfileSchema = Joi.object({
  fullName: Joi.string().min(2).max(100).required(),
  phone: Joi.string().max(20).allow('', null).optional(),
});

const completeProfileSchema = Joi.object({
  phone: Joi.string().max(20).allow('', null).optional(),
  gender: Joi.string().max(20).allow('', null).optional(),
  year: Joi.string().max(20).allow('', null).optional(),
  branch: Joi.string().max(100).allow('', null).optional(),
  rollNumber: Joi.string().max(50).allow('', null).optional(),
  studentIdCardUrl: Joi.string().uri().max(2048).allow(null, '').optional(),
  studentIdCardName: Joi.string().max(200).allow('', null).optional(),
  department: Joi.string().max(100).allow('', null).optional(),
  teacherId: Joi.string().max(50).allow('', null).optional(),
  teacherIdCardUrl: Joi.string().uri().max(2048).allow(null, '').optional(),
  teacherIdCardName: Joi.string().max(200).allow('', null).optional(),
  employeeId: Joi.string().max(50).allow('', null).optional(),
  designation: Joi.string().max(100).allow('', null).optional(),
  experience: Joi.string().max(100).allow('', null).optional(),
  idCardUrl: Joi.string().uri().max(2048).allow(null, '').optional(),
  idCardName: Joi.string().max(200).allow('', null).optional(),
  certificateUrl: Joi.string().uri().max(2048).allow(null, '').optional(),
  certificateName: Joi.string().max(200).allow('', null).optional(),
  profilePhoto: Joi.string().uri().max(2048).allow(null, '').optional(),
  photoUrl: Joi.string().uri().max(2048).allow(null, '').optional(),
});

const fcmTokenSchema = Joi.object({
  fcmToken: Joi.string().min(10).max(500).optional(),
});

const securityIssueSchema = Joi.object({
  issueType: Joi.string().min(3).max(100).required(),
  description: Joi.string().min(10).max(2000).required(),
});

const idCardUpdateSchema = Joi.object({
  newIdCardUrl: Joi.string().uri().max(2048).required(),
  newIdCardName: Joi.string().max(200).allow('', null).optional(),
});

router.post('/signup', authLimiter, validate(signupSchema), signup);
router.post('/verify-otp', otpLimiter, validate(verifyOtpSchema), verifyOtp);
router.post('/resend-otp', otpLimiter, validate(resendOtpSchema), resendOtp);
router.post('/forgot-password', authLimiter, validate(forgotPasswordSchema), forgotPassword);
router.post('/verify-reset-otp', otpLimiter, validate(verifyResetOtpSchema), verifyResetOtp);
router.post('/validate-reset-otp', otpLimiter, validate(validateResetOtpSchema), validateResetOtp);
router.post('/login', authLimiter, validate(loginSchema), login);
router.post('/change-password', verifyToken, validate(changePasswordSchema), changePassword);
router.post('/update-profile', verifyToken, validate(updateProfileSchema), updateProfile);
router.post('/complete-profile', verifyToken, validate(completeProfileSchema), completeProfile);
router.post('/logout-all', verifyToken, logoutAllDevices);
router.post('/logout-all-devices', verifyToken, logoutAllDevices);
router.post('/remove-push-token', verifyToken, validate(fcmTokenSchema), removePushToken);
router.post('/delete-account', verifyToken, deleteAccount);
router.post('/report-security-issue', verifyToken, validate(securityIssueSchema), reportSecurityIssue);
router.post('/request-idcard-update', verifyToken, validate(idCardUpdateSchema), requestIdCardUpdate);
router.get('/my-profile', verifyToken, myProfile);
router.post('/save-push-token', verifyToken, validate(savePushTokenSchema), savePushToken);
router.post('/report-ragging', verifyToken, validate(raggingSchema), reportRagging);
router.post('/refresh', refreshLimiter, refreshToken);
router.post('/notify-staff-signup', verifyToken, notifyStaffSignup);
router.post('/firebase', authLimiter, validate(firebaseAuthSchema), firebaseAuth);
router.post('/select-role', verifyToken, validate(selectRoleSchema), selectRole);

module.exports = router;
