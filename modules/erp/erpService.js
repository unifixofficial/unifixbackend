const { ErpClient, ErpClientError } = require('./erpClient');
const { ErpSessionStore } = require('./erpSessionStore');
const { ErpLinkStore } = require('./erpLinkStore');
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
  normalizeTimetableResponse,
  normalizeBulletinBoardResponse,
  normalizeQuizzesResponse,
} = require('./erpNormalizer');
const { buildResultPdfBuffer } = require('./erpResultPdf');

/**
 * Modular, read-only ERP service coordinating feature flags, isolated session
 * lifecycle, request deduplication/caching, upstream retrieval, and normalization.
 */
class ErpService {
  constructor(options = {}) {
    this.client = options.client || new ErpClient();
    this.sessionStore = options.sessionStore || new ErpSessionStore();
    this.linkStore =
      options.linkStore ||
      new ErpLinkStore({
        encryptionKey: this.sessionStore.explicitKey,
        fallbackSecret: this.sessionStore.fallbackSecret,
        isProduction: this.sessionStore.isProduction,
      });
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
    this._keepAliveInFlight = new Map();
    this._restoreInFlight = new Map();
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

    let effectiveSessionId =
      sessionId || (await this.sessionStore.getActiveSessionIdForUser(uid));

    let record = effectiveSessionId
      ? await this.sessionStore.getSession(uid, effectiveSessionId)
      : null;

    if (!effectiveSessionId || !record) {
      const linkSummary = await this.linkStore.getLinkSummary(uid);
      if (linkSummary?.status === 'connected') {
        const restored = await this.restoreSession({ uid });
        effectiveSessionId = restored.erpSessionId;
        record = await this.sessionStore.getSession(uid, effectiveSessionId);
      } else if (linkSummary && (linkSummary.status === 'expired' || linkSummary.status === 'revoked')) {
        throw new ErpClientError(
          'Your VCET ERP credentials expired or were revoked. Please sign in to ERP again.',
          { status: 401, code: 'ERP_CREDENTIALS_CHANGED' }
        );
      }
    }

    if (!effectiveSessionId || !record) {
      throw new ErpClientError('Your VCET ERP session is missing or has expired. Please sign in to ERP again.', {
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

    const linkSummary = await this.linkStore.getLinkSummary(uid);

    if (!activeId || !record) {
      if (linkSummary?.status === 'connected') {
        if (verifyUpstream) {
          try {
            const restored = await this.restoreSession({ uid });
            return {
              enabled: true,
              connected: true,
              linked: true,
              erpLoginId: linkSummary.erpLoginId,
              linkStatus: 'connected',
              upstreamReachable: true,
              erpSessionId: restored.erpSessionId,
              autoRenewed: true,
              reason: null,
            };
          } catch (err) {
            if (err?.code === 'ERP_CREDENTIALS_CHANGED') {
              return {
                enabled: true,
                connected: false,
                linked: true,
                erpLoginId: linkSummary.erpLoginId,
                linkStatus: 'expired',
                reason: 'ERP_CREDENTIALS_CHANGED',
              };
            }
            return {
              enabled: true,
              connected: false,
              linked: true,
              erpLoginId: linkSummary.erpLoginId,
              linkStatus: 'connected',
              upstreamReachable: false,
              reason: err?.code || 'ERP_UPSTREAM_UNAVAILABLE',
            };
          }
        }
        return {
          enabled: true,
          connected: false,
          linked: true,
          erpLoginId: linkSummary.erpLoginId,
          linkStatus: 'connected',
          reason: 'ERP_SESSION_RESTORE_AVAILABLE',
        };
      }

      if (linkSummary && (linkSummary.status === 'expired' || linkSummary.status === 'revoked')) {
        return {
          enabled: true,
          connected: false,
          linked: true,
          erpLoginId: linkSummary.erpLoginId,
          linkStatus: linkSummary.status,
          reason: 'ERP_CREDENTIALS_CHANGED',
        };
      }

      return {
        enabled: true,
        connected: false,
        linked: false,
        linkStatus: null,
        reason: 'ERP_SESSION_REQUIRED',
      };
    }

    if (!verifyUpstream) {
      return {
        enabled: true,
        connected: true,
        linked: Boolean(linkSummary),
        erpLoginId: linkSummary?.erpLoginId ?? null,
        linkStatus: linkSummary?.status ?? 'connected',
        erpSessionId: activeId,
        reason: null,
      };
    }

    const keepAliveKey = `${uid}:${activeId}`;
    try {
      let pendingKeepAlive = this._keepAliveInFlight.get(keepAliveKey);
      if (!pendingKeepAlive) {
        pendingKeepAlive = (async () => {
          const keepAlive = await this.client.keepAliveSession({ upstreamSession: record.upstream });
          await this.sessionStore.touchSession(
            uid,
            activeId,
            keepAlive.updatedUpstreamSession || record.upstream,
            keepAlive.ttlSeconds,
            record
          );
          return keepAlive;
        })().finally(() => {
          this._keepAliveInFlight.delete(keepAliveKey);
        });
        this._keepAliveInFlight.set(keepAliveKey, pendingKeepAlive);
      }
      const keepAlive = await pendingKeepAlive;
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

    await this.linkStore.upsertLink({
      userId: uid,
      erpLoginId: loginId,
      password,
      upstreamSession: authResult.upstreamSession,
      sessionExpiresAt: expiresAt,
    });

    return {
      erpSessionId: sessionId,
      expiresAt,
      studentHint: authResult.studentHint || null,
      linked: true,
      erpLoginId: String(loginId).trim(),
    };
  }

  async restoreSession({ uid }) {
    this._assertEnabled();

    const existingPromise = this._restoreInFlight.get(uid);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      const existingId = await this.sessionStore.getActiveSessionIdForUser(uid);
      if (existingId) {
        const existingRecord = await this.sessionStore.getSession(uid, existingId);
        if (existingRecord) {
          const summary = await this.linkStore.getLinkSummary(uid);
          return {
            restored: true,
            erpSessionId: existingId,
            expiresAt: existingRecord.expiresAt || null,
            linked: Boolean(summary),
            erpLoginId: summary?.erpLoginId ?? null,
          };
        }
      }

      const link = await this.linkStore.getLinkWithSecrets(uid);
      if (!link) {
        throw new ErpClientError(
          'No linked VCET ERP account found. Please sign in to ERP.',
          { status: 401, code: 'ERP_NOT_LINKED' }
        );
      }

      if (link.status === 'revoked' || link.status === 'expired') {
        throw new ErpClientError(
          'Your VCET ERP credentials expired or were revoked. Please sign in again.',
          { status: 401, code: 'ERP_CREDENTIALS_CHANGED' }
        );
      }

      const { loginId, password, upstreamSession: savedUpstream } = link.secrets || {};
      if (!loginId || !password) {
        await this.linkStore.markStatus(uid, 'expired');
        throw new ErpClientError(
          'Stored ERP link is incomplete. Please sign in to ERP again.',
          { status: 401, code: 'ERP_CREDENTIALS_CHANGED' }
        );
      }

      let nextUpstream = null;
      if (savedUpstream) {
        try {
          const keepAlive = await this.client.keepAliveSession({
            upstreamSession: savedUpstream,
          });
          nextUpstream = keepAlive.updatedUpstreamSession || savedUpstream;
        } catch (err) {
          if (err?.code !== 'ERP_SESSION_EXPIRED') {
            throw err;
          }
        }
      }

      if (!nextUpstream) {
        try {
          const authResult = await this.client.authenticate({ loginId, password });
          if (!authResult || !authResult.upstreamSession) {
            throw new ErpClientError('Failed to restore VCET ERP session.', {
              status: 502,
              code: 'ERP_UPSTREAM_INVALID_RESPONSE',
            });
          }
          nextUpstream = authResult.upstreamSession;
        } catch (err) {
          if (
            err?.code === 'ERP_INVALID_CREDENTIALS' ||
            err?.code === 'ERP_STUDENT_ACCOUNT_REQUIRED'
          ) {
            await this.linkStore.markStatus(uid, 'expired');
            await this.cache.invalidateUser(uid);
            throw new ErpClientError(
              'Your VCET ERP password appears to have changed. Please sign in again.',
              { status: 401, code: 'ERP_CREDENTIALS_CHANGED' }
            );
          }
          throw err;
        }
      }

      const { sessionId, expiresAt } = await this.sessionStore.createSession(
        uid,
        nextUpstream
      );
      await this.linkStore.updateRestoredSession(uid, nextUpstream, expiresAt);

      return {
        restored: true,
        erpSessionId: sessionId,
        expiresAt,
        linked: true,
        erpLoginId: link.erpLoginId,
      };
    })().finally(() => {
      this._restoreInFlight.delete(uid);
    });

    this._restoreInFlight.set(uid, promise);
    return promise;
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
      resourceKey: 'overview_v2',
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
      ttlSeconds: 1800,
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
      resourceKey: `results:v3:${examScheduleId || 'latest'}`,
      ttlSeconds: examScheduleId ? 1800 : 600,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchResults({ upstreamSession, examScheduleId }),
      normalizer: (raw) => normalizeResultsResponse(raw),
    });
  }

