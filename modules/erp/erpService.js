const { ErpClient, ErpClientError } = require('./erpClient');
const { ErpSessionStore } = require('./erpSessionStore');
const { ErpCache } = require('./erpCache');
const {
  normalizeAttendanceResponse,
  normalizeSubjectAttendanceLogsResponse,
  normalizeTermsResponse,
  normalizeSubjectsResponse,
  normalizeSyllabusResponse,
  normalizeResultsResponse,
  normalizeAssignmentsResponse,
  normalizeFeesResponse,
  normalizeTransactionsResponse,
  normalizeUpdatesResponse,
  normalizeProfileResponse,
  normalizeOverviewResponse,
  normalizeDocumentsResponse,
  normalizeHallTicketsResponse,
  normalizeTimetableResponse,
  normalizeBulletinBoardResponse,
} = require('./erpNormalizer');

/**
 * Modular, read-only ERP service coordinating feature flags, isolated session
 * lifecycle, request deduplication/caching, upstream retrieval, and normalization.
 */
class ErpService {
  constructor(options = {}) {
    this.client = options.client || new ErpClient();
    this.sessionStore = options.sessionStore || new ErpSessionStore();
    this.cache =
      options.cache ||
      new ErpCache({
        redis: this.sessionStore.redis,
        encryptionKey: this.sessionStore.explicitKey,
        fallbackSecret: this.sessionStore.fallbackSecret,
        isProduction: this.sessionStore.isProduction,
      });
    this.isEnabledFn =
      options.isEnabledFn || (() => process.env.ERP_INTEGRATION_ENABLED === 'true');
  }

  isEnabled() {
    return Boolean(this.isEnabledFn());
  }

  _assertEnabled() {
    if (!this.isEnabled()) {
      throw new ErpClientError(
        'VCET ERP integration is disabled until official endpoint verification and authorization are completed.',
        { status: 503, code: 'ERP_INTEGRATION_DISABLED' }
      );
    }
  }

