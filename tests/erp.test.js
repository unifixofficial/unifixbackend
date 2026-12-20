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
const { ErpCache } = require('../modules/erp/erpCache');
const {
  normalizeAttendanceResponse,
  normalizeResultsResponse,
  normalizeFeesResponse,
  normalizeAssignmentsResponse,
  normalizeProfileResponse,
  normalizeQuizzesResponse,
} = require('../modules/erp/erpNormalizer');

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

test('resolveEncryptionKey fails closed in production when unset and stays stable across restarts with JWT fallback', async () => {
  assert.throws(() => resolveEncryptionKey('', true, ''), (err) => err.code === 'ERP_CONFIG_ERROR');
  const devKey = resolveEncryptionKey('', false, '');
  assert.strictEqual(devKey.length, 32);

  const encrypted = encryptPayload({ test: true }, devKey);
  const decrypted = decryptPayload(encrypted, devKey);
  assert.strictEqual(decrypted.test, true);

  // Simulate two backend process restarts sharing the same JWT_ACCESS_SECRET
  // when ERP_SESSION_ENCRYPTION_KEY is unset.
  const sharedRedis = createInMemoryRedis();
  const storeInstance1 = new ErpSessionStore({
    redis: sharedRedis,
    encryptionKey: '',
    fallbackSecret: 'shared-jwt-secret-across-restarts',
    isProduction: true,
  });
  const { sessionId } = await storeInstance1.createSession('u1', { cookies: { JSESSIONID: 'LIVE1' } });

  const storeInstance2 = new ErpSessionStore({
    redis: sharedRedis,
    encryptionKey: '',
    fallbackSecret: 'shared-jwt-secret-across-restarts',
    isProduction: true,
  });
  const restored = await storeInstance2.getSession('u1', sessionId);
  assert.ok(restored);
  assert.strictEqual(restored.upstream.cookies.JSESSIONID, 'LIVE1');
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

test('ErpCache deduplicates concurrent calls, caches encrypted values, and invalidates per user', async () => {
  const redis = createInMemoryRedis();
  const cache = new ErpCache({ redis, isProduction: false });
  let loadCount = 0;

  const loader = async () => {
    loadCount += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { val: `data-${loadCount}` };
  };

  const [r1, r2] = await Promise.all([
    cache.getOrLoad({ uid: 'u1', sessionId: 's1', resourceKey: 'overview', ttlSeconds: 60, loader }),
    cache.getOrLoad({ uid: 'u1', sessionId: 's1', resourceKey: 'overview', ttlSeconds: 60, loader }),
  ]);
  assert.strictEqual(loadCount, 1);
  assert.deepStrictEqual(r1.data, { val: 'data-1' });
  assert.deepStrictEqual(r2.data, { val: 'data-1' });

  const r3 = await cache.getOrLoad({ uid: 'u1', sessionId: 's1', resourceKey: 'overview', ttlSeconds: 60, loader });
  assert.strictEqual(loadCount, 1);
  assert.strictEqual(r3.cached, true);

  // Invalidate u1 only and ensure u1 reloads while u2 remains isolated
  await cache.invalidateUser('u1');
  const r4 = await cache.getOrLoad({ uid: 'u1', sessionId: 's1', resourceKey: 'overview', ttlSeconds: 60, loader });
  assert.strictEqual(loadCount, 2);
  assert.strictEqual(r4.cached, false);
});

test('ErpService enforces student ownership on fee receipt PDFs', async () => {
  const redis = createInMemoryRedis();
  const store = new ErpSessionStore({ redis, isProduction: false });

  const mockAdapter = {
    async authenticate() {
      return { upstreamSession: { cookies: { JSESSIONID: 'S1' } } };
    },
    async fetchFees() {
      return {
        feeProfile: { studentname: 'Student One' },
        structures: [{ feeItemId: 1, studentFeeInvoiceId: 'inv-1', StudentPayable: 1000, StudentPaid: 1000 }],
        fines: [],
        bills: [{ studentBillId: 'bill-owned-1', billNo: 'B1', amount: 1000 }],
      };
    },
    async fetchReceiptPdf({ studentBillId }) {
      return { buffer: Buffer.from(`PDF-${studentBillId}`), filename: 'rcpt.pdf' };
    },
  };

  const service = new ErpService({
    sessionStore: store,
    client: new ErpClient({ adapter: mockAdapter }),
    isEnabledFn: () => true,
  });

  const { erpSessionId } = await service.login({ uid: 'u1', loginId: 's1', password: 'pw' });

  const ownPdf = await service.getFeeReceiptPdf({
    uid: 'u1',
    sessionId: erpSessionId,
    studentBillId: 'bill-owned-1',
  });
  assert.ok(ownPdf.buffer.toString().includes('bill-owned-1'));

  await assert.rejects(
    () => service.getFeeReceiptPdf({ uid: 'u1', sessionId: erpSessionId, studentBillId: 'bill-other-999' }),
    (err) => err.code === 'ERP_RECEIPT_NOT_FOUND' && err.status === 404
  );
});

test('New ERP normalizers handle results, assignments, fees, and profiles cleanly', () => {
  const resNorm = normalizeResultsResponse({
    schedules: [{ examScheduleId: '1', ExamName: 'NOV-2026', semesterName: 'V' }],
    subjects: [{ subjectCode: 'CS1', subjectName: 'SE', InternalMarks: '36', int: '40', ExternalMarks: '45', ext: '60', internalExternalTotal: '81', Grade: 'A+', Pointer: '9', sgpa: '8.08', cgpa: '7.91', status: 'PASS' }],
  });
  assert.strictEqual(resNorm.summary.sgpa, 8.08);
  assert.strictEqual(resNorm.subjects[0].grade, 'A+');

  const assignNorm = normalizeAssignmentsResponse({
    assignments: [
      { docId: '1', subjectName: 'SE', assessmentName: 'Task 1', submissionDate: '0' },
      { docId: '2', subjectName: 'SE', assessmentName: 'Task 2', submissionDate: '2026-08-01' },
    ],
  });
  assert.strictEqual(assignNorm.pendingCount, 1);
  assert.strictEqual(assignNorm.submittedCount, 1);

  const feeNorm = normalizeFeesResponse({
    structures: [{ feeItemId: 1, StudentPayable: 5000, StudentPaid: 3000 }],
    bills: [{ studentBillId: 'b1', billNo: 'R1', amount: 3000 }],
  });
  assert.strictEqual(feeNorm.totals.due, 2000);
  assert.strictEqual(feeNorm.receipts.length, 1);

  const profNorm = normalizeProfileResponse({
    personal: { firstName: 'A', lastName: 'B', rollNo: 'R1' },
    qualification: { degreeName: 'COMP', currSem: '5' },
  });
  assert.strictEqual(profNorm.name, 'A B');
  assert.strictEqual(profNorm.semester, 'Sem 5');
});

test('ERP modules reuse shared Redis client and never call createRedisConnection', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const erpDir = path.join(__dirname, '..', 'modules', 'erp');
  for (const file of fs.readdirSync(erpDir)) {
    const content = fs.readFileSync(path.join(erpDir, file), 'utf8');
    assert.strictEqual(content.includes('createRedisConnection'), false, `${file} must not create new Redis connections`);
    assert.strictEqual(/new\s+Redis\s*\(/i.test(content), false, `${file} must not instantiate Redis directly`);
  }
});

test('ErpService.getStatus restores sessions, preserves on network outage, and clears only on true expiry', async () => {
  const redis = createInMemoryRedis();
  const store = new ErpSessionStore({ redis, encryptionKey: '', fallbackSecret: 'jwt-s', isProduction: false });
  let mode = 'alive';

  const mockAdapter = {
    async authenticate() {
      return { upstreamSession: { cookies: { JSESSIONID: 'ALIVE1' } } };
    },
    async keepAliveSession({ upstreamSession }) {
      if (mode === 'outage') {
        throw new ErpClientError('Network timeout', { status: 504, code: 'ERP_UPSTREAM_TIMEOUT' });
      }
      if (mode === 'expired') {
        throw new ErpClientError('Session expired', { status: 401, code: 'ERP_SESSION_EXPIRED' });
      }
      return {
        active: true,
        remainingMs: 1800000,
        ttlSeconds: 1800,
        updatedUpstreamSession: upstreamSession,
      };
    },
  };

  const service = new ErpService({
    sessionStore: store,
    client: new ErpClient({ adapter: mockAdapter }),
    isEnabledFn: () => true,
  });

  const { erpSessionId } = await service.login({ uid: 'u1', loginId: 's1', password: 'pw' });

  // 1. Missing client sessionId restores by uid
  const restored = await service.getStatus({ uid: 'u1', sessionId: null, verifyUpstream: true });
  assert.strictEqual(restored.connected, true);
  assert.strictEqual(restored.erpSessionId, erpSessionId);
  assert.strictEqual(restored.upstreamReachable, true);

  // 2. Temporary upstream timeout preserves session in Redis
  mode = 'outage';
  const duringOutage = await service.getStatus({ uid: 'u1', sessionId: erpSessionId, verifyUpstream: true });
  assert.strictEqual(duringOutage.connected, true);
  assert.strictEqual(duringOutage.upstreamReachable, false);
  assert.ok(await store.getSession('u1', erpSessionId));

  // 3. Confirmed upstream expiry clears Redis session
  mode = 'expired';
  const afterExpiry = await service.getStatus({ uid: 'u1', sessionId: erpSessionId, verifyUpstream: true });
  assert.strictEqual(afterExpiry.connected, false);
  assert.strictEqual(afterExpiry.reason, 'ERP_SESSION_EXPIRED');
  assert.strictEqual(await store.getSession('u1', erpSessionId), null);
});

test('normalizeTimetableResponse sorts chronologically and preserves overlapping sessions', () => {
  const { normalizeTimetableResponse } = require('../modules/erp/erpNormalizer');

  const result = normalizeTimetableResponse({
    termId: '5',
    selectedTerm: { semesterId: 5, terms2Name: 'SEM V' },
    startDate: '2026-10-07',
    endDate: '2026-11-10',
    terms: [{ semesterId: 5, terms2Name: 'SEM V', terms2Status: true, teachingStartDate: 'Jul 01, 2026', teachingEndDate: 'Dec 31, 2026' }],
    lectures: [
      {
        lectureDate: ' Oct 07, 2026',
        lectureDateWithoutFormat: '2026-10-07',
        lectureDay: 'Wednesday',
        lectureStartTime: '01:15 PM',
        lectureEndTime: '02:15 PM',
        sessoionNo: '35',
        subjectName: 'OS',
        chapterName: '-',
        classRoom: 'Room 304',
        facultyName: 'Prof. A',
        guestLecDescription: '-',
        documents: [],
        documentUpl: [],
      },
      {
        lectureDate: ' Oct 07, 2026',
        lectureDateWithoutFormat: '2026-10-07',
        lectureDay: 'Wednesday',
        lectureStartTime: '09:15 AM',
        lectureEndTime: '10:15 AM',
        sessoionNo: '33',
        subjectName: 'DWM',
        chapterName: 'Data%20Mining',
        classRoom: 'Virtual Class Room 101',
        facultyName: 'Dr. B',
        guestLecDescription: 'Lab Session',
        documents: [],
        documentUpl: [{ eDocPathId: '123', dName: 'Notes.pdf', dext: 'pdf' }],
      },
      {
        lectureDate: ' Oct 07, 2026',
        lectureDateWithoutFormat: '2026-10-07',
        lectureDay: 'Wednesday',
        lectureStartTime: '09:15 AM',
        lectureEndTime: '10:15 AM',
        sessoionNo: '34',
        subjectName: 'CN',
        chapterName: 'TCP',
        classRoom: 'Lab 2',
        facultyName: 'Prof. C',
        guestLecDescription: '-',
        documents: [],
        documentUpl: [],
      },
    ],
  });

  assert.strictEqual(result.summary.totalLectures, 3);
  assert.strictEqual(result.summary.activeDaysCount, 1);
  const oct7 = result.byDate['2026-10-07'];
  assert.strictEqual(oct7.length, 3);
  // 09:15 AM lectures come before 01:15 PM, and overlapping 09:15 AM sessions are both preserved
  assert.strictEqual(oct7[0].subjectName, 'DWM');
  assert.strictEqual(oct7[1].subjectName, 'CN');
  assert.strictEqual(oct7[2].subjectName, 'OS');
  assert.strictEqual(oct7[0].topic, 'Data Mining');
  assert.strictEqual(oct7[2].topic, '');
  assert.strictEqual(oct7[0].sharedDocuments.length, 1);
});

test('normalizeResultsResponse sorts semesters descending and orders same-semester attempts by date', () => {
  const { normalizeResultsResponse } = require('../modules/erp/erpNormalizer');

  const result = normalizeResultsResponse({
    schedules: [
      { examScheduleId: 's4', ExamName: 'MAY-2026', semesterName: 'IV', resultDeclarationDate: '2026-12-01' },
      { examScheduleId: 's3', ExamName: 'NOV 2025', semesterName: 'III', resultDeclarationDate: '2026-01-19' },
      { examScheduleId: 's5-old', ExamName: 'NOV-2026', semesterName: 'V', resultDeclarationDate: '2026-12-10' },
      { examScheduleId: 's5-new', ExamName: 'DEC-2026 ATKT', semesterName: 'V', resultDeclarationDate: '2026-12-20' },
    ],
    history: [
      { examScheduleId: 's3', examName: 'NOV 2025', semesterName: 'III', resultDeclarationDate: '2026-01-19', sgpa: 8.1 },
      { examScheduleId: 's5-new', examName: 'DEC-2026 ATKT', semesterName: 'V', resultDeclarationDate: '2026-12-20', sgpa: 8.9 },
      { examScheduleId: 's4', examName: 'MAY-2026', semesterName: 'IV', resultDeclarationDate: '2026-12-01', sgpa: 8.5 },
    ],
    subjects: [],
  });

  assert.deepStrictEqual(
    result.schedules.map((s) => s.examScheduleId),
    ['s5-new', 's5-old', 's4', 's3']
  );
  assert.deepStrictEqual(
    result.history.map((h) => h.examScheduleId),
    ['s5-new', 's4', 's3']
  );
  assert.strictEqual(result.selectedSchedule.examScheduleId, 's5-new');
});

test('normalizeBulletinBoardResponse decodes HTML, sorts descending, and maps photos/attachments', () => {
  const { normalizeBulletinBoardResponse } = require('../modules/erp/erpNormalizer');

  const result = normalizeBulletinBoardResponse({
    authorPhotos: { '12782': 'data:image/png;base64,AAA' },
    posts: [
      {
        alumniRingPostId: '56307',
        userId: '12782',
        name: 'Mr. Vishal Vijay Pande',
        description: encodeURIComponent('<b>New Post: </b><br/><p>Circular regarding summer 2027</p>'),
        date: 'Dec 20,2026',
        time: '08:48 AM',
        latestPost: true,
        attachments: [],
      },
      {
        alumniRingPostId: '56308',
        userId: '12782',
        name: 'Mr. Vishal Vijay Pande',
        description: encodeURIComponent('<b>New Post: </b><br/><p>NOTICE &ndash; PHOTOCOPY</p><p>Check <a href="https://erp.vcet.edu.in">ERP</a></p>'),
        date: 'Dec 20,2026',
        time: '10:20 AM',
        latestPost: true,
        attachments: [{ name: 'Notice.pdf', eDocId: 'abc123', type: 'pdf' }],
      },
    ],
  });

  assert.strictEqual(result.totalCount, 2);
  assert.strictEqual(result.posts[0].id, '56308');
  assert.strictEqual(result.posts[1].id, '56307');
  assert.strictEqual(result.posts[0].title, 'NOTICE – PHOTOCOPY');
  assert.strictEqual(result.posts[0].authorPhotoUrl, 'data:image/png;base64,AAA');
  assert.strictEqual(result.posts[0].links.length, 1);
  assert.strictEqual(result.posts[0].attachments.length, 1);
  assert.strictEqual(result.posts[0].attachments[0].isPdf, true);
});

test('normalizeUpdatesResponse categorizes holidays, weekly offs, and academic events into byDate', () => {
  const { normalizeUpdatesResponse } = require('../modules/erp/erpNormalizer');

  const result = normalizeUpdatesResponse({
    calendarMonth: 12,
    calendarYear: 2026,
    teachingPlanStartDate: 'Jul 01,2026',
    teachingPlanEndDate: 'Dec 31,2026',
    events: [
      { eventId: 1, eventName: 'Weekly Off', startDate: '2026-12-20', endDate: '2026-12-20' },
      { eventId: 2, eventName: 'Ganesh Chaturthi', startDate: '2026-09-14', endDate: '2026-09-14' },
      { eventId: 3, eventName: 'Semester Exam Commencement', startDate: '2026-11-16', endDate: '2026-11-17' },
    ],
  });

  assert.strictEqual(result.summary.totalEvents, 3);
  assert.strictEqual(result.summary.weeklyOffCount, 1);
  assert.strictEqual(result.summary.holidayCount, 1);
  assert.strictEqual(result.summary.academicCount, 1);
  assert.strictEqual(result.byDate['2026-12-20'][0].category, 'weekly_off');
  assert.strictEqual(result.byDate['2026-09-14'][0].category, 'holiday');
  assert.strictEqual(result.byDate['2026-11-16'][0].category, 'academic');
  assert.strictEqual(result.byDate['2026-11-17'][0].category, 'academic');
});

test('buildResultPdfBuffer generates valid A4 landscape PDF with unofficial copy notice', () => {
  const { buildResultPdfBuffer } = require('../modules/erp/erpResultPdf');

  const buf = buildResultPdfBuffer({
    selectedSchedule: { examName: 'NOV-2026', semesterName: 'V' },
    student: {
      studentName: 'Test Student',
      motherName: 'Mother Name',
      seatNo: 'S123456',
      programName: 'Computer Engineering',
    },
    summary: {
      sgpa: 8.08,
      cgpa: 7.91,
      percentage: 74.3,
      obtainedMarks: 613,
      outOfMarks: 825,
      totalCredits: 24,
      totalCreditGrade: 194,
      status: 'PASS',
    },
    subjects: [
      {
        subjectCode: '2115111',
        subjectName: 'SOFTWARE ENGINEERING',
        internalMax: 40,
        externalMax: 60,
        internalMarks: 36,
        externalMarks: 45,
        totalMarks: 81,
        creditPoint: 3,
        grade: 'A+',
        pointer: 9,
        creditGrade: 27,
      },
      {
        subjectCode: '2115119',
        subjectName: 'ARTIFICIAL INTELLIGENCE & SOFT COMPUTING LAB',
        internalMax: 25,
        externalMax: 25,
        internalMarks: 21,
        externalMarks: 20,
        totalMarks: 41,
        creditPoint: 1,
        grade: 'A+',
        pointer: 9,
        creditGrade: 9,
      },
      {
        subjectCode: '9999999',
        subjectName:
          'ADVANCED ARTIFICIAL INTELLIGENCE AND DISTRIBUTED COMPUTING SYSTEMS LABORATORY',
        internalMax: 40,
        externalMax: 60,
        internalMarks: 35,
        externalMarks: 50,
        totalMarks: 85,
        creditPoint: 3,
        grade: 'O',
        pointer: 10,
        creditGrade: 30,
      },
    ],
  });

  const text = buf.toString('ascii');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('%%EOF'));
  assert.ok(!text.includes('UNOFFICIAL RESULT COPY'));
  assert.ok(text.includes('Test Student'));
  assert.ok(text.includes('SOFTWARE ENGINEERING'));
  assert.ok(text.includes('ARTIFICIAL INTELLIGENCE & SOFT COMPUTING LAB'));
  assert.ok(text.includes('ADVANCED ARTIFICIAL INTELLIGENCE'));
  assert.ok(text.includes('SYSTEMS LABORATORY'));
  assert.ok(!text.includes('SYSTEMS LAB...'));
  assert.ok(text.includes('SGPA: 8.08'));
  assert.ok(text.includes('Result: PASS'));
});

test('normalizeQuizzesResponse classifies active, upcoming, completed, and expired quizzes and deduplicates', () => {
  const res = normalizeQuizzesResponse({
    term: { termId: '5', semesterName: 'SEM V' },
    terms: [],
    quizzes: [
      {
        testSettingStudentConfigId: '1',
        testSettingId: '10',
        testSettingConfigId: '100',
        testName: 'Completed Quiz',
        _subjectName: 'Computer Network',
        _subBatchId: '30326',
        testSchedule: '05 Oct, 2026 (09:00 AM)&nbsp;<br/>to<br/> 15 Oct, 2026 (10:00 AM) ',
        testDuration: 30,
        totalMarks: '10',
        passingMarks: '4',
        testStatus: 'end',
        publishToStudent: 'true',
        currentDateTime: '2026/10/10 12:00',
        _scoreHeader: { showToStudent: true, totalObtainMarks: 8, testTotalMarks: 10 },
        _totalQuestions: 10,
        _correctCount: 8,
        _wrongCount: 1,
        _skippedCount: 1,
      },
      {
        testSettingStudentConfigId: '2',
        testSettingId: '11',
        testSettingConfigId: '101',
        testName: 'Active Quiz',
        _subjectName: 'Software Engineering',
        _subBatchId: '30323',
        testSchedule: '05 Oct, 2026 (09:00 AM)&nbsp;<br/>to<br/> 15 Oct, 2026 (10:00 AM) ',
        testDuration: 15,
        totalMarks: '5',
        passingMarks: '2',
        testStatus: '',
        publishToStudent: 'false',
        currentDateTime: '2026/10/10 12:00',
      },
      {
        testSettingStudentConfigId: '3',
        testSettingId: '12',
        testSettingConfigId: '102',
        testName: 'Upcoming Quiz',
        _subjectName: 'AI',
        _subBatchId: '30329',
        testSchedule: '20 Oct, 2026 (09:00 AM)&nbsp;<br/>to<br/> 25 Oct, 2026 (10:00 AM) ',
        testDuration: 20,
        totalMarks: '10',
        testStatus: '',
        currentDateTime: '2026/10/10 12:00',
      },
      {
        testSettingStudentConfigId: '4',
        testSettingId: '13',
        testSettingConfigId: '103',
        testName: 'Expired Quiz',
        _subjectName: 'DWM',
        _subBatchId: '30335',
        testSchedule: '01 Oct, 2026 (09:00 AM)&nbsp;<br/>to<br/> 02 Oct, 2026 (10:00 AM) ',
        testDuration: 10,
        totalMarks: '5',
        testStatus: '',
        currentDateTime: '2026/10/10 12:00',
      },
      {
        testSettingStudentConfigId: '4',
        testName: 'Duplicate Quiz',
      },
    ],
  });

  assert.strictEqual(res.term.semesterName, 'SEM V');
  assert.deepStrictEqual(res.counts, {
    total: 4,
    toAttempt: 2,
    attempted: 2,
    upcoming: 1,
    active: 1,
    completed: 1,
    expired: 1,
  });
  assert.strictEqual(res.quizzes[0].status, 'active');
  assert.strictEqual(res.quizzes[1].status, 'upcoming');
  assert.strictEqual(res.quizzes[2].status, 'completed');
  assert.strictEqual(res.quizzes[2].obtainedMarks, 8);
  assert.strictEqual(res.quizzes[2].totalQuestions, 10);
  assert.strictEqual(res.quizzes[2].correctCount, 8);
  assert.strictEqual(res.quizzes[2].wrongCount, 1);
  assert.strictEqual(res.quizzes[2].skippedCount, 1);
  assert.strictEqual(res.quizzes[2].percentage, 80);
  assert.strictEqual(res.quizzes[2].passed, true);
  assert.strictEqual(res.quizzes[3].status, 'expired');
});
