const express = require('express');
const router = express.Router();
const verifyToken = require('../../middleware/verifyToken');
const { allowRoles } = require('../../middleware/roleMiddleware');
const validate = require('../../middleware/validate');
const { erpAuthLimiter, erpLimiter } = require('../../middleware/rateLimiter');
const { erpLoginSchema } = require('./erpSchema');
const erpController = require('./erpController');

// All ERP endpoints require an authenticated UniFiX student session.
router.use(verifyToken, allowRoles('student'));

router.get('/auth/status', erpLimiter, erpController.getStatus);
router.post('/auth/login', erpAuthLimiter, validate(erpLoginSchema), erpController.login);
router.post('/auth/logout', erpLimiter, erpController.logout);
router.get('/attendance', erpLimiter, erpController.getAttendance);

module.exports = router;
