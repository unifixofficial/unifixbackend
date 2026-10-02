const express = require('express');
const router = express.Router();
const prisma = require('../config/prisma');
const verifyToken = require('../middleware/verifyToken');
const { lostReportLimiter } = require('../middleware/rateLimiter');
const Joi = require('joi');
const validate = require('../middleware/validate');
const { post, feed, markFound, deleteReport } = require('../controllers/lostReportController');

const lostReportSchema = Joi.object({
  itemName: Joi.string().min(2).max(100).required(),
  category: Joi.string().min(2).max(100).required(),
  description: Joi.string().min(5).max(2000).required(),
  locationLost: Joi.string().min(2).max(300).required(),
  dateLost: Joi.string().max(50).required(),
  howToReach: Joi.string().min(5).max(300).required(),
  images: Joi.array().items(Joi.string().uri().max(2048)).max(5).optional(),
});

router.post('/post', verifyToken, lostReportLimiter, validate(lostReportSchema), post);
router.get('/feed', verifyToken, feed);
router.patch('/:id/found', verifyToken, markFound);
router.delete('/:id', verifyToken, deleteReport);

router.get('/feed/hash', verifyToken, async (req, res) => {
  try {
    const [count, latestUpdated, latestPosted] = await Promise.all([
      prisma.lostReport.count(),
      prisma.lostReport.findFirst({ orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      prisma.lostReport.findFirst({ orderBy: { postedAt: 'desc' }, select: { postedAt: true } }),
    ]);
    const latest = Math.max(
      latestUpdated?.updatedAt?.getTime() ?? 0,
      latestPosted?.postedAt?.getTime() ?? 0,
    );
    res.json({ hash: `${count}_${latest}`, serverTime: Date.now() });
  } catch (e) {
    res.status(500).json({ error: 'Request failed. Please try again.' });
  }
});

module.exports = router;
