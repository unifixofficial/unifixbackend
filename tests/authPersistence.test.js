const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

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
if (!process.env.FIREBASE_PRIVATE_KEY) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

const jwt = require('jsonwebtoken');
const prisma = require('../config/prisma');
const cacheService = require('../services/cacheService');
const { signAccessToken, signRefreshToken, getRefreshExpiry } = require('../utils/jwt');
const { refreshToken, logoutAllDevices } = require('../controllers/authController');
const verifyToken = require('../middleware/verifyToken');
const { ErpService } = require('../modules/erp/erpService');
const { ErpSessionStore } = require('../modules/erp/erpSessionStore');

function createInMemoryDb() {
  const users = new Map();
  const refreshTokens = new Map(); // id -> row

  const findTokenByValue = (tok) => {
    for (const r of refreshTokens.values()) {
      if (r.token === tok) return r;
    }
    return null;
  };

  return {
    users,
    refreshTokens,
    install() {
      prisma.user.findUnique = async ({ where, select }) => {
        const u = where?.id ? users.get(where.id) : null;
        if (!u) return null;
        if (!select) return { ...u };
        const out = {};
        for (const k of Object.keys(select)) {
          if (select[k]) out[k] = u[k];
        }
        return out;
      };
      prisma.user.update = async ({ where, data }) => {
        const u = users.get(where.id);
        if (!u) throw new Error('User not found');
        if (data.tokenVersion?.increment) {
          u.tokenVersion += data.tokenVersion.increment;
        }
        if (data.accountStatus !== undefined) u.accountStatus = data.accountStatus;
        if (data.passwordHash !== undefined) u.passwordHash = data.passwordHash;
        return { ...u };
      };
      prisma.refreshToken.findUnique = async ({ where }) => {
        if (where?.id) {
          const r = refreshTokens.get(where.id);
          return r ? { ...r } : null;
        }
        if (where?.token) {
          const r = findTokenByValue(where.token);
          return r ? { ...r } : null;
        }
        return null;
      };
      prisma.refreshToken.create = async ({ data }) => {
        const row = {
          id: crypto.randomUUID(),
          userId: data.userId,
          token: data.token,
          expiresAt: data.expiresAt,
          revoked: false,
          createdAt: new Date(),
        };
        refreshTokens.set(row.id, row);
        return { ...row };
      };
      prisma.refreshToken.update = async ({ where, data }) => {
        const r = where.id ? refreshTokens.get(where.id) : findTokenByValue(where.token);
        if (!r) throw new Error('Token not found');
        Object.assign(r, data);
        return { ...r };
      };
      prisma.refreshToken.updateMany = async ({ where, data }) => {
        let count = 0;
        for (const r of refreshTokens.values()) {
          if (where.id !== undefined && r.id !== where.id) continue;
          if (where.userId !== undefined && r.userId !== where.userId) continue;
          if (where.revoked !== undefined && r.revoked !== where.revoked) continue;
          Object.assign(r, data);
          count += 1;
        }
        return { count };
      };
      prisma.$transaction = async (arg) => {
        if (typeof arg === 'function') {
          return arg({
            user: prisma.user,
            refreshToken: prisma.refreshToken,
            deviceToken: { deleteMany: async () => ({ count: 0 }) },
          });
        }
        return Promise.all(arg);
      };
    },
  };
}

function mockRes() {
  const out = { statusCode: 200, body: null };
  const res = {
    status(c) {
      out.statusCode = c;
      return this;
    },
    json(b) {
      out.body = b;
      return this;
    },
  };
  return { res, out };
}

function createFakeRedis() {
  const store = new Map();
  return {
    store,
    async get(k) {
      const e = store.get(k);
      if (!e) return null;
      if (e.expiresAt && Date.now() > e.expiresAt) {
        store.delete(k);
        return null;
      }
      return e.val;
    },
    async set(k, v, mode, ttl) {
      const expiresAt = mode === 'EX' && ttl ? Date.now() + ttl * 1000 : null;
      store.set(k, { val: v, expiresAt });
      return 'OK';
    },
    async del(k) {
      store.delete(k);
      return 1;
    },
    pipeline() {
      const ops = [];
      const self = this;
      return {
        set(k, v, m, t) { ops.push(() => self.set(k, v, m, t)); return this; },
        del(k) { ops.push(() => self.del(k)); return this; },
        async exec() { return Promise.all(ops.map((fn) => fn())); },
      };
    },
  };
}

