const { test } = require('node:test');
const assert = require('node:assert');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret-1234567890abcdef';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-1234567890abcdef';
process.env.BREVO_API_KEY = process.env.BREVO_API_KEY || 'test';
process.env.BREVO_SENDER_EMAIL = process.env.BREVO_SENDER_EMAIL || 'a@b.c';
process.env.HOD_EMAIL = process.env.HOD_EMAIL || 'h@b.c';
process.env.CRON_SECRET = process.env.CRON_SECRET || 'test';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'test';
process.env.CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || 'test-api-key';
process.env.CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || 'test-api-secret';
process.env.FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'test';
process.env.FIREBASE_CLIENT_EMAIL = process.env.FIREBASE_CLIENT_EMAIL || 'a@b.c';
process.env.FIREBASE_PRIVATE_KEY = process.env.FIREBASE_PRIVATE_KEY || 'test';
const crypto = require('crypto');
const cacheService = require('../services/cacheService');
const metricsService = require('../services/metrics');

// Helper to simulate staff hash computation logic
function computeStaffHash(count, recentComplaints) {
  const latestTs = recentComplaints[0]?.updatedAt?.getTime() ?? 0;
  const sig = recentComplaints.map(r => `${r.id.slice(-6)}:${r.status}:${r.updatedAt.getTime()}`).join('|');
  const digest = crypto.createHash('md5').update(sig).digest('hex').slice(0, 8);
  return `${count}_${latestTs}_${digest}`;
}

test('CacheService: stores and retrieves values before TTL expiration', () => {
  cacheService.clear();
  cacheService.set('test:key', { foo: 'bar' }, 1000);
  const val = cacheService.get('test:key');
  assert.deepStrictEqual(val, { foo: 'bar' });
});

test('CacheService: returns null after TTL expiration', async () => {
  cacheService.clear();
  cacheService.set('test:expiring', { foo: 'bar' }, 10);
  await new Promise(r => setTimeout(r, 25));
  const val = cacheService.get('test:expiring');
  assert.strictEqual(val, null);
});

test('CacheService: domain invalidation functions clear correct keys', () => {
  cacheService.clear();
  cacheService.set('admin:stats', { count: 10 });
  cacheService.set('master:all', { cats: [] });
  cacheService.set('master:admin_all', { cats: [] });
  cacheService.set('complaint:settings', { enabled: true });

  cacheService.invalidateStats();
  assert.strictEqual(cacheService.get('admin:stats'), null);
  assert.notStrictEqual(cacheService.get('master:all'), null);

  cacheService.invalidateMaster();
  assert.strictEqual(cacheService.get('master:all'), null);
  assert.strictEqual(cacheService.get('master:admin_all'), null);

  cacheService.invalidateComplaintSettings();
  assert.strictEqual(cacheService.get('complaint:settings'), null);
});

test('Staff Hash: detects complaint creation', () => {
  const c1 = { id: 'c-111111', status: 'pending', updatedAt: new Date(1000) };
  const h1 = computeStaffHash(1, [c1]);

  const c2 = { id: 'c-222222', status: 'pending', updatedAt: new Date(2000) };
  const h2 = computeStaffHash(2, [c2, c1]);

  assert.notStrictEqual(h1, h2);
  assert(h2.startsWith('2_2000_'));
});

test('Staff Hash: detects complaint deletion', () => {
  const c1 = { id: 'c-111111', status: 'pending', updatedAt: new Date(1000) };
  const c2 = { id: 'c-222222', status: 'pending', updatedAt: new Date(2000) };
  const hBefore = computeStaffHash(2, [c2, c1]);
  const hAfter = computeStaffHash(1, [c2]);

  assert.notStrictEqual(hBefore, hAfter);
  assert(hAfter.startsWith('1_2000_'));
});

test('Staff Hash: detects status change when count is identical', () => {
  const c1Before = { id: 'c-111111', status: 'pending', updatedAt: new Date(1000) };
  const hBefore = computeStaffHash(1, [c1Before]);

  const c1After = { id: 'c-111111', status: 'assigned', updatedAt: new Date(2000) };
  const hAfter = computeStaffHash(1, [c1After]);

  assert.notStrictEqual(hBefore, hAfter);
  assert(hAfter.startsWith('1_2000_'));
});

test('Staff Hash: detects complaint reassignment/swap that preserves total count', () => {
  const cA = { id: 'c-aaaaaa', status: 'pending', updatedAt: new Date(1000) };
  const cB = { id: 'c-bbbbbb', status: 'pending', updatedAt: new Date(2000) };
  const hOriginal = computeStaffHash(2, [cB, cA]);

  // cA removed (assigned away), cC added as new pending with same timestamp
  const cC = { id: 'c-cccccc', status: 'pending', updatedAt: new Date(2000) };
  const hSwapped = computeStaffHash(2, [cC, cB]);

  assert.notStrictEqual(hOriginal, hSwapped);
});

