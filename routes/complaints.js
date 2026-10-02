const express = require('express');
const router = express.Router();
const prisma = require('../config/prisma');
const verifyToken = require('../middleware/verifyToken');
const { allowRoles } = require('../middleware/roleMiddleware');
const { complaintLimiter } = require('../middleware/rateLimiter');
const { submitComplaintValidator, rateComplaintValidator } = require('../validators/complaintValidator');
const { submit, accept, updateStatus, reject, rate, myComplaints, staffComplaints, allComplaints, getSettings, updateSettings } = require('../controllers/complaintController');

router.get('/settings', getSettings);
router.put('/settings', verifyToken, allowRoles('admin'), updateSettings);
router.post('/submit', verifyToken, complaintLimiter, submitComplaintValidator, submit);
router.post('/accept', verifyToken, allowRoles('staff', 'admin'), accept);
router.post('/update-status', verifyToken, allowRoles('staff', 'admin'), updateStatus);
router.post('/reject', verifyToken, allowRoles('staff', 'admin'), reject);
router.post('/rate', verifyToken, rateComplaintValidator, rate);
router.get('/my-complaints', verifyToken, myComplaints);

router.get('/my-complaints/hash', verifyToken, async (req, res) => {
  try {
    const uid = req.user.uid;
    const [count, latest] = await Promise.all([
      prisma.complaint.count({ where: { submittedById: uid } }),
      prisma.complaint.findFirst({ where: { submittedById: uid }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
    ]);
    const latestTs = latest?.updatedAt?.getTime() ?? 0;
    res.json({ hash: `${count}_${latestTs}`, serverTime: Date.now() });
  } catch (e) {
    res.status(500).json({ error: 'Request failed. Please try again.' });
  }
});

router.get('/staff-complaints', verifyToken, allowRoles('staff', 'admin'), staffComplaints);

router.get('/staff-complaints/hash', verifyToken, allowRoles('staff', 'admin'), async (req, res) => {
  try {
    const uid = req.user.uid;
    const [pendingLatest, assignedLatest, rejectedLatest, pc, ac, rc] = await Promise.all([
      prisma.complaint.findFirst({ where: { assignableTo: { has: uid }, status: 'pending' }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      prisma.complaint.findFirst({ where: { assignedToId: uid }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      prisma.complaint.findFirst({ where: { rejectedByUids: { has: uid } }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      prisma.complaint.count({ where: { assignableTo: { has: uid }, status: 'pending' } }),
      prisma.complaint.count({ where: { assignedToId: uid } }),
      prisma.complaint.count({ where: { rejectedByUids: { has: uid } } }),
    ]);
    const latest = Math.max(
      pendingLatest?.updatedAt?.getTime() ?? 0,
      assignedLatest?.updatedAt?.getTime() ?? 0,
      rejectedLatest?.updatedAt?.getTime() ?? 0,
    );
    res.json({ hash: `${pc + ac + rc}_${latest}`, serverTime: Date.now() });
  } catch (e) {
    res.status(500).json({ error: 'Request failed. Please try again.' });
  }
});

router.get('/all', verifyToken, allowRoles('admin', 'staff'), allComplaints);

router.get('/:id', verifyToken, async (req, res) => {
  try {
    const id = req.params.id;
    if (!id || typeof id !== 'string' || id.length > 100) return res.status(400).json({ error: 'Invalid id' });
    const complaint = await prisma.complaint.findUnique({ where: { id } });
    if (!complaint) return res.status(404).json({ error: 'Not found' });
    const role = req.user.role;
    const uid = req.user.uid;
    const allowed = role === 'admin' || complaint.submittedById === uid || complaint.assignedToId === uid || (Array.isArray(complaint.assignableTo) && complaint.assignableTo.includes(uid));
    if (!allowed) return res.status(403).json({ error: 'Forbidden' });
    res.json(complaint);
  } catch (e) {
    res.status(500).json({ error: 'Request failed. Please try again.' });
  }
});

module.exports = router;