test('Auth Persistence: rolling refresh survives 15m, 24h, 7d, 29d, 30d, 31d, 90d, 180d, and 365d elapsed', async (t) => {
  const db = createInMemoryDb();
  db.install();
  cacheService.clear();

  const baseNow = Date.UTC(2026, 0, 1, 0, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: baseNow });

  const uid = 'user-student-1';
  db.users.set(uid, {
    id: uid,
    email: 'student@vcet.edu.in',
    role: 'student',
    fullName: 'Student One',
    verificationStatus: 'approved',
    profileCompleted: true,
    accountStatus: 'active',
    tokenVersion: 0,
  });

  // Initial login
  let currentAccess = signAccessToken({ uid, role: 'student', tokenVersion: 0 });
  let currentRefresh = signRefreshToken({ uid });
  await prisma.refreshToken.create({
    data: { userId: uid, token: currentRefresh, expiresAt: getRefreshExpiry() },
  });

  const intervalsMs = [
    { label: '15m', ms: 15 * 60 * 1000 },
    { label: '24h', ms: 24 * 60 * 60 * 1000 },
    { label: '7d', ms: 7 * 24 * 60 * 60 * 1000 },
    { label: '29d', ms: 29 * 24 * 60 * 60 * 1000 },
    { label: '30d', ms: 30 * 24 * 60 * 60 * 1000 },
    { label: '31d', ms: 31 * 24 * 60 * 60 * 1000 },
    { label: '90d', ms: 90 * 24 * 60 * 60 * 1000 },
    { label: '180d', ms: 180 * 24 * 60 * 60 * 1000 },
    { label: '365d-1s', ms: 365 * 24 * 60 * 60 * 1000 - 1000 },
  ];

  for (const step of intervalsMs) {
    // Advance clock from CURRENT rolling baseline (inactivity of `step.ms` without opening app)
    t.mock.timers.tick(step.ms);

    // 15m access token is expired now
    assert.throws(() => jwt.verify(currentAccess, process.env.JWT_ACCESS_SECRET), /expired/i);

    const { res, out } = mockRes();
    await refreshToken({ body: { refreshToken: currentRefresh } }, res);
    assert.strictEqual(out.statusCode, 200, `Expected 200 after ${step.label} inactivity`);
    const nextAccess = out.body?.data?.token ?? out.body?.token;
    const nextRefresh = out.body?.data?.refreshToken ?? out.body?.refreshToken;
    assert.ok(nextAccess, `Expected new access token after ${step.label}`);
    assert.ok(nextRefresh, `Expected rotated refresh token after ${step.label}`);

    currentAccess = nextAccess;
    currentRefresh = nextRefresh;

    // Verify new access token passes verifyToken middleware
    let nextCalled = false;
    const req = { headers: { authorization: `Bearer ${currentAccess}` } };
    const { res: mwRes, out: mwOut } = mockRes();
    await verifyToken(req, mwRes, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true, `verifyToken should pass after ${step.label}`);
    assert.strictEqual(mwOut.statusCode, 200);
    assert.strictEqual(req.user.uid, uid);

    // Clear grace cache between simulated days
    cacheService.clear();
  }

  // Exceeding max inactivity (>365d) expires the refresh token
  t.mock.timers.tick(365 * 24 * 60 * 60 * 1000 + 5000);
  const { res: expRes, out: expOut } = mockRes();
  await refreshToken({ body: { refreshToken: currentRefresh } }, expRes);
  assert.strictEqual(expOut.statusCode, 401);
});

test('Auth Persistence: RFC 9700 interrupted refresh grace window vs genuine token theft', async (t) => {
  const db = createInMemoryDb();
  db.install();
  cacheService.clear();

  const baseNow = Date.UTC(2026, 1, 1, 0, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: baseNow });

  const uid = 'user-grace-1';
  db.users.set(uid, {
    id: uid,
    email: 'grace@vcet.edu.in',
    role: 'teacher',
    fullName: 'Teacher Grace',
    verificationStatus: 'approved',
    profileCompleted: true,
    accountStatus: 'active',
    tokenVersion: 0,
  });

  const tokenA = signRefreshToken({ uid });
  await prisma.refreshToken.create({
    data: { userId: uid, token: tokenA, expiresAt: getRefreshExpiry() },
  });

  // 1. Client sends tokenA -> backend rotates to tokenB, but network drops before client saves tokenB
  const { res: r1, out: o1 } = mockRes();
  await refreshToken({ body: { refreshToken: tokenA } }, r1);
  assert.strictEqual(o1.statusCode, 200);
  const tokenB = o1.body?.data?.refreshToken ?? o1.body?.refreshToken;
  assert.notStrictEqual(tokenB, tokenA);

  // 2. Client retries tokenA 5s later (within 30s grace window, tokenB unused) -> recovers cleanly to tokenC!
  t.mock.timers.tick(5000);
  const { res: r2, out: o2 } = mockRes();
  await refreshToken({ body: { refreshToken: tokenA } }, r2);
  assert.strictEqual(o2.statusCode, 200);
  const tokenC = o2.body?.data?.refreshToken ?? o2.body?.refreshToken;
  assert.notStrictEqual(tokenC, tokenB);
  assert.strictEqual(db.users.get(uid).tokenVersion, 0);

  // 3. After grace window (>30s), replaying old tokenB triggers full reuse revocation!
  t.mock.timers.tick(35000);
  const { res: r3, out: o3 } = mockRes();
  await refreshToken({ body: { refreshToken: tokenB } }, r3);
  assert.strictEqual(o3.statusCode, 401);
  assert.strictEqual(db.users.get(uid).tokenVersion, 1);

  // 4. Subsequent refresh with tokenC fails because tokenVersion bumped & all tokens revoked
  const { res: r4, out: o4 } = mockRes();
  await refreshToken({ body: { refreshToken: tokenC } }, r4);
  assert.strictEqual(o4.statusCode, 401);
});

