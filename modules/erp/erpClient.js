/**
 * Read-only VCET ERP client interface.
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

  async authenticate({ loginId, password }) {
    return this._requireAdapter().authenticate({ baseUrl: this.baseUrl, loginId, password });
  }

  async fetchAttendance({ upstreamSession, refresh = false }) {
    return this._requireAdapter().fetchAttendance({ baseUrl: this.baseUrl, upstreamSession, refresh });
  }

  async fetchSubjectAttendanceLogs({ upstreamSession, subjectCode, termId }) {
    return this._requireAdapter().fetchSubjectAttendanceLogs({
      baseUrl: this.baseUrl,
      upstreamSession,
      subjectCode,
      termId,
    });
  }

  async fetchOverview({ upstreamSession }) {
    return this._requireAdapter().fetchOverview({ baseUrl: this.baseUrl, upstreamSession });
  }

  async fetchTerms({ upstreamSession }) {
    return this._requireAdapter().fetchTerms({ baseUrl: this.baseUrl, upstreamSession });
  }

  async fetchSubjects({ upstreamSession, termId }) {
    return this._requireAdapter().fetchSubjects({ baseUrl: this.baseUrl, upstreamSession, termId });
  }

  async fetchSyllabus({ upstreamSession, subjectId }) {
    return this._requireAdapter().fetchSyllabus({ baseUrl: this.baseUrl, upstreamSession, subjectId });
  }

  async fetchResults({ upstreamSession, examScheduleId }) {
    return this._requireAdapter().fetchResults({ baseUrl: this.baseUrl, upstreamSession, examScheduleId });
  }

  async fetchAssignments({ upstreamSession, termId }) {
    return this._requireAdapter().fetchAssignments({ baseUrl: this.baseUrl, upstreamSession, termId });
  }

  async fetchFees({ upstreamSession }) {
    return this._requireAdapter().fetchFees({ baseUrl: this.baseUrl, upstreamSession });
  }

  async fetchTransactions({ upstreamSession, fromDate, toDate }) {
    return this._requireAdapter().fetchTransactions({ baseUrl: this.baseUrl, upstreamSession, fromDate, toDate });
  }

  async fetchReceiptPdf({ upstreamSession, studentBillId }) {
    return this._requireAdapter().fetchReceiptPdf({ baseUrl: this.baseUrl, upstreamSession, studentBillId });
  }

  async fetchUpdates({ upstreamSession, month, year }) {
    return this._requireAdapter().fetchUpdates({ baseUrl: this.baseUrl, upstreamSession, month, year });
  }

  async fetchFullProfile({ upstreamSession }) {
    return this._requireAdapter().fetchFullProfile({ baseUrl: this.baseUrl, upstreamSession });
  }

  async fetchProfilePhoto({ upstreamSession }) {
    return this._requireAdapter().fetchProfilePhoto({ baseUrl: this.baseUrl, upstreamSession });
  }

  async fetchDocuments({ upstreamSession, categoryId }) {
    return this._requireAdapter().fetchDocuments({
      baseUrl: this.baseUrl,
      upstreamSession,
      categoryId,
    });
  }

  async fetchDocumentFile({ upstreamSession, source, docId, type, name }) {
    return this._requireAdapter().fetchDocumentFile({
      baseUrl: this.baseUrl,
      upstreamSession,
      source,
      docId,
      type,
      name,
    });
  }

  async fetchHallTickets({ upstreamSession, examScheduleId }) {
    return this._requireAdapter().fetchHallTickets({
      baseUrl: this.baseUrl,
      upstreamSession,
      examScheduleId,
    });
  }

  async fetchHallTicketPdf({
    upstreamSession,
    examScheduleId,
    examScheduleSyllabusId,
    semesterId,
    isHandicapExam,
  }) {
    return this._requireAdapter().fetchHallTicketPdf({
      baseUrl: this.baseUrl,
      upstreamSession,
      examScheduleId,
      examScheduleSyllabusId,
      semesterId,
      isHandicapExam,
    });
  }

  async fetchTimetable({ upstreamSession, termId, startDate, endDate }) {
    return this._requireAdapter().fetchTimetable({
      baseUrl: this.baseUrl,
      upstreamSession,
      termId,
      startDate,
      endDate,
    });
  }

  async fetchBulletinBoard({ upstreamSession, limit, offset }) {
    return this._requireAdapter().fetchBulletinBoard({
      baseUrl: this.baseUrl,
      upstreamSession,
      limit,
      offset,
    });
  }

  async fetchBulletinAttachment({ upstreamSession, id, name }) {
    return this._requireAdapter().fetchBulletinAttachment({
      baseUrl: this.baseUrl,
      upstreamSession,
      id,
      name,
    });
  }

  async keepAliveSession({ upstreamSession }) {
    if (!this.adapter || typeof this.adapter.keepAliveSession !== 'function') {
      return { active: true, remainingMs: 1800000, ttlSeconds: 1800, updatedUpstreamSession: upstreamSession };
    }
    return this.adapter.keepAliveSession({ baseUrl: this.baseUrl, upstreamSession });
  }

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