  async getResultPdf({ uid, sessionId, examScheduleId }) {
    const result = await this.getResults({ uid, sessionId, examScheduleId });
    if (!result?.selectedSchedule || result.isHeld || !Array.isArray(result.subjects) || result.subjects.length === 0) {
      throw new ErpClientError('Result PDF is not available for this examination yet.', {
        status: 404,
        code: 'ERP_RESULT_PDF_UNAVAILABLE',
      });
    }
    const buffer = buildResultPdfBuffer(result);
    const safeExam = String(result.selectedSchedule.examName || 'Result').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeSem = String(result.selectedSchedule.semesterName || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `VCET_Result_${safeExam}${safeSem ? `_Sem_${safeSem}` : ''}.pdf`;
    return { buffer, filename };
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

  async getFeeReceiptPdf({ uid, sessionId, studentBillId, billNo }) {
    const { effectiveSessionId, record } = await this._requireSession(uid, sessionId);

    // Ensure the requested receipt belongs to this authenticated student's own fee bills.
    // JUNO encrypts studentBillId per upstream JSESSIONID, so if session renewed or client
    // holds a cached ID, resolve the current session's studentBillId by billNo.
    let fees = await this.getFees({ uid, sessionId: effectiveSessionId });
    let matched = fees.receipts.find((r) => r.studentBillId === String(studentBillId));
    if (!matched && billNo) {
      fees = await this.getFees({ uid, sessionId: effectiveSessionId, refresh: true });
      matched = fees.receipts.find((r) => r.billNo === String(billNo));
    }
    if (!matched) {
      throw new ErpClientError('Fee receipt not found for your account.', {
        status: 404,
        code: 'ERP_RECEIPT_NOT_FOUND',
      });
    }

    try {
      const result = await this.client.fetchReceiptPdf({
        upstreamSession: record.upstream,
        studentBillId: matched.studentBillId,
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

  async getUpdates({ uid, sessionId, month, year, refresh = false }) {
    const now = new Date();
    const m = month || now.getMonth() + 1;
    const y = year || now.getFullYear();
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `calendar_v3:${y}-${m}`,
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

  async getTimetable({ uid, sessionId, termId, startDate, endDate, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `timetable_v2:${termId || 'active'}:${startDate || 'term'}:${endDate || 'term'}`,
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
      resourceKey: `bulletin_v2:${safeLimit}:${safeOffset}`,
      ttlSeconds: 180,
      refresh,
      fetcher: (upstreamSession) =>
        this.client.fetchBulletinBoard({ upstreamSession, limit: safeLimit, offset: safeOffset }),
      normalizer: (raw) => normalizeBulletinBoardResponse(raw),
    });
  }

  async getQuizzes({ uid, sessionId, termId, refresh = false }) {
    return this._executeWithSession({
      uid,
      sessionId,
      resourceKey: `quizzes_v2:${termId || 'all'}`,
      ttlSeconds: 300,
      refresh,
      fetcher: (upstreamSession) => this.client.fetchQuizzes({ upstreamSession, termId }),
      normalizer: (raw) => normalizeQuizzesResponse(raw),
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

    await this.linkStore.deleteLink(uid);

    return { loggedOut: true, unlinked: true };
  }
}

module.exports = { ErpService };