test('Auth Persistence: suspension, deletion, password change, and manual logout revoke sessions', async () => {
  const db = createInMemoryDb();
  db.install();
  cacheService.clear();

  for (const scenario of ['suspended', 'deleted', 'password_change', 'manual_logout']) {
    const uid = `user-${scenario}`;
    db.users.set(uid, {
      id: uid,
      email: `${scenario}@vcet.edu.in`,
      role: 'staff',
      fullName: scenario,
      verificationStatus: 'approved',
      profileCompleted: true,
      accountStatus: 'active',
      tokenVersion: 0,
    });

    const access = signAccessToken({ uid, role: 'staff', tokenVersion: 0 });
    const refresh = signRefreshToken({ uid });
    await prisma.refreshToken.create({
      data: { userId: uid, token: refresh, expiresAt: getRefreshExpiry() },
    });

    // Warm verifyToken cache
    let passed = false;
    await verifyToken({ headers: { authorization: `Bearer ${access}` } }, mockRes().res, () => { passed = true; });
    assert.strictEqual(passed, true);

    if (scenario === 'suspended' || scenario === 'deleted') {
      db.users.get(uid).accountStatus = scenario;
      cacheService.invalidateAuthUser(uid);
    } else if (scenario === 'password_change') {
      await prisma.user.update({ where: { id: uid }, data: { tokenVersion: { increment: 1 } } });
      await prisma.refreshToken.updateMany({ where: { userId: uid }, data: { revoked: true } });
      cacheService.invalidateAuthUser(uid);
    } else if (scenario === 'manual_logout') {
      await logoutAllDevices({ user: { uid }, body: {} }, mockRes().res);
    }

    // Old access token must be rejected by verifyToken
    let blocked = false;
    const { res: mwRes, out: mwOut } = mockRes();
    await verifyToken({ headers: { authorization: `Bearer ${access}` } }, mwRes, () => { blocked = true; });
    assert.strictEqual(blocked, false);
    assert.strictEqual(mwOut.statusCode, 401);

    // Refresh token must be rejected
    const { res: rfRes, out: rfOut } = mockRes();
    await refreshToken({ body: { refreshToken: refresh } }, rfRes);
    assert.strictEqual(rfOut.statusCode, 401);
  }
});

test('ERP Persistence: survives backend restart, Redis expiry, temporary outages, and isolates users', async () => {
  const redis1 = createFakeRedis();
  const store1 = new ErpSessionStore({
    redis: redis1,
    isProduction: true,
    fallbackSecret: 'stable-prod-jwt-secret',
  });
  const erp1 = new ErpService({
    sessionStore: store1,
    isEnabledFn: () => true,
    client: {
      authenticate: async ({ loginId }) => ({ upstreamSession: { cookie: `JSESSION=${loginId}` } }),
      keepAliveSession: async () => ({ active: true, remainingMs: 1800000, ttlSeconds: 1800 }),
      logoutUpstream: async () => {},
    },
  });

  const { erpSessionId } = await erp1.login({ uid: 'stu-1', loginId: '22101', password: 'pw' });

  // Simulate backend restart (new ErpSessionStore + ErpService sharing same Redis & secret)
  const store2 = new ErpSessionStore({
    redis: redis1,
    isProduction: true,
    fallbackSecret: 'stable-prod-jwt-secret',
  });
  const erp2 = new ErpService({
    sessionStore: store2,
    isEnabledFn: () => true,
    client: {
      keepAliveSession: async () => {
        const err = new Error('Network down');
        err.code = 'ERP_UPSTREAM_UNAVAILABLE';
        throw err;
      },
    },
  });

  // Temporary upstream outage must preserve session (not clear it)
  const statusOutage = await erp2.getStatus({ uid: 'stu-1', sessionId: erpSessionId, verifyUpstream: true });
  assert.strictEqual(statusOutage.connected, true);
  assert.strictEqual(statusOutage.upstreamReachable, false);

  // Account isolation: stu-2 cannot read stu-1's ERP session
  const stu2Status = await erp2.getStatus({ uid: 'stu-2', sessionId: erpSessionId, verifyUpstream: false });
  assert.strictEqual(stu2Status.connected, false);

  // Redis expiration: getStatus reports ERP_SESSION_REQUIRED/EXPIRED so frontend silentReauthErp renews
  redis1.store.clear();
  const afterRedisExpiry = await erp2.getStatus({ uid: 'stu-1', sessionId: erpSessionId, verifyUpstream: false });
  assert.strictEqual(afterRedisExpiry.connected, false);
  assert.strictEqual(afterRedisExpiry.reason, 'ERP_SESSION_REQUIRED');
});
