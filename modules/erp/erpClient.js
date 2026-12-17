/**
 * Read-only VCET ERP client interface.
 *
 * IMPORTANT: No guessed endpoints, fake login responses, or hardcoded attendance
 * data are permitted here. Concrete HTTP calls to `erp.vcet.edu.in` must only
 * be implemented once live portal inspection or official JUNO/VCET API
 * documentation confirms the exact authentication flow, session mechanism,
 * and attendance endpoints.
 */

class ErpClientError extends Error {
  constructor(message, { status = 503, code = 'ERP_UNAVAILABLE', scope = 'erp' } = {}) {
    super(message);
    this.name = 'ErpClientError';
    this.status = status;
    this.code = code;
    this.scope = scope;
  }
}

class ErpClient {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || process.env.ERP_BASE_URL || 'https://erp.vcet.edu.in';
    if (options.adapter !== undefined) {
      this.adapter = options.adapter;
    } else {
      const { VcetErpAdapter } = require('./vcetErpAdapter');
      this.adapter = new VcetErpAdapter({ fetchImpl: options.fetchImpl });
    }
  }

  _requireAdapter() {
    if (!this.adapter) {
      throw new ErpClientError(
        'VCET ERP integration adapter is not configured yet. Live ERP endpoint verification and institutional authorization are required.',
        { status: 503, code: 'ERP_CLIENT_NOT_CONFIGURED' }
      );
    }
    return this.adapter;
  }

  /**
   * Authenticates a VCET student against the official ERP portal.
   * Must never persist or log the submitted password.
   */
  async authenticate({ loginId, password }) {
    const adapter = this._requireAdapter();
    return adapter.authenticate({ baseUrl: this.baseUrl, loginId, password });
  }

  /**
   * Fetches read-only student profile & attendance using an existing ERP session.
   */
  async fetchAttendance({ upstreamSession, refresh = false }) {
    const adapter = this._requireAdapter();
    return adapter.fetchAttendance({ baseUrl: this.baseUrl, upstreamSession, refresh });
  }

  /**
   * Best-effort upstream ERP logout (read-only session termination).
   */
  async logoutUpstream({ upstreamSession }) {
    if (!this.adapter || typeof this.adapter.logoutUpstream !== 'function') {
      return;
    }
    return this.adapter.logoutUpstream({ baseUrl: this.baseUrl, upstreamSession });
  }
}

module.exports = {
  ErpClient,
  ErpClientError,
};
