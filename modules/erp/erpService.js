const { ErpClient, ErpClientError } = require('./erpClient');
const { ErpSessionStore } = require('./erpSessionStore');
const { normalizeAttendanceResponse } = require('./erpNormalizer');

/**
 * Modular, read-only ERP service coordinating feature flags, isolated session
 * lifecycle, upstream authentication, and attendance normalization.
 * Designed to support future read-only modules (results, fees, timetable, profile).
 */
class ErpService {
  constructor(options = {}) {
    this.client = options.client || new ErpClient();
    this.sessionStore = options.sessionStore || new ErpSessionStore();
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

  async getStatus({ uid, sessionId }) {
    const enabled = this.isEnabled();
    if (!enabled) {
      return {
        enabled: false,
        connected: false,
        reason: 'ERP_INTEGRATION_DISABLED',
      };
    }

    const activeId = sessionId
      ? (await this.sessionStore.getSession(uid, sessionId))
        ? sessionId
        : null
      : await this.sessionStore.getActiveSessionIdForUser(uid);

    return {
      enabled: true,
      connected: Boolean(activeId),
      reason: activeId ? null : 'ERP_SESSION_REQUIRED',
    };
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

    try {
      const raw = await this.client.fetchAttendance({
        upstreamSession: record.upstream,
        refresh,
      });

      const nextUpstream =
        raw?.updatedUpstreamSession !== undefined
          ? raw.updatedUpstreamSession
          : record.upstream;

      await this.sessionStore.touchSession(uid, effectiveSessionId, nextUpstream);

      return normalizeAttendanceResponse(raw);
    } catch (err) {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        await this.sessionStore.deleteSession(uid, effectiveSessionId);
      }
      throw err;
    }
  }

  async logout({ uid, sessionId }) {
    const effectiveSessionId =
      sessionId || (await this.sessionStore.getActiveSessionIdForUser(uid));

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
