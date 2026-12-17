const { test } = require('node:test');
const assert = require('node:assert');
const {
  ErpSessionStore,
  encryptPayload,
  decryptPayload,
  resolveEncryptionKey,
} = require('../modules/erp/erpSessionStore');
const { ErpClient, ErpClientError } = require('../modules/erp/erpClient');
const { VcetErpAdapter, decodeJunoText } = require('../modules/erp/vcetErpAdapter');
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
    client: new ErpClient({ adapter: null }),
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

function makeMockResponse({ status = 200, headers = {}, body = '' }) {
  const normalizedHeaders = new Map();
  for (const [k, v] of Object.entries(headers)) {
    normalizedHeaders.set(k.toLowerCase(), v);
  }
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        return normalizedHeaders.get(name.toLowerCase()) || null;
      },
      getSetCookie() {
        return Array.isArray(headers['set-cookie']) ? headers['set-cookie'] : [];
      },
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

test('VcetErpAdapter authenticates, fetches profile & attendance, and handles logout', async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts.method, cookie: opts.headers?.Cookie || '' });
    if (url.endsWith('/login.htm')) {
      return makeMockResponse({
        status: 200,
        headers: { 'set-cookie': ['JSESSIONID=INIT1; Path=/; HttpOnly', '__Host-JUNO_DEVICE=DEV1; Path=/'] },
        body: '<html></html>',
      });
    }
    if (url.endsWith('/j_spring_security_check')) {
      assert.ok(opts.body.includes('j_username=student1%40vcet.edu.in'));
      return makeMockResponse({
        status: 302,
        headers: {
          location: '/home.htm',
          'set-cookie': ['JSESSIONID=AUTH1; Path=/; HttpOnly'],
        },
      });
    }
    if (url.endsWith('/home.htm')) {
      assert.ok(opts.headers.Cookie.includes('JSESSIONID=AUTH1'));
      return makeMockResponse({
        status: 200,
        body: '<input id="hdnUserRole" value="student"><input id="hdWelcomeName" value="Jane Doe">',
      });
    }
    if (url.endsWith('/studentCourseFileNew.htm')) {
      return makeMockResponse({ status: 200, body: '<input id="CourseType" value="false">' });
    }
    if (url.endsWith('/stu_getTermsOfStudentForCourceFile.json')) {
      return makeMockResponse({
        status: 200,
        body: [
          {
            semesterId: 5,
            terms2Name: 'SEM V',
            terms2Status: true,
            subjectwiseStudentIds: '1,2',
            subejctwiseBatchIds: '10,20',
            batchsemesterCapacity: 99,
          },
        ],
      });
    }
    if (url.endsWith('/stu_studentProfile.htm')) {
      return makeMockResponse({ status: 200, body: '<html>profile</html>' });
    }
    if (url.endsWith('/stu_getStudentPersonalinfo.json')) {
      return makeMockResponse({
        status: 200,
        body: [{ firstName: 'Jane', middleName: '', lastName: 'Doe', rollNo: 'S123' }],
      });
    }
    if (url.endsWith('/stu_getStudentCurrentQualification.json')) {
      return makeMockResponse({
        status: 200,
        body: [{ degreeName: 'Computer Engineering', currSem: '5' }],
      });
    }
    if (url.includes('/stu_getSubjectOnChangeWithSemId1.json')) {
      return makeMockResponse({
        status: 200,
        body: [
          { subjectCode: 'CS501', subject: 'Algorithms &amp; Logic', subjectCategory: 'CORE_SUBJECT', presentCount: 18, absentCount: 2, termName: 'SEM V' },
          { subjectCode: 'PR501', subject: 'Mini Project', subjectCategory: 'PROJECT', presentCount: 0, absentCount: 0, termName: 'SEM V' },
        ],
      });
    }
    if (url.endsWith('/logout.json')) {
      return makeMockResponse({ status: 200, body: '{}' });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const redis = createInMemoryRedis();
  const store = new ErpSessionStore({ redis, isProduction: false });
  const service = new ErpService({
    sessionStore: store,
    client: new ErpClient({ adapter: new VcetErpAdapter({ fetchImpl: mockFetch }) }),
    isEnabledFn: () => true,
  });

  const loginRes = await service.login({ uid: 'u1', loginId: 'student1@vcet.edu.in', password: 'secret' });
  assert.ok(loginRes.erpSessionId);

  const attendance = await service.getAttendance({ uid: 'u1', sessionId: loginRes.erpSessionId });
  assert.strictEqual(attendance.student.name, 'Jane Doe');
  assert.strictEqual(attendance.student.rollNumber, 'S123');
  assert.strictEqual(attendance.student.department, 'Computer Engineering');
  assert.strictEqual(attendance.student.semester, 'SEM V');
  assert.strictEqual(attendance.subjects.length, 1);
  assert.strictEqual(attendance.subjects[0].name, 'Algorithms & Logic');
  assert.strictEqual(attendance.overall.percentage, 90);

  await service.logout({ uid: 'u1', sessionId: loginRes.erpSessionId });
  assert.ok(calls.some((c) => c.url.endsWith('/logout.json')));
});

test('VcetErpAdapter rejects invalid credentials, non-students, and expired sessions', async () => {
  const badLoginAdapter = new VcetErpAdapter({
    fetchImpl: async (url) => {
      if (url.endsWith('/login.htm')) return makeMockResponse({ status: 200, body: '' });
      return makeMockResponse({ status: 302, headers: { location: 'https://erp.vcet.edu.in/login.htm?failure=true' } });
    },
  });
  await assert.rejects(
    () => badLoginAdapter.authenticate({ baseUrl: 'https://erp.vcet.edu.in', loginId: 'x', password: 'y' }),
    (err) => err.code === 'ERP_INVALID_CREDENTIALS' && err.status === 401
  );

  const teacherAdapter = new VcetErpAdapter({
    fetchImpl: async (url) => {
      if (url.endsWith('/login.htm')) return makeMockResponse({ status: 200, body: '' });
      if (url.endsWith('/j_spring_security_check')) return makeMockResponse({ status: 302, headers: { location: '/home.htm' } });
      if (url.endsWith('/home.htm')) return makeMockResponse({ status: 200, body: '<input id="hdnUserRole" value="employee">' });
      return makeMockResponse({ status: 200, body: '{}' });
    },
  });
  await assert.rejects(
    () => teacherAdapter.authenticate({ baseUrl: 'https://erp.vcet.edu.in', loginId: 't', password: 'y' }),
    (err) => err.code === 'ERP_STUDENT_ACCOUNT_REQUIRED' && err.status === 403
  );

  const expiredAdapter = new VcetErpAdapter({
    fetchImpl: async () => makeMockResponse({ status: 302, headers: { location: 'http://erp.vcet.edu.in/login.htm' } }),
  });
  await assert.rejects(
    () => expiredAdapter.fetchAttendance({ baseUrl: 'https://erp.vcet.edu.in', upstreamSession: { cookies: { JSESSIONID: 'DEAD' } } }),
    (err) => err.code === 'ERP_SESSION_EXPIRED' && err.status === 401
  );

  assert.strictEqual(decodeJunoText('AI &amp; ML 100%'), 'AI & ML 100%');
});
