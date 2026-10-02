const prisma = require('../config/prisma');
const { sendSuccess, sendError } = require('../utils/response');

let cache = { data: null, expiresAt: 0 };
const CACHE_TTL_MS = 60 * 1000;

const getAnalytics = async (req, res) => {
  try {
    const now = Date.now();
    if (cache.data && now < cache.expiresAt) {
      return sendSuccess(res, cache.data);
    }
    const [statusGroups, categoryGroups, flaggedCount, totalCount, staffUsers] = await Promise.all([
      prisma.complaint.groupBy({ by: ['status'], _count: { status: true } }),
      prisma.complaint.groupBy({ by: ['category'], _count: { category: true } }),
      prisma.complaint.count({ where: { flagged: true } }),
      prisma.complaint.count(),
      prisma.user.findMany({
        where: { role: 'staff', verificationStatus: 'approved' },
        select: { id: true, fullName: true, designation: true, avgRating: true, ratingCount: true },
        take: 500,
      }),
    ]);
    const completedAgg = await prisma.complaint.aggregate({
      _avg: { createdAt: undefined },
      where: { status: 'completed' },
    });
    void completedAgg;
    const recentCompleted = await prisma.complaint.findMany({
      where: { status: 'completed' },
      select: { createdAt: true, completedAt: true },
      orderBy: { completedAt: 'desc' },
      take: 1000,
    });
    let avgResolutionMinutes = null;
    if (recentCompleted.length > 0) {
      let totalMs = 0;
      let n = 0;
      for (const c of recentCompleted) {
        if (c.createdAt instanceof Date && c.completedAt instanceof Date) {
          totalMs += Math.max(0, c.completedAt.getTime() - c.createdAt.getTime());
          n++;
        }
      }
      if (n > 0) avgResolutionMinutes = Math.round(totalMs / n / 60000);
    }
    const byCategory = {};
    for (const g of categoryGroups) byCategory[g.category || 'unknown'] = g._count.category;
    const statusBreakdown = { pending: 0, assigned: 0, in_progress: 0, completed: 0, rejected: 0 };
    for (const g of statusGroups) {
      if (statusBreakdown[g.status] !== undefined) statusBreakdown[g.status] = g._count.status;
    }
    const escalationRate = totalCount > 0 ? ((flaggedCount / totalCount) * 100).toFixed(1) : '0.0';
    const completedCounts = await prisma.complaint.groupBy({
      by: ['assignedToId'],
      where: { status: 'completed', assignedToId: { not: null } },
      _count: { assignedToId: true },
    });
    const completedMap = new Map(completedCounts.map((c) => [c.assignedToId, c._count.assignedToId]));
    const staffPerformance = staffUsers.map((s) => ({
      uid: s.id,
      fullName: s.fullName || '',
      designation: s.designation || '',
      avgRating: s.avgRating || null,
      ratingCount: s.ratingCount || 0,
      completedComplaints: completedMap.get(s.id) || 0,
    }));
    const payload = {
      total: totalCount,
      byCategory,
      avgResolutionMinutes,
      escalationRate: `${escalationRate}%`,
      escalatedCount: flaggedCount,
      statusBreakdown,
      staffPerformance,
    };
    cache = { data: payload, expiresAt: now + CACHE_TTL_MS };
    sendSuccess(res, payload);
  } catch (error) {
    sendError(res, 'Request failed. Please try again.');
  }
};

module.exports = { getAnalytics };
