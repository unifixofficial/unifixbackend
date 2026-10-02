const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/verifyToken');
const { uploadLimiter } = require('../middleware/rateLimiter');
const { upload, uploadPhoto, getSignature } = require('../controllers/uploadController');

router.post('/photo', verifyToken, uploadLimiter, upload.single('photo'), uploadPhoto);
router.get('/signature', verifyToken, getSignature);

module.exports = router;
