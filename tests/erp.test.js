const { test } = require('node:test');
const assert = require('node:assert');
const {
  ErpSessionStore,
  encryptPayload,
  decryptPayload,
  resolveEncryptionKey,
} = require('../modules/erp/erpSessionStore');
const { ErpClient, ErpClientError } = require('../modules/erp/erpClient');
const { ErpService } = require('../modules/erp/erpService');
const { normalizeAttendanceResponse } = require('../modules/erp/erpNormalizer');

function createInMemoryRedis() {
  const map = new Map();
  return {
    async get(key) {
      const entry = map.get(key);
      if (!entry) return null;
      if (entry.expiresAt && Date.now() > entry.expiresAt) {
        map.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key, value, mode, ttlSeconds) {
      const expiresAt = mode === 'EX' && ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
      map.set(key, { value, expiresAt });
      return 'OK';
    },
    async del(key) {
      return map.delete(key) ? 1 : 0;
    },
    _dump() {
      return map;
    },
  };
}

test('erpSessionStore encrypts payloads and enforces cross-student isolation', async () => {
  const redis = createInMemoryRedis();
  const store = new ErpSessionStore({
    redis,
    encryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    isProduction: true,
    ttlSeconds: 600,
  });

  const { sessionId } = await store.createSession('student-a', { cookies: 'JSESSIONID=secret-a' });
  assert.ok(sessionId);

  // Raw Redis entry must be encrypted, not plaintext.
  const rawStored = await redis.get(`erp:sess:${sessionId}`);
  assert.ok(rawStored && !rawStored.includes('JSESSIONID=secret-a'));

  // Owner can read session.
  const ownerRecord = await store.getSession('student-a', sessionId);
  assert.strictEqual(ownerRecord.ownerUid, 'student-a');
  assert.strictEqual(ownerRecord.upstream.cookies, 'JSESSIONID=secret-a');

  // Another student cannot access student-a's session even with the exact sessionId.
  const crossStudentRecord = await store.getSession('student-b', sessionId);
  assert.strictEqual(crossStudentRecord, null);

  // Deleting session removes both user pointer and session key.
  await store.deleteSession('student-a', sessionId);
  assert.strictEqual(await store.getSession('student-a', sessionId), null);
  assert.strictEqual(await store.getActiveSessionIdForUser('student-a'), null);
});

test('resolveEncryptionKey fails closed in production when unset', () => {
  assert.throws(() => resolveEncryptionKey('', true), (err) => err.code === 'ERP_CONFIG_ERROR');
  const devKey = resolveEncryptionKey('', false);
  assert.strictEqual(devKey.length, 32);

  const encrypted = encryptPayload({ test: true }, devKey);
  const decrypted = decryptPayload(encrypted, devKey);
  assert.strictEqual(decrypted.test, true);
});

test('erpService stays disabled by default and ErpClient refuses guessed endpoints', async () => {
  const redis = createInMemoryRedis();
  const store = new ErpSessionStore({ redis, isProduction: false });
  const serviceDisabled = new ErpService({
    sessionStore: store,
    client: new ErpClient(),
    isEnabledFn: () => false,
  });

  const status = await serviceDisabled.getStatus({ uid: 'student-a', sessionId: null });
  assert.deepStrictEqual(status, {
    enabled: false,
    connected: false,
    reason: 'ERP_INTEGRATION_DISABLED',
  });

  await assert.rejects(
    () => serviceDisabled.login({ uid: 'student-a', loginId: '22101', password: 'pw' }),
    (err) => err.code === 'ERP_INTEGRATION_DISABLED' && err.status === 503
  );

  // Even when enabled, unconfigured ErpClient must throw ERP_CLIENT_NOT_CONFIGURED (no fake responses).
  const serviceNoAdapter = new ErpService({
    sessionStore: store,
    client: new ErpClient(),
    isEnabledFn: () => true,
  });

  await assert.rejects(
    () => serviceNoAdapter.login({ uid: 'student-a', loginId: '22101', password: 'pw' }),
    (err) => err.code === 'ERP_CLIENT_NOT_CONFIGURED' && err.status === 503
  );
});

test('erpService handles attendance lifecycle, expiry cleanup, and separate logout', async () => {
  const redis = createInMemoryRedis();
  const store = new ErpSessionStore({ redis, isProduction: false });
  let upstreamLogoutCalled = false;
  let shouldExpire = false;

  const mockAdapter = {
    async authenticate({ loginId }) {
      return {
        upstreamSession: { token: `up-${loginId}` },
        studentHint: { loginId },
      };
    },
    async fetchAttendance() {
      if (shouldExpire) {
        throw new ErpClientError('Upstream session expired', {
          status: 401,
          code: 'ERP_SESSION_EXPIRED',
        });
      }
      return {
        student: {
          name: 'Test Student',
          rollNumber: '22101',
          department: 'Computer Engineering',
          semester: 'Sem VI',
        },
        subjects: [
          { code: 'CSC601', name: 'System Programming', attended: 18, conducted: 20 },
          { code: 'CSC602', name: 'Cryptography', attended: 12, conducted: 20 },
        ],
      };
    },
    async logoutUpstream() {
      upstreamLogoutCalled = true;
    },
  };

  const service = new ErpService({
    sessionStore: store,
    client: new ErpClient({ adapter: mockAdapter }),
    isEnabledFn: () => true,
  });

  const loginRes = await service.login({ uid: 'u1', loginId: '22101', password: 'pw' });
  assert.ok(loginRes.erpSessionId);

  const attendance = await service.getAttendance({ uid: 'u1', sessionId: loginRes.erpSessionId });
  assert.strictEqual(attendance.student.name, 'Test Student');
  assert.strictEqual(attendance.overall.attended, 30);
  assert.strictEqual(attendance.overall.conducted, 40);
  assert.strictEqual(attendance.overall.percentage, 75);
  assert.strictEqual(attendance.subjects.length, 2);

  // Separate ERP logout clears ERP session cleanly.
  const logoutRes = await service.logout({ uid: 'u1', sessionId: loginRes.erpSessionId });
  assert.strictEqual(logoutRes.loggedOut, true);
  assert.strictEqual(upstreamLogoutCalled, true);
  assert.strictEqual(await store.getSession('u1', loginRes.erpSessionId), null);

  // Upstream expiry clears ERP session without affecting anything else.
  const loginRes2 = await service.login({ uid: 'u1', loginId: '22101', password: 'pw' });
  shouldExpire = true;
  await assert.rejects(
    () => service.getAttendance({ uid: 'u1', sessionId: loginRes2.erpSessionId }),
    (err) => err.code === 'ERP_SESSION_EXPIRED' && err.status === 401
  );
  assert.strictEqual(await store.getSession('u1', loginRes2.erpSessionId), null);
});

test('normalizeAttendanceResponse computes safe defaults and percentages', () => {
  const normalized = normalizeAttendanceResponse(
    {
      student: { name: 'Student', rollNumber: '101' },
      subjects: [{ subjectCode: 'CS101', subjectName: 'DSA', lecturesAttended: 0, totalLectures: 0 }],
    },
    '2026-12-17T00:00:00.000Z'
  );
  assert.strictEqual(normalized.overall.percentage, 0);
  assert.strictEqual(normalized.subjects[0].code, 'CS101');
  assert.strictEqual(normalized.subjects[0].name, 'DSA');
  assert.strictEqual(normalized.lastSyncedAt, '2026-12-17T00:00:00.000Z');
});