  async _requireSession(uid, sessionId) {
    this._assertEnabled();

    const effectiveSessionId =
      sessionId || (await this.sessionStore.getActiveSessionIdForUser(uid));

    if (!effectiveSessionId) {
      throw new ErpClientError('Your VCET ERP session is missing or has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }

    const record = await this.sessionStore.getSession(uid, effectiveSessionId);
    if (!record) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }

    return { effectiveSessionId, record };
  }

  async _executeWithSession({ uid, sessionId, resourceKey, ttlSeconds = 300, refresh = false, fetcher, normalizer }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    const { data } = await this.cache.getOrLoad({
      uid,
      sessionId: effectiveSessionId,
      resourceKey,
      ttlSeconds,
      refresh,
      loader: async () => {
        try {
          const raw = await fetcher(record.upstream);
          const nextUpstream =
            raw?.updatedUpstreamSession !== undefined
              ? raw.updatedUpstreamSession
              : record.upstream;
          await this.sessionStore.touchSession(
            uid,
            effectiveSessionId,
            nextUpstream,
            undefined,
            record
          );
          return normalizer(raw);
        } catch (err) {
          if (err?.code === 'ERP_SESSION_EXPIRED') {
            await this.sessionStore.deleteSession(uid, effectiveSessionId);
            await this.cache.invalidateUser(uid);
          }
          throw err;
        }
      },
    });

    return data;
  }

  async getStatus({ uid, sessionId, verifyUpstream = false }) {
    const enabled = this.isEnabled();
    if (!enabled) {
      return {
        enabled: false,
        connected: false,
        reason: 'ERP_INTEGRATION_DISABLED',
      };
    }

    let activeId = null;
    let record = null;
    if (sessionId) {
      record = await this.sessionStore.getSession(uid, sessionId);
      if (record) activeId = sessionId;
    }
    if (!activeId) {
      const recoveredId = await this.sessionStore.getActiveSessionIdForUser(uid);
      if (recoveredId) {
        record = await this.sessionStore.getSession(uid, recoveredId);
        if (record) activeId = recoveredId;
      }
    }

    if (!activeId || !record) {
      return {
        enabled: true,
        connected: false,
        reason: 'ERP_SESSION_REQUIRED',
      };
    }

    if (!verifyUpstream) {
      return {
        enabled: true,
        connected: true,
        erpSessionId: activeId,
        reason: null,
      };
    }

    try {
      const keepAlive = await this.client.keepAliveSession({ upstreamSession: record.upstream });
      await this.sessionStore.touchSession(
        uid,
        activeId,
        keepAlive.updatedUpstreamSession || record.upstream,
        keepAlive.ttlSeconds,
        record
      );
      return {
        enabled: true,
        connected: true,
        upstreamReachable: true,
        erpSessionId: activeId,
        remainingMs: keepAlive.remainingMs,
        reason: null,
      };
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, activeId);
        await this.cache.invalidateUser(uid);
        return {
          enabled: true,
          connected: false,
          upstreamReachable: true,
          reason: 'ERP_SESSION_EXPIRED',
        };
      }

      // Temporary network/upstream outage must NOT destroy a valid stored session.
      return {
        enabled: true,
        connected: true,
        upstreamReachable: false,
        erpSessionId: activeId,
        reason: err?.code || 'ERP_UPSTREAM_UNAVAILABLE',
      };
    }
  }

  async login({ uid, loginId, password }) {
    this._assertEnabled();

    const authResult = await this.client.authenticate({ loginId, password });
    if (!authResult || !authResult.upstreamSession) {
      throw new ErpClientError('Failed to establish VCET ERP session.', {
        status: 502,
        code: 'ERP_UPSTREAM_INVALID_RESPONSE',
      });
    }

    await this.cache.invalidateUser(uid);
    const { sessionId, expiresAt } = await this.sessionStore.createSession(
      uid,
      authResult.upstreamSession
    );

    return {
      erpSessionId: sessionId,
      expiresAt,
      studentHint: authResult.studentHint || null,
    };
  }

  async getAttendance({ uid, sessionId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: 'attendance',
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchAttendance({ upstreamSession, refresh }),
      normalizer: (raw) => normalizeAttendanceResponse(raw),
    });
  }

  async getSubjectAttendanceLogs({ uid, sessionId, subjectCode, termId, refresh = false }) {
    const normalizedCode = String(subjectCode || '').trim().toUpperCase();
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `attendance_logs:${termId || 'current'}:${normalizedCode}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchSubjectAttendanceLogs({
          upstreamSession,
          subjectCode: normalizedCode,
          termId,
        }),
      normalizer: (raw) => normalizeSubjectAttendanceLogsResponse(raw),
    });
  }

  async getOverview({ uid, sessionId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: 'overview',
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchOverview({ upstreamSession }),
      normalizer: (raw) => normalizeOverviewResponse(raw),
    });
  }

  async getTerms({ uid, sessionId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: 'terms',
      ttlSeconds: 900,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchTerms({ upstreamSession }),
      normalizer: (raw) => ({ terms: normalizeTermsResponse(raw?.terms) }),
    });
  }

  async getSubjects({ uid, sessionId, termId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `subjects:${termId || 'current'}`,
      ttlSeconds: 600,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchSubjects({ upstreamSession, termId }),
      normalizer: (raw) =>
        normalizeSubjectsResponse({
          ...raw,
          terms: normalizeTermsResponse(raw?.terms),
        }),
    });
  }

  async getSyllabus({ uid, sessionId, subjectId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `syllabus:${subjectId}`,
      ttlSeconds: 1800,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchSyllabus({ upstreamSession, subjectId }),
      normalizer: (raw) => normalizeSyllabusResponse(raw),
    });
  }

  async getResults({ uid, sessionId, examScheduleId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `results:v2:${examScheduleId || 'latest'}`,
      ttlSeconds: 600,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchResults({ upstreamSession, examScheduleId }),
      normalizer: (raw) => normalizeResultsResponse(raw),
    });
  }

  async getAssignments({ uid, sessionId, termId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `assignments:${termId || 'current'}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchAssignments({ upstreamSession, termId }),
      normalizer: (raw) =>
        normalizeAssignmentsResponse({
          ...raw,
          terms: normalizeTermsResponse(raw?.terms),
        }),
    });
  }

  async getFees({ uid, sessionId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: 'fees',
      ttlSeconds: 600,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchFees({ upstreamSession }),
      normalizer: (raw) => normalizeFeesResponse(raw),
    });
  }

  async getTransactions({ uid, sessionId, fromDate, toDate, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `transactions:${fromDate || 'all'}:${toDate || 'now'}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchTransactions({ upstreamSession, fromDate, toDate }),
      normalizer: (raw) => normalizeTransactionsResponse(raw?.transactions),
    });
  }

  async getFeeReceiptPdf({ uid, sessionId, studentBillId }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    // Ensure the requested studentBillId belongs to this authenticated student's own fee bills.
    const fees = await this.getFees({ uid, sessionId: effectiveSessionId });
    const ownsBill = fees.receipts.some((r) => r.studentBillId === String(studentBillId));
    if (!ownsBill) {
      throw new ErpClientError('Fee receipt not found for your account.', {
        status: 404,
        code: 'ERP_RECEIPT_NOT_FOUND',
      });
    }

    try {
      const result = await this.client.fetchReceiptPdf({
        upstreamSession: record.upstream,
        studentBillId,
      });
      await this.sessionStore.touchSession(
        uid,
        effectiveSessionId,
        result.updatedUpstreamSession || record.upstream
      );
      return { buffer: result.buffer, filename: result.filename };
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, effectiveSessionId);
        await this.cache.invalidateUser(uid);
      }
      throw err;
    }
  }

  async getTimetable({ uid, sessionId, termId, startDate, endDate, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `timetable:${termId || 'active'}:${startDate || 'term'}:${endDate || 'term'}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchTimetable({ upstreamSession, termId, startDate, endDate }),
      normalizer: (raw) => normalizeTimetableResponse(raw),
    });
  }

  async getBulletinBoard({ uid, sessionId, limit = 30, offset = 0, refresh = false }) {
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `bulletin:${safeLimit}:${safeOffset}`,
      ttlSeconds: 180,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchBulletinBoard({ upstreamSession, limit: safeLimit, offset: safeOffset }),
      normalizer: (raw) => normalizeBulletinBoardResponse(raw),
    });
  }

  async getBulletinAttachment({ uid, sessionId, id, name }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    // Enforce student-specific ownership: verify attachment exists in student's own bulletin posts.
    const bulletin = await this.getBulletinBoard({ uid, sessionId: effectiveSessionId, limit: 50, offset: 0 });
    const ownsAttachment = bulletin.posts.some((post) =>
      post.attachments.some((att) => att.downloadable && att.id === String(id))
    );
    if (!ownsAttachment) {
      throw new ErpClientError('Bulletin attachment not found for your account.', {
        status: 404,
        code: 'ERP_DOCUMENT_NOT_FOUND',
      });
    }

    try {
      const result = await this.client.fetchBulletinAttachment({
        upstreamSession: record.upstream,
        id,
        name,
      });
      await this.sessionStore.touchSession(
        uid,
        effectiveSessionId,
        result.updatedUpstreamSession || record.upstream
      );
      return {
        buffer: result.buffer,
        contentType: result.contentType,
        filename: result.filename,
      };
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, effectiveSessionId);
        await this.cache.invalidateUser(uid);
      }
      throw err;
    }
  }

  async getUpdates({ uid, sessionId, month, year, refresh = false }) {
    const now = new Date();
    const m = month || now.getMonth() + 1;
    const y = year || now.getFullYear();
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `updates:${y}-${m}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchUpdates({ upstreamSession, month: m, year: y }),
      normalizer: (raw) => normalizeUpdatesResponse(raw),
    });
  }

  async getProfile({ uid, sessionId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: 'profile',
      ttlSeconds: 900,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchFullProfile({ upstreamSession }),
      normalizer: (raw) => normalizeProfileResponse(raw),
    });
  }

  async getProfilePhoto({ uid, sessionId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: 'profile_photo_v2',
      ttlSeconds: 21600,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchProfilePhoto({ upstreamSession }),
      normalizer: (raw) => ({
        hasPhoto: Boolean(raw?.hasPhoto && raw?.photoDataUrl),
        photoDataUrl: raw?.hasPhoto && raw?.photoDataUrl ? raw.photoDataUrl : null,
        mimeType: raw?.mimeType || null,
      }),
    });
  }

  async getDocuments({ uid, sessionId, categoryId = '0', refresh = false }) {
    const safeCat = String(categoryId || '0');
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `documents:${safeCat}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchDocuments({ upstreamSession, categoryId: safeCat }),
      normalizer: (raw) => normalizeDocumentsResponse(raw),
    });
  }

  async getDocumentFile({ uid, sessionId, source, id, type, name }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    // Enforce student-specific ownership: verify the document exists in this student's own listing.
    const docsData = await this.getDocuments({ uid, sessionId: effectiveSessionId });
    const ownsDocument = docsData.documents.some(
      (d) => d.downloadable && d.downloadParams && d.downloadParams.id === String(id) && d.downloadParams.source === source
    );
    if (!ownsDocument) {
      throw new ErpClientError('Document not found for your account.', {
        status: 404,
        code: 'ERP_DOCUMENT_NOT_FOUND',
      });
    }

    try {
      const result = await this.client.fetchDocumentFile({
        upstreamSession: record.upstream,
        source,
        docId: id,
        type,
        name,
      });
      await this.sessionStore.touchSession(
        uid,
        effectiveSessionId,
        result.updatedUpstreamSession || record.upstream
      );
      return {
        buffer: result.buffer,
        contentType: result.contentType,
        filename: result.filename,
      };
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, effectiveSessionId);
        await this.cache.invalidateUser(uid);
      }
      throw err;
    }
  }

  async getHallTickets({ uid, sessionId, examScheduleId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `hall_tickets:${examScheduleId || 'default'}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchHallTickets({ upstreamSession, examScheduleId }),
      normalizer: (raw) => normalizeHallTicketsResponse(raw),
    });
  }

  async getHallTicketPdf({
    uid,
    sessionId,
    examScheduleId,
    examScheduleSyllabusId,
    semesterId,
    isHandicapExam = false,
  }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    // Enforce student-specific ownership against the student's own exam schedules.
    const hallTicketData = await this.getHallTickets({
      uid,
      sessionId: effectiveSessionId,
      examScheduleId,
    });
    const ownsSchedule = hallTicketData.schedules.some(
      (s) => s.examScheduleId === String(examScheduleId) && s.semesterId === String(semesterId)
    );
    if (!ownsSchedule) {
      throw new ErpClientError('Hall ticket schedule not found for your account.', {
        status: 404,
        code: 'ERP_HALL_TICKET_NOT_FOUND',
      });
    }

    try {
      const result = await this.client.fetchHallTicketPdf({
        upstreamSession: record.upstream,
        examScheduleId,
        examScheduleSyllabusId,
        semesterId,
        isHandicapExam,
      });
      await this.sessionStore.touchSession(
        uid,
        effectiveSessionId,
        result.updatedUpstreamSession || record.upstream
      );
      return { buffer: result.buffer, filename: result.filename };
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, effectiveSessionId);
        await this.cache.invalidateUser(uid);
      }
      throw err;
    }
  }

  async getTimetable({ uid, sessionId, termId, startDate, endDate, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `timetable:${termId || 'active'}:${startDate || 'term'}:${endDate || 'term'}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchTimetable({ upstreamSession, termId, startDate, endDate }),
      normalizer: (raw) => normalizeTimetableResponse(raw),
    });
  }

  async getBulletinBoard({ uid, sessionId, limit = 30, offset = 0, refresh = false }) {
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `bulletin:${safeLimit}:${safeOffset}`,
      ttlSeconds: 180,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchBulletinBoard({ upstreamSession, limit: safeLimit, offset: safeOffset }),
      normalizer: (raw) => normalizeBulletinBoardResponse(raw),
    });
  }

  async getBulletinAttachment({ uid, sessionId, id, name }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    // Enforce student-specific ownership: verify attachment exists in student's own bulletin posts.
    const bulletin = await this.getBulletinBoard({ uid, sessionId: effectiveSessionId, limit: 50, offset: 0 });
    const ownsAttachment = bulletin.posts.some((post) =>
      post.attachments.some((att) => att.downloadable && att.id === String(id))
    );
    if (!ownsAttachment) {
      throw new ErpClientError('Bulletin attachment not found for your account.', {
        status: 404,
        code: 'ERP_DOCUMENT_NOT_FOUND',
      });
    }

    try {
      const result = await this.client.fetchBulletinAttachment({
        upstreamSession: record.upstream,
        id,
        name,
      });
      await this.sessionStore.touchSession(
        uid,
        effectiveSessionId,
        result.updatedUpstreamSession || record.upstream
      );
      return {
        buffer: result.buffer,
        contentType: result.contentType,
        filename: result.filename,
      };
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, effectiveSessionId);
        await this.cache.invalidateUser(uid);
      }
      throw err;
    }
  }

  async logout({ uid, sessionId }) {
    const effectiveSessionId =
      sessionId || (await this.sessionStore.getActiveSessionIdForUser(uid));

    await this.cache.invalidateUser(uid);

    if (effectiveSessionId) {
      const record = await this.sessionStore.getSession(uid, effectiveSessionId);
      if (record) {
        try {
          await this.client.logoutUpstream({ upstreamSession: record.upstream });
        } catch {
          // Best-effort upstream termination; local Redis session is always cleared.
        }
      }
      await this.sessionStore.deleteSession(uid, effectiveSessionId);
    }

    return { loggedOut: true };
  }
}

module.exports = { ErpService };