test('MetricsService: snapshot records counters and cold-start wakeups', () => {
  metricsService.recordCacheHit();
  metricsService.recordCacheMiss();
  metricsService.recordPoolError();
  metricsService.recordSync('staff');

  const snap = metricsService.getSnapshot();
  assert(snap.cacheHits >= 1);
  assert(snap.cacheMisses >= 1);
  assert(snap.poolErrors >= 1);
  assert(snap.staffSyncs >= 1);
  assert.strictEqual(typeof snap.uptimeSeconds, 'number');
});

test('Sync deduplication with pending flag handles concurrent calls cleanly', async () => {
  let executions = 0;
  let inFlight = false;
  let syncPending = false;

  const triggerSync = async () => {
    if (inFlight) {
      syncPending = true;
      return;
    }
    inFlight = true;
    syncPending = false;
    executions++;
    await new Promise(r => setTimeout(r, 20));
    inFlight = false;
    if (syncPending) {
      syncPending = false;
      await triggerSync();
    }
  };

  // Launch initial sync and 3 simultaneous triggers during in-flight execution
  const p1 = triggerSync();
  const p2 = triggerSync();
  const p3 = triggerSync();
  await Promise.all([p1, p2, p3]);

  // Exactly 2 executions: the first one, plus exactly one trailing execution for queued events
  assert.strictEqual(executions, 2);
});

test('CacheService: invalidateAuthUser clears cached auth user entry', () => {
  cacheService.set('auth:user:u123', { id: 'u123', role: 'student' }, 30000);
  assert.deepStrictEqual(cacheService.get('auth:user:u123'), { id: 'u123', role: 'student' });
  cacheService.invalidateAuthUser('u123');
  assert.strictEqual(cacheService.get('auth:user:u123'), null);
});

test('VcetErpAdapter: executes independent concurrent requests without artificial semaphore', async () => {
  const { VcetErpAdapter } = require('../modules/erp/vcetErpAdapter');
  let active = 0;
  let maxSeen = 0;
  const adapter = new VcetErpAdapter({
    fetchImpl: async () => {
      active += 1;
      if (active > maxSeen) maxSeen = active;
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return {
        status: 200,
        ok: true,
        headers: { get: () => '', getSetCookie: () => [] },
        text: async () => 'ok',
        json: async () => ({}),
      };
    },
  });

  await Promise.all(
    Array.from({ length: 30 }, (_, i) => adapter._fetch(`https://erp.example.com/${i}`))
  );
  assert.strictEqual(maxSeen, 30);
});

test('AdminController.getStats aggregates user groupBy and complaint groupBy accurately', async () => {
  const prisma = require('../config/prisma');
  const { getStats } = require('../controllers/adminController');
  cacheService.invalidateStats();

  const origUserGroupBy = prisma.user.groupBy;
  const origComplaintGroupBy = prisma.complaint.groupBy;
  const origIdCardCount = prisma.idCardRequest.count;
  const origDelCount = prisma.deletionRequest.count;
  const origSecCount = prisma.securityIssue.count;

  try {
    prisma.user.groupBy = async () => [
      { role: 'staff', verificationStatus: 'pending', _count: { _all: 2 } },
      { role: 'staff', verificationStatus: 'approved', _count: { _all: 5 } },
      { role: 'staff', verificationStatus: 'rejected', _count: { _all: 1 } },
      { role: 'student', verificationStatus: null, _count: { _all: 120 } },
      { role: 'teacher', verificationStatus: null, _count: { _all: 15 } },
    ];
    prisma.complaint.groupBy = async () => [
      { status: 'pending', _count: { status: 4 } },
      { status: 'in_progress', _count: { status: 3 } },
      { status: 'completed', _count: { status: 10 } },
    ];
    prisma.idCardRequest.count = async () => 2;
    prisma.deletionRequest.count = async () => 1;
    prisma.securityIssue.count = async () => 3;

    let body = null;
    const res = {
      status() { return this; },
      json(b) { body = b; return this; },
    };

    await getStats({}, res);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.stats.pending, 2);
    assert.strictEqual(body.stats.approved, 5);
    assert.strictEqual(body.stats.rejected, 1);
    assert.strictEqual(body.stats.total, 8);
    assert.strictEqual(body.stats.students, 120);
    assert.strictEqual(body.stats.teachers, 15);
    assert.strictEqual(body.stats.complaints.total, 17);
    assert.strictEqual(body.stats.complaints.pending, 4);
    assert.strictEqual(body.stats.complaints.in_progress, 3);
    assert.strictEqual(body.stats.complaints.completed, 10);
    assert.strictEqual(body.stats.pendingIdCardRequests, 2);
    assert.strictEqual(body.stats.pendingDeletionRequests, 1);
    assert.strictEqual(body.stats.openSecurityIssues, 3);
  } finally {
    prisma.user.groupBy = origUserGroupBy;
    prisma.complaint.groupBy = origComplaintGroupBy;
    prisma.idCardRequest.count = origIdCardCount;
    prisma.deletionRequest.count = origDelCount;
    prisma.securityIssue.count = origSecCount;
    cacheService.invalidateStats();
  }
});
