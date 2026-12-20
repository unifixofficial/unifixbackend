const { ErpClientError } = require('./erpClient');

const DEFAULT_TIMEOUT_MS = 15000;

function decodeJunoText(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text);
    } catch {
      // Keep original string if '%' is literal (e.g. "100%").
    }
  }
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

class CookieJar {
  constructor(initial = {}) {
    this.cookies = new Map(Object.entries(initial || {}));
  }

  saveFromResponse(res) {
    const setCookies =
      typeof res.headers?.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const [pair] = String(raw).split(';');
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0) {
        const name = pair.slice(0, eqIdx).trim();
        const val = pair.slice(eqIdx + 1).trim();
        if (val) {
          this.cookies.set(name, val);
        } else {
          this.cookies.delete(name);
        }
      }
    }
  }

  toHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  toObject() {
    return Object.fromEntries(this.cookies.entries());
  }
}

function isLoginRedirect(res, baseUrl) {
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    return loc.toLowerCase().includes('login.htm') || loc === `${baseUrl}/` || loc === '/';
  }
  return false;
}

function formatJunoCalendarDate(date) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = months[date.getMonth()];
  const d = String(date.getDate()).padStart(2, '0');
  const y = date.getFullYear();
  return `${m} ${d},${y}`;
}

function parseJunoAttendanceDateKey(raw) {
  if (!raw) return null;
  const text = String(raw).trim();
  const months = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const m = text.match(/^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})$/);
  if (m) {
    const mm = months[m[1].toLowerCase()];
    if (mm) return `${m[3]}-${mm}-${String(m[2]).padStart(2, '0')}`;
  }
  const parsed = new Date(text);
  if (!isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
  }
  return null;
}

/**
 * Read-only VCET JUNO Campus ERP adapter (`https://erp.vcet.edu.in`).
 * Uses Spring Security form authentication (`POST /j_spring_security_check`)
 * and verified student JSON/HTML/PDF endpoints.
 */
class VcetErpAdapter {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  }

  async _fetch(url, options = {}, jar) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers = { ...(options.headers || {}) };
      if (jar) {
        const cookieStr = jar.toHeader();
        if (cookieStr) headers['Cookie'] = cookieStr;
      }
      const res = await this.fetchImpl(url, {
        ...options,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (jar) jar.saveFromResponse(res);
      return res;
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new ErpClientError('VCET ERP request timed out. Please try again.', {
          status: 504,
          code: 'ERP_UPSTREAM_TIMEOUT',
        });
      }
      throw new ErpClientError('Unable to reach VCET ERP right now. Please try again later.', {
        status: 503,
        code: 'ERP_UPSTREAM_UNAVAILABLE',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async _fetchAuthedText(baseUrl, path, jar, options = {}) {
    const res = await this._fetch(
      `${baseUrl}${path}`,
      { method: options.method || 'GET', headers: options.headers, body: options.body },
      jar
    );
    if (isLoginRedirect(res, baseUrl) || res.status === 401 || res.status === 403) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }
    if (!res.ok) {
      throw new ErpClientError('VCET ERP returned an unexpected response.', {
        status: 502,
        code: 'ERP_UPSTREAM_ERROR',
      });
    }
    const text = await res.text();
    if (text.includes('/j_spring_security_check') || text.includes('<title>Welcome to VCET</title>')) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }
    return text;
  }

  async _fetchAuthedJson(baseUrl, path, jar, options = {}) {
    const res = await this._fetch(
      `${baseUrl}${path}`,
      {
        method: options.method || 'GET',
        headers: {
          Accept: 'application/json, text/javascript, */*',
          ...(options.headers || {}),
        },
        body: options.body,
      },
      jar
    );
    if (isLoginRedirect(res, baseUrl) || res.status === 401 || res.status === 403) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }
    if (!res.ok) {
      throw new ErpClientError('VCET ERP returned an unexpected response.', {
        status: 502,
        code: 'ERP_UPSTREAM_ERROR',
      });
    }
    const raw = await res.text();
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('<')) {
      if (trimmed.includes('login.htm') || trimmed.includes('LoginPageApp') || trimmed.includes('browserSessionActivity')) {
        throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
          status: 401,
          code: 'ERP_SESSION_EXPIRED',
        });
      }
      return null;
    }
    try {
      return JSON.parse(trimmed);
    } catch {
      throw new ErpClientError('Unable to parse VCET ERP response.', {
        status: 502,
        code: 'ERP_UPSTREAM_INVALID_RESPONSE',
      });
    }
  }

  async _fetchAuthedPdf(baseUrl, path, jar) {
    const res = await this._fetch(`${baseUrl}${path}`, { method: 'GET' }, jar);
    if (isLoginRedirect(res, baseUrl) || res.status === 401 || res.status === 403) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      throw new ErpClientError('Unable to download receipt PDF from VCET ERP.', {
        status: 502,
        code: 'ERP_UPSTREAM_ERROR',
      });
    }
    if (!ct.includes('pdf') && !ct.includes('octet-stream')) {
      const txt = await res.text();
      if (txt.includes('login.htm') || txt.includes('LoginPageApp')) {
        throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
          status: 401,
          code: 'ERP_SESSION_EXPIRED',
        });
      }
      throw new ErpClientError('Receipt PDF is not available for this bill.', {
        status: 404,
        code: 'ERP_RECEIPT_NOT_FOUND',
      });
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      throw new ErpClientError('Receipt PDF is empty.', {
        status: 404,
        code: 'ERP_RECEIPT_NOT_FOUND',
      });
    }
    return buf;
  }

  _requireJar(upstreamSession) {
    if (!upstreamSession?.cookies) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }
    return new CookieJar(upstreamSession.cookies);
  }

  async _initCourseFileTerms(baseUrl, jar, upstreamSession = null, refresh = false) {
    if (!refresh && Array.isArray(upstreamSession?.cachedTerms) && upstreamSession.cachedTerms.length > 0) {
      return {
        terms: upstreamSession.cachedTerms,
        isNewCourseType: Boolean(upstreamSession.isNewCourseType),
      };
    }

    if (upstreamSession?.isNewCourseType !== undefined) {
      const termsEndpoint = upstreamSession.isNewCourseType
        ? '/stu_getTermsOfStudentForCourceFileNew.json'
        : '/stu_getTermsOfStudentForCourceFile.json';
      const terms = await this._fetchAuthedJson(baseUrl, termsEndpoint, jar);
      return {
        terms: Array.isArray(terms) ? terms : [],
        isNewCourseType: Boolean(upstreamSession.isNewCourseType),
      };
    }

    // Fast path: standard VCET course-file JSON works directly without initializing the HTM page.
    const defaultTerms = await this._fetchAuthedJson(
      baseUrl,
      '/stu_getTermsOfStudentForCourceFile.json',
      jar
    ).catch((err) => {
      if (err?.code === 'ERP_SESSION_EXPIRED') throw err;
      return null;
    });
    if (Array.isArray(defaultTerms) && defaultTerms.length > 0) {
      return { terms: defaultTerms, isNewCourseType: false };
    }

    // Fallback for CourseType=true accounts (legacy vs new course file endpoint).
    const cfHtml = await this._fetchAuthedText(baseUrl, '/studentCourseFileNew.htm', jar);
    const courseTypeMatch =
      cfHtml.match(/id\s*=\s*["']CourseType["'][^>]*value\s*=\s*["']([^"']+)["']/i) ||
      cfHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*id\s*=\s*["']CourseType["']/i);
    const isNewCourseType = courseTypeMatch?.[1]?.trim().toLowerCase() === 'true';
    const termsEndpoint = isNewCourseType
      ? '/stu_getTermsOfStudentForCourceFileNew.json'
      : '/stu_getTermsOfStudentForCourceFile.json';
    const terms = await this._fetchAuthedJson(baseUrl, termsEndpoint, jar);
    return {
      terms: Array.isArray(terms) ? terms : [],
      isNewCourseType,
    };
  }

  async _fetchStudentProfileSummary(baseUrl, jar, fallbackName) {
    const [personalArr, qualArr] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_getStudentPersonalinfo.json', jar),
      this._fetchAuthedJson(baseUrl, '/stu_getStudentCurrentQualification.json', jar),
    ]);

    const p = Array.isArray(personalArr) ? personalArr[0] || {} : personalArr || {};
    const q = Array.isArray(qualArr) ? qualArr[0] || {} : qualArr || {};

    const assembledName = [p.firstName, p.middleName, p.lastName]
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .map((part) => decodeJunoText(part))
      .join(' ');

    const rollNumber = decodeJunoText(p.rollNo || p.studPCNumber || p.registrationNo || '');
    const department = decodeJunoText(q.degreeName || q.degreeStreamName || '');
    const currSem = q.currSem ? `Sem ${String(q.currSem).trim()}` : '';

    return {
      personal: p,
      qualification: q,
      summary: {
        name: assembledName || fallbackName || null,
        rollNumber: rollNumber || null,
        department: department || null,
        semester: currSem || null,
      },
    };
  }

  async authenticate({ baseUrl, loginId, password }) {
    const jar = new CookieJar();

    const initRes = await this._fetch(`${baseUrl}/login.htm`, { method: 'GET' }, jar);
    if (!initRes.ok && initRes.status !== 302) {
      throw new ErpClientError('Unable to reach VCET ERP login page.', {
        status: 503,
        code: 'ERP_UPSTREAM_UNAVAILABLE',
      });
    }

    const formBody = new URLSearchParams({
      j_username: loginId,
      j_password: password,
    }).toString();

    const authRes = await this._fetch(
      `${baseUrl}/j_spring_security_check`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: baseUrl,
          Referer: `${baseUrl}/login.htm`,
        },
        body: formBody,
      },
      jar
    );

    if (authRes.status >= 500) {
      throw new ErpClientError('VCET ERP service is currently unavailable.', {
        status: 503,
        code: 'ERP_UPSTREAM_UNAVAILABLE',
      });
    }

    const location = authRes.headers.get('location') || '';
    if (location.includes('failure=true') || location.includes('login.htm')) {
      throw new ErpClientError('Invalid VCET ERP Login ID or Password.', {
        status: 401,
        code: 'ERP_INVALID_CREDENTIALS',
      });
    }

    if (authRes.status !== 302 && authRes.status !== 200) {
      throw new ErpClientError('Unexpected response from VCET ERP login.', {
        status: 502,
        code: 'ERP_UPSTREAM_INVALID_RESPONSE',
      });
    }

    const homeHtml = await this._fetchAuthedText(baseUrl, '/home.htm', jar).catch((err) => {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        throw new ErpClientError('Invalid VCET ERP Login ID or Password.', {
          status: 401,
          code: 'ERP_INVALID_CREDENTIALS',
        });
      }
      throw err;
    });

    const roleMatch =
      homeHtml.match(/id\s*=\s*["']hdnUserRole["'][^>]*value\s*=\s*["']([^"']+)["']/i) ||
      homeHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*id\s*=\s*["']hdnUserRole["']/i);
    if (roleMatch && roleMatch[1].trim().toLowerCase() !== 'student') {
      await this.logoutUpstream({ baseUrl, upstreamSession: { cookies: jar.toObject() } }).catch(() => {});
      throw new ErpClientError('Only registered VCET student ERP accounts can access this section.', {
        status: 403,
        code: 'ERP_STUDENT_ACCOUNT_REQUIRED',
      });
    }

    const welcomeMatch =
      homeHtml.match(/id\s*=\s*["']hdWelcomeName["'][^>]*value\s*=\s*["']([^"']+)["']/i) ||
      homeHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*id\s*=\s*["']hdWelcomeName["']/i);
    const welcomeName = welcomeMatch ? decodeJunoText(welcomeMatch[1]) : null;

    return {
      upstreamSession: {
        cookies: jar.toObject(),
        welcomeName,
        cachedProfile: null,
      },
      studentHint: {
        name: welcomeName,
      },
    };
  }

  async fetchAttendance({ baseUrl, upstreamSession, refresh = false }) {
    const jar = this._requireJar(upstreamSession);
    const cachedProfile =
      !refresh && upstreamSession.cachedProfile ? { ...upstreamSession.cachedProfile } : null;

    const termsPromise = this._initCourseFileTerms(baseUrl, jar, upstreamSession, refresh);
    const profilePromise = cachedProfile
      ? Promise.resolve(cachedProfile)
      : this._fetchStudentProfileSummary(baseUrl, jar, upstreamSession.welcomeName)
          .then((res) => res.summary)
          .catch((err) => {
            if (err?.code === 'ERP_SESSION_EXPIRED') throw err;
            return {
              name: upstreamSession.welcomeName || null,
              rollNumber: null,
              department: null,
              semester: null,
            };
          });

    // Overlap subject attendance JSON fetch immediately once terms resolve, without waiting for profile.
    const [termInit, subjectsRaw, resolvedProfile] = await Promise.all([
      termsPromise,
      termsPromise.then(async ({ terms }) => {
        if (terms.length === 0) return [];
        const activeTerm =
          terms.find((t) => t.terms2Status === true) || terms[terms.length - 1];
        const query = new URLSearchParams({
          termId: String(activeTerm.semesterId ?? ''),
          refreshData: refresh ? 'refreshData' : '0',
          subjectwisestudentids: String(activeTerm.subjectwiseStudentIds ?? ''),
          subejctwiseBatchIds: String(activeTerm.subejctwiseBatchIds ?? ''),
          batchsemestercapacity: String(activeTerm.batchsemesterCapacity ?? ''),
        });
        return this._fetchAuthedJson(
          baseUrl,
          `/stu_getSubjectOnChangeWithSemId1.json?${query.toString()}`,
          jar
        );
      }),
      profilePromise,
    ]);

    const termsArr = termInit.terms;
    const isNewCourseType = termInit.isNewCourseType;

    if (termsArr.length === 0) {
      return {
        student: resolvedProfile,
        subjects: [],
        updatedUpstreamSession: {
          ...upstreamSession,
          cookies: jar.toObject(),
          welcomeName: upstreamSession.welcomeName || resolvedProfile.name,
          cachedProfile: resolvedProfile,
          cachedTerms: termsArr,
          isNewCourseType,
        },
      };
    }

    const activeTerm =
      termsArr.find((t) => t.terms2Status === true) || termsArr[termsArr.length - 1];

    const list = Array.isArray(subjectsRaw) ? subjectsRaw : [];
    const subjects = list
      .filter((s) => s && s.subjectCategory !== 'PROJECT')
      .map((s) => {
        const attended = Number(s.presentCount ?? s.stdAttPresentCount ?? 0);
        const absent = Number(s.absentCount ?? s.stdAttAbsentCount ?? 0);
        const conducted = Math.max(0, attended + absent);
        return {
          code: decodeJunoText(s.subjectCode || ''),
          name: decodeJunoText(s.subject || 'Unknown Subject'),
          attended: Math.max(0, attended),
          conducted,
        };
      });

    const termLabel = decodeJunoText(
      activeTerm.terms2Name || list[0]?.termName || resolvedProfile.semester || ''
    );

    const student = {
      ...resolvedProfile,
      semester: termLabel || resolvedProfile.semester || null,
    };

    return {
      student,
      subjects,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        welcomeName: upstreamSession.welcomeName || student.name,
        cachedProfile: student,
        cachedTerms: termsArr,
        isNewCourseType,
      },
    };
  }

  async fetchSubjectAttendanceLogs({ baseUrl, upstreamSession, subjectCode, termId }) {
    const jar = this._requireJar(upstreamSession);
    const { terms: termsArr, isNewCourseType } = await this._initCourseFileTerms(
      baseUrl,
      jar,
      upstreamSession
    );
    const selectedTerm =
      (termId ? termsArr.find((t) => String(t.semesterId) === String(termId)) : null) ||
      termsArr.find((t) => t.terms2Status === true) ||
      termsArr[termsArr.length - 1];

    if (!selectedTerm) {
      throw new ErpClientError('Selected academic term was not found for this student.', {
        status: 404,
        code: 'ERP_TERM_NOT_FOUND',
      });
    }

    const query = new URLSearchParams({
      termId: String(selectedTerm.semesterId ?? ''),
      refreshData: '0',
      subjectwisestudentids: String(selectedTerm.subjectwiseStudentIds ?? ''),
      subejctwiseBatchIds: String(selectedTerm.subejctwiseBatchIds ?? ''),
      batchsemestercapacity: String(selectedTerm.batchsemesterCapacity ?? ''),
    });

    const rawList =
      (await this._fetchAuthedJson(
        baseUrl,
        `/stu_getSubjectOnChangeWithSemId1.json?${query.toString()}`,
        jar
      )) || [];

    const normalizedTarget = String(subjectCode || '').trim().toUpperCase();
    const matchedSubject = (Array.isArray(rawList) ? rawList : []).find(
      (s) =>
        s &&
        String(s.subjectCode || '').trim().toUpperCase() === normalizedTarget &&
        s.encoSubjectwiseStudentId
    );

    if (!matchedSubject) {
      throw new ErpClientError('Subject attendance records were not found for your account.', {
        status: 404,
        code: 'ERP_SUBJECT_NOT_FOUND',
      });
    }

    const rawRows = await this._fetchAuthedJson(
      baseUrl,
      `/stu_getSubjectWiseStudentAttendanceCoursceFile.json?subjectWiseStudentID=${encodeURIComponent(
        String(matchedSubject.encoSubjectwiseStudentId)
      )}`,
      jar
    );

    const rows = Array.isArray(rawRows) ? rawRows : [];
    const fallbackFaculty = decodeJunoText(matchedSubject.facultName || '');
    const dailyLogs = {};
    let totalPresent = 0;
    let totalAbsent = 0;

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const dateKey = parseJunoAttendanceDateKey(r?.Date);
      if (!dateKey) continue;

      const rawStatus = String(r?.presenty || '').trim().toUpperCase();
      const status = rawStatus === 'P' ? 'present' : rawStatus === 'A' ? 'absent' : null;
      if (!status) continue;

      if (status === 'present') totalPresent += 1;
      else totalAbsent += 1;

      const stime = decodeJunoText(r?.stime || '');
      const etime = decodeJunoText(r?.etime || '');
      const time = stime && etime ? `${stime} – ${etime}` : stime || etime || null;
      const faculty = decodeJunoText(r?.employeeName || '') || fallbackFaculty || null;
      const type = decodeJunoText(r?.paperType || '') || null;
      const sessionNo = decodeJunoText(r?.sessionNo || '') || null;
      const remark = decodeJunoText(r?.absentRemark || '') || null;

      if (!dailyLogs[dateKey]) dailyLogs[dateKey] = [];
      dailyLogs[dateKey].push({
        id: String(r?.studentAttendanceId || `${dateKey}-${i}`),
        date: dateKey,
        status,
        time,
        type,
        sessionNo,
        faculty,
        remark,
        subjectCode: decodeJunoText(matchedSubject.subjectCode || ''),
        subjectName: decodeJunoText(matchedSubject.subject || ''),
        _sortTime: stime,
      });
    }

    const toMinutes = (t) => {
      if (!t) return Number.MAX_SAFE_INTEGER;
      const m = String(t).match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
      if (!m) return Number.MAX_SAFE_INTEGER;
      let hh = Number(m[1]);
      const mm = Number(m[2]);
      const ampm = (m[3] || '').toUpperCase();
      if (ampm === 'PM' && hh < 12) hh += 12;
      if (ampm === 'AM' && hh === 12) hh = 0;
      return hh * 60 + mm;
    };

    for (const key of Object.keys(dailyLogs)) {
      dailyLogs[key].sort((a, b) => toMinutes(a._sortTime) - toMinutes(b._sortTime));
      for (const rec of dailyLogs[key]) delete rec._sortTime;
    }

    return {
      termId: String(selectedTerm.semesterId ?? ''),
      termName: decodeJunoText(selectedTerm.terms2Name || ''),
      semesterStartDate: selectedTerm.teachingStartDate || null,
      semesterEndDate: selectedTerm.teachingEndDate || null,
      subjectCode: decodeJunoText(matchedSubject.subjectCode || ''),
      subjectName: decodeJunoText(matchedSubject.subject || ''),
      totalPresent,
      totalAbsent,
      totalConducted: totalPresent + totalAbsent,
      dailyLogs,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        cachedTerms: termsArr,
        isNewCourseType,
      },
    };
  }

  async fetchTerms({ baseUrl, upstreamSession, refresh = false }) {
    const jar = this._requireJar(upstreamSession);
    const { terms: termsArr, isNewCourseType } = await this._initCourseFileTerms(
      baseUrl,
      jar,
      upstreamSession,
      refresh
    );
    return {
      terms: termsArr,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        cachedTerms: termsArr,
        isNewCourseType,
      },
    };
  }

  async fetchSubjects({ baseUrl, upstreamSession, termId }) {
    const jar = this._requireJar(upstreamSession);
    const { terms: termsArr, isNewCourseType } = await this._initCourseFileTerms(
      baseUrl,
      jar,
      upstreamSession
    );
    const selectedTerm =
      (termId ? termsArr.find((t) => String(t.semesterId) === String(termId)) : null) ||
      termsArr.find((t) => t.terms2Status === true) ||
      termsArr[termsArr.length - 1];

    if (!selectedTerm) {
      return {
        term: null,
        terms: termsArr,
        subjects: [],
        updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
      };
    }

    const query = new URLSearchParams({
      termId: String(selectedTerm.semesterId ?? ''),
      refreshData: '0',
      subjectwisestudentids: String(selectedTerm.subjectwiseStudentIds ?? ''),
      subejctwiseBatchIds: String(selectedTerm.subejctwiseBatchIds ?? ''),
      batchsemestercapacity: String(selectedTerm.batchsemesterCapacity ?? ''),
    });

    const rawList =
      (await this._fetchAuthedJson(
        baseUrl,
        `/stu_getSubjectOnChangeWithSemId1.json?${query.toString()}`,
        jar
      )) || [];

    const subjectInfoMap = new Map();
    if (Array.isArray(rawList) && rawList[0]?.subBatchId) {
      const infoList =
        (await this._fetchAuthedJson(
          baseUrl,
          `/stu_StudentCourseFileSubjectINfoBySubjectId.json?subBatchId=${rawList[0].subBatchId}`,
          jar
        ).catch(() => null)) || [];
      if (Array.isArray(infoList)) {
        for (const item of infoList) {
          if (item?.subBatchId) subjectInfoMap.set(String(item.subBatchId), item);
          if (item?.subjectId) subjectInfoMap.set(`sub:${item.subjectId}`, item);
        }
      }
    }

    const subjects = (Array.isArray(rawList) ? rawList : []).map((s) => {
      const info =
        subjectInfoMap.get(String(s.subBatchId)) ||
        subjectInfoMap.get(`sub:${s.subjectId}`) ||
        {};
      const attended = Number(s.presentCount ?? s.stdAttPresentCount ?? 0);
      const absent = Number(s.absentCount ?? s.stdAttAbsentCount ?? 0);
      return {
        subjectId: String(s.subjectId ?? ''),
        subBatchId: String(s.subBatchId ?? ''),
        code: decodeJunoText(s.subjectCode || info.subjectCode || ''),
        name: decodeJunoText(s.subject || info.subject || 'Unknown Subject'),
        category: s.subjectCategory || 'CORE_SUBJECT',
        credits: s.credits,
        sessions: s.session,
        facultyName: decodeJunoText(s.facultName || info.facultName || ''),
        internalMaxMarks: info.subjectIntMark ?? null,
        externalMaxMarks: info.subjectExtMark ?? null,
        totalMaxMarks: info.subjectMaxMark ?? null,
        attended: Math.max(0, attended),
        conducted: Math.max(0, attended + absent),
        nextLectureDate: s.nextLectDate,
        nextLectureTime: s.nextLectTime,
      };
    });

    return {
      term: {
        termId: String(selectedTerm.semesterId ?? ''),
        name: decodeJunoText(selectedTerm.terms2Name || ''),
        isCurrent: Boolean(selectedTerm.terms2Status),
      },
      terms: termsArr,
      subjects,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        cachedTerms: termsArr,
        isNewCourseType,
      },
    };
  }

  async fetchSyllabus({ baseUrl, upstreamSession, subjectId }) {
    const jar = this._requireJar(upstreamSession);
    const rawChapters =
      (await this._fetchAuthedJson(
        baseUrl,
        `/stu_chapterAll.json?subID=${encodeURIComponent(String(subjectId))}`,
        jar
      )) || [];

    const validChapters = (Array.isArray(rawChapters) ? rawChapters : []).filter(
      (c) => c && (c.subjectChapterId || c.chapterNo || c.chapterName)
    );

    const chapters = await Promise.all(
      validChapters.slice(0, 14).map(async (c) => {
        let topics = [];
        if (c.subjectChapterId) {
          const rawTopics =
            (await this._fetchAuthedJson(
              baseUrl,
              `/stu_getSubjectTopicsList.json?subjectChapterId=${encodeURIComponent(String(c.subjectChapterId))}`,
              jar
            ).catch(() => [])) || [];
          if (Array.isArray(rawTopics)) {
            topics = rawTopics.map((tp) => ({
              topicId: String(tp.subjectChapterTopicId ?? ''),
              topicNo: decodeJunoText(tp.topicNo || ''),
              title: decodeJunoText(tp.topicName || 'Topic'),
              bookReference: decodeJunoText(tp.bookReference || ''),
              duration: decodeJunoText(tp.subTopicDuration || ''),
            }));
          }
        }
        return {
          chapterId: String(c.subjectChapterId ?? ''),
          chapterNo: decodeJunoText(c.chapterNo || ''),
          title: decodeJunoText(c.chapterName || 'Unit'),
          learningOutcome: decodeJunoText(c.learningOutcome || ''),
          bookReference: decodeJunoText(c.bookReference || ''),
          unitWeightage: decodeJunoText(c.unitWeightage || ''),
          topics,
        };
      })
    );

    return {
      subjectId: String(subjectId),
      chapters,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async _fetchResultForSchedule(baseUrl, jar, sc) {
    const q = new URLSearchParams({
      examScheduleId: String(sc.examScheduleId || ''),
      examSemesterId: String(sc.semesterId || ''),
      universitySyllabusId: String(sc.universitySyllabusId || ''),
    });
    const payload = await this._fetchAuthedJson(
      baseUrl,
      `/stu_getStudentSideResult.json?${q.toString()}`,
      jar
    );
    return payload;
  }

  async fetchResults({ baseUrl, upstreamSession, examScheduleId }) {
    const { compareExamSchedulesDesc } = require('./erpNormalizer');
    const jar = this._requireJar(upstreamSession);
    const schedules =
      (await this._fetchAuthedJson(baseUrl, '/stu_getExamScheduleStudentSide.json', jar)) || [];
    const scheduleList = (Array.isArray(schedules) ? [...schedules] : []).sort(
      compareExamSchedulesDesc
    );

    if (scheduleList.length === 0) {
      return {
        schedules: [],
        selectedSchedule: null,
        isHeld: false,
        subjects: [],
        history: [],
        updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
      };
    }

    const allPayloads = await Promise.all(
      scheduleList.slice(0, 8).map(async (sc) => {
        const res = await this._fetchResultForSchedule(baseUrl, jar, sc).catch(() => null);
        return { sc, res };
      })
    );

    const selectedEntry =
      (examScheduleId
        ? allPayloads.find((entry) => String(entry.sc.examScheduleId) === String(examScheduleId))
        : allPayloads.find(
            (entry) =>
              (Array.isArray(entry.res) && entry.res.length > 0) ||
              Boolean(entry.res && !Array.isArray(entry.res) && entry.res.msg)
          )) ||
      allPayloads[0];

    const selected = selectedEntry?.sc || scheduleList[0];
    const selectedRaw = selectedEntry?.res;
    const isHeld = Boolean(selectedRaw && !Array.isArray(selectedRaw) && selectedRaw.msg);
    const subjects = Array.isArray(selectedRaw) ? selectedRaw : [];

    const history = allPayloads
      .filter(({ res }) => Array.isArray(res) && res.length > 0)
      .map(({ sc, res }) => {
        const first = res[0];
        return {
          examScheduleId: String(sc.examScheduleId || ''),
          examName: sc.ExamName,
          semesterName: sc.semesterName,
          resultDeclarationDate: sc.resultDeclarationDate,
          sgpa: first.sgpa,
          cgpa: first.cgpa,
          percentage: first.percentage,
          obtainedMarks: first.sgpaObtainedMarks,
          outOfMarks: first.outOff,
          status: first.resultStatus || first.status,
        };
      });

    return {
      schedules: scheduleList,
      selectedSchedule: {
        examScheduleId: String(selected.examScheduleId || ''),
        examName: selected.ExamName,
        semesterName: selected.semesterName,
        resultDeclarationDate: selected.resultDeclarationDate,
      },
      isHeld,
      heldMessage: isHeld
        ? 'Your result is currently held by the Examination Section.'
        : null,
      subjects,
      history,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchAssignments({ baseUrl, upstreamSession, termId }) {
    const jar = this._requireJar(upstreamSession);
    const { terms: termsArr, isNewCourseType } = await this._initCourseFileTerms(
      baseUrl,
      jar,
      upstreamSession
    );
    const selectedTerm =
      (termId ? termsArr.find((t) => String(t.semesterId) === String(termId)) : null) ||
      termsArr.find((t) => t.terms2Status === true) ||
      termsArr[termsArr.length - 1];

    if (!selectedTerm) {
      return {
        term: null,
        terms: termsArr,
        assignments: [],
        updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
      };
    }

    const raw =
      (await this._fetchAuthedJson(
        baseUrl,
        `/stu_getStudentAssessmentbyStudentIdAndTermId.json?termId=${encodeURIComponent(String(selectedTerm.semesterId))}`,
        jar
      )) || [];

    const assignments = (Array.isArray(raw) ? raw : []).map((a) => ({
      ...a,
      subjectName: decodeJunoText(a.subjectName || ''),
      assessmentName: decodeJunoText(a.assessmentName || ''),
    }));

    return {
      term: {
        termId: String(selectedTerm.semesterId ?? ''),
        name: decodeJunoText(selectedTerm.terms2Name || ''),
        isCurrent: Boolean(selectedTerm.terms2Status),
      },
      terms: termsArr,
      assignments,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        cachedTerms: termsArr,
        isNewCourseType,
      },
    };
  }

  async fetchFees({ baseUrl, upstreamSession }) {
    const jar = this._requireJar(upstreamSession);

    const [feeStruct, dueOverall] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_getfeestructureDetailsbyStudentIdofstudentSide.json', jar),
      this._fetchAuthedJson(baseUrl, '/stu_geOfficeDocStudentFeeDueReportOverallByStudentBatchId.json', jar).catch(() => null),
    ]);

    const feeProfile = Array.isArray(feeStruct?.[0]) ? feeStruct[0][0] || {} : {};
    const structures = Array.isArray(feeStruct?.[1]) ? feeStruct[1] : [];
    const fines = Array.isArray(dueOverall?.[0]?.[0]?.fineList) ? dueOverall[0][0].fineList : [];

    const invoiceIds = structures
      .map((s) => s?.studentFeeInvoiceId)
      .filter((id) => typeof id === 'string' && id.trim().length > 0);

    const billArrays = await Promise.all(
      invoiceIds.map((invId) =>
        this._fetchAuthedJson(
          baseUrl,
          `/stu_getStudentBillingInformation.json?feeInvoiceId=${encodeURIComponent(invId)}`,
          jar
        ).catch(() => [])
      )
    );

    const bills = billArrays.flat().filter((b) => b && b.studentBillId);

    return {
      feeProfile,
      structures,
      fines,
      bills,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchTransactions({ baseUrl, upstreamSession, fromDate, toDate }) {
    const jar = this._requireJar(upstreamSession);

    const end = toDate ? new Date(toDate) : new Date();
    const start = fromDate ? new Date(fromDate) : new Date(end.getFullYear() - 3, 0, 1);

    const body = new URLSearchParams({
      fromDate: formatJunoCalendarDate(isNaN(start.getTime()) ? new Date(2023, 0, 1) : start),
      toDate: formatJunoCalendarDate(isNaN(end.getTime()) ? new Date() : end),
      showSuccessful: 'true',
      showFailed: 'true',
    }).toString();

    const txRaw =
      (await this._fetchAuthedJson(baseUrl, '/stu_getMyOnlineTransactionListBetweenDates.json', jar, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })) || [];

    return {
      transactions: Array.isArray(txRaw) ? txRaw : [],
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchReceiptPdf({ baseUrl, upstreamSession, studentBillId }) {
    const jar = this._requireJar(upstreamSession);

    const query = new URLSearchParams({
      studentBillId: String(studentBillId),
      hasStudentCopy: 'TRUE',
      hasOfficeCopy: 'FALSE',
      invoiceType: 'OPEN',
      printLogo: 'TRUE',
      printType: '',
    });

    const buffer = await this._fetchAuthedPdf(
      baseUrl,
      `/stu_printPaymentWiseStudentReceiptHz.json?${query.toString()}`,
      jar
    );

    return {
      buffer,
      filename: `VCET_Fee_Receipt_${String(studentBillId).slice(0, 12)}.pdf`,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchUpdates({ baseUrl, upstreamSession, month, year }) {
    const jar = this._requireJar(upstreamSession);
    const now = new Date();
    const m = Number.isInteger(Number(month)) ? Number(month) : now.getMonth() + 1;
    const y = Number.isInteger(Number(year)) ? Number(year) : now.getFullYear();

    const [announcements, unreadArr, messages, cal] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_getStudentAnnouncement.json', jar).catch(() => []),
      this._fetchAuthedJson(baseUrl, '/stu_getUnreadStudentAnnouncement.json', jar).catch(() => []),
      this._fetchAuthedJson(baseUrl, '/stu_getStudentMessage.json', jar).catch(() => []),
      this._fetchAuthedJson(
        baseUrl,
        `/stu_loadEventsForStudentAcademic.json?nextPrevToday=0&month=${m - 1}&year=${y}&teachingPlanStartDate=&teachingPlanEndDate=`,
        jar,
        { method: 'POST' }
      ).catch(() => ({})),
    ]);

    return {
      unreadAnnouncementsCount: Array.isArray(unreadArr) ? unreadArr[0]?.count ?? 0 : 0,
      announcements: Array.isArray(announcements) ? announcements : [],
      messages: Array.isArray(messages) ? messages : [],
      calendarMonth: m,
      calendarYear: y,
      events: Array.isArray(cal?.events) ? cal.events : [],
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchFullProfile({ baseUrl, upstreamSession }) {
    const jar = this._requireJar(upstreamSession);
    const [academicWrap, profileDetails] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_getAcademicInformationNew.json', jar).catch(() => null),
      this._fetchStudentProfileSummary(baseUrl, jar, upstreamSession.welcomeName),
    ]);

    return {
      personal: profileDetails.personal,
      qualification: profileDetails.qualification,
      academic: academicWrap?.AcademicInfo || {},
      fallbackName: upstreamSession.welcomeName,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        cachedProfile: profileDetails.summary,
      },
    };
  }

  async fetchProfilePhoto({ baseUrl, upstreamSession }) {
    const jar = this._requireJar(upstreamSession);
    const endpoints = [
      '/getStudentProfileImage.json',
      '/restApi/getStudentProfileImageById.png',
    ];
    const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

    for (const endpoint of endpoints) {
      const res = await this._fetch(
        `${baseUrl}${endpoint}`,
        { method: 'GET', headers: { Accept: 'image/*' } },
        jar
      );

      if (isLoginRedirect(res, baseUrl) || res.status === 401 || res.status === 403) {
        throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
          status: 401,
          code: 'ERP_SESSION_EXPIRED',
        });
      }

      if (!res.ok) continue;

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 16 || buf.length > MAX_PHOTO_BYTES) continue;

      // Detect real MIME type from magic bytes (JUNO returns JPEG bytes with image/png or application/json header).
      let mimeType = null;
      if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        mimeType = 'image/jpeg';
      } else if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        mimeType = 'image/png';
      } else if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
        mimeType = 'image/gif';
      } else if (
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
      ) {
        mimeType = 'image/webp';
      }

      if (!mimeType) {
        const prefix = buf.subarray(0, 256).toString('utf8');
        if (prefix.includes('login.htm') || prefix.includes('LoginPageApp')) {
          throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
            status: 401,
            code: 'ERP_SESSION_EXPIRED',
          });
        }
        continue;
      }

      return {
        hasPhoto: true,
        photoDataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
        mimeType,
        updatedUpstreamSession: {
          ...upstreamSession,
          cookies: jar.toObject(),
        },
      };
    }

    return {
      hasPhoto: false,
      photoDataUrl: null,
      mimeType: null,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
      },
    };
  }

  async fetchOverview({ baseUrl, upstreamSession }) {
    const jar = this._requireJar(upstreamSession);

    const latestResultPromise = (async () => {
      try {
        const scheds = await this._fetchAuthedJson(baseUrl, '/stu_getExamScheduleStudentSide.json', jar);
        if (Array.isArray(scheds) && scheds[0]) {
          const resRows = await this._fetchResultForSchedule(baseUrl, jar, scheds[0]);
          if (Array.isArray(resRows) && resRows[0]) {
            return {
              latestSgpa: resRows[0].sgpa,
              latestCgpa: resRows[0].cgpa,
              latestResultExam: `${scheds[0].ExamName} (Sem ${scheds[0].semesterName})`,
            };
          }
        }
      } catch (err) {
        if (err?.code === 'ERP_SESSION_EXPIRED') throw err;
      }
      return { latestSgpa: null, latestCgpa: null, latestResultExam: null };
    })();

    const assignmentsPromise = (async () => {
      try {
        const { terms: termsArr, isNewCourseType } = await this._initCourseFileTerms(
          baseUrl,
          jar,
          upstreamSession
        );
        const activeTerm = termsArr.find((t) => t.terms2Status === true) || termsArr[termsArr.length - 1];
        if (!activeTerm?.semesterId) {
          return { termsArr, isNewCourseType, upcomingAssignments: [], pendingFromList: 0 };
        }
        const rawAssign = await this._fetchAuthedJson(
          baseUrl,
          `/stu_getStudentAssessmentbyStudentIdAndTermId.json?termId=${encodeURIComponent(String(activeTerm.semesterId))}`,
          jar
        );
        if (!Array.isArray(rawAssign)) {
          return { termsArr, isNewCourseType, upcomingAssignments: [], pendingFromList: 0 };
        }
        const pendingList = rawAssign.filter(
          (a) => !a.submissionDate || a.submissionDate === '0' || a.submissionDate === 'false'
        );
        return {
          termsArr,
          isNewCourseType,
          pendingFromList: pendingList.length,
          upcomingAssignments: pendingList.slice(0, 4).map((a) => ({
            id: a.eDocId || a.docId || a.ESSDid || '',
            title: decodeJunoText(a.assessmentName || 'Assessment'),
            subjectName: decodeJunoText(a.subjectName || ''),
            toDate: a.ToDate || null,
          })),
        };
      } catch (err) {
        if (err?.code === 'ERP_SESSION_EXPIRED') throw err;
        return { termsArr: upstreamSession?.cachedTerms, isNewCourseType: upstreamSession?.isNewCourseType, upcomingAssignments: [], pendingFromList: 0 };
      }
    })();

    const [
      academicWrap,
      attPctRaw,
      subjCountRaw,
      assignSummary,
      unreadArr,
      latestResult,
      assignResult,
    ] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_getAcademicInformationNew.json', jar).catch(() => null),
      this._fetchAuthedJson(baseUrl, '/stu_getStudentAttendancePercentageSP.json', jar).catch(() => null),
      this._fetchAuthedJson(baseUrl, '/stu_getCurrentSubjectCount.json', jar).catch(() => null),
      this._fetchAuthedJson(baseUrl, '/stu_getStudentAssignments_SB_SS.json', jar).catch(() => null),
      this._fetchAuthedJson(baseUrl, '/stu_getUnreadStudentAnnouncement.json', jar).catch(() => null),
      latestResultPromise,
      assignmentsPromise,
    ]);

    const academic = academicWrap?.AcademicInfo || {};
    let pendingAssignmentsCount = Number(assignSummary?.CountAssignment ?? 0) || 0;
    if (pendingAssignmentsCount === 0 && assignResult.pendingFromList > 0) {
      pendingAssignmentsCount = assignResult.pendingFromList;
    }

    let displayName = upstreamSession.welcomeName || null;
    if (!displayName && upstreamSession.cachedProfile?.name) {
      displayName = upstreamSession.cachedProfile.name;
    }

    const rollNumber = academic.rollNo || upstreamSession.cachedProfile?.rollNumber || null;
    const department = academic.courseName || upstreamSession.cachedProfile?.department || null;
    const semester = academic.semesterName || upstreamSession.cachedProfile?.semester || null;

    return {
      name: displayName,
      rollNumber,
      department,
      division: academic.divisionName || null,
      batch: academic.academicBatch || null,
      semester,
      overallAttendancePercentage: attPctRaw,
      subjectCount: subjCountRaw,
      latestSgpa: latestResult.latestSgpa,
      latestCgpa: latestResult.latestCgpa,
      latestResultExam: latestResult.latestResultExam,
      pendingAssignmentsCount,
      unreadAnnouncementsCount: Array.isArray(unreadArr) ? unreadArr[0]?.count ?? 0 : 0,
      upcomingAssignments: assignResult.upcomingAssignments,
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
        cachedTerms: assignResult.termsArr || upstreamSession.cachedTerms,
        isNewCourseType:
          assignResult.isNewCourseType !== undefined
            ? assignResult.isNewCourseType
            : upstreamSession.isNewCourseType,
        cachedProfile:
          rollNumber || department
            ? {
                name: displayName,
                rollNumber,
                department,
                semester,
              }
            : upstreamSession.cachedProfile || null,
      },
    };
  }

  async keepAliveSession({ baseUrl, upstreamSession }) {
    const jar = this._requireJar(upstreamSession);
    const activityRes = await this._fetch(
      `${baseUrl}/browser-session-activity.json`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      jar
    );

    if (isLoginRedirect(activityRes, baseUrl) || activityRes.status === 401 || activityRes.status === 403) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }

    if (!activityRes.ok) {
      throw new ErpClientError('VCET ERP service is temporarily unavailable.', {
        status: 503,
        code: 'ERP_UPSTREAM_UNAVAILABLE',
      });
    }

    let activityData = null;
    try {
      activityData = JSON.parse(await activityRes.text());
    } catch {
      activityData = null;
    }

    if (activityData?.expired === true) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }

    let remainingMs = typeof activityData?.remainingMs === 'number' ? activityData.remainingMs : 1800000;

    // Report genuine student activity to JUNO's browser-session-activity endpoint
    // so active usage refreshes JUNO's official sliding window.
    if (activityData?.enforced && activityData?.activityToken) {
      const postRes = await this._fetch(
        `${baseUrl}/browser-session-activity.json`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            Accept: 'application/json',
          },
          body: new URLSearchParams({
            activityToken: String(activityData.activityToken),
            human: 'true',
            activityAgeMs: '100',
          }).toString(),
        },
        jar
      ).catch(() => null);

      if (postRes && postRes.status === 401) {
        throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
          status: 401,
          code: 'ERP_SESSION_EXPIRED',
        });
      }
      if (postRes && postRes.ok) {
        try {
          const updated = JSON.parse(await postRes.text());
          if (typeof updated?.remainingMs === 'number') {
            remainingMs = updated.remainingMs;
          }
        } catch {
          // Keep previous remainingMs
        }
      }
    }

    return {
      active: true,
      remainingMs,
      ttlSeconds: Math.max(60, Math.ceil(remainingMs / 1000)),
      updatedUpstreamSession: {
        ...upstreamSession,
        cookies: jar.toObject(),
      },
    };
  }

  async fetchDocuments({ baseUrl, upstreamSession, categoryId = '0' }) {
    const jar = this._requireJar(upstreamSession);
    const catId = String(categoryId || '0');

    const [
      officeRequests,
      officeDocTypes,
      dmsCategoryContents,
      dmsShared,
      dmsUploaded,
      termsResult,
    ] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_getStudentOfficeDocRequests.json', jar).catch(() => []),
      this._fetchAuthedJson(baseUrl, '/stu_getStudentOfficeDocTypes.json', jar).catch(() => []),
      this._fetchAuthedJson(
        baseUrl,
        `/stu_getCategoriesUploadedAndTextFileByParentCategory.json?categoryId=${encodeURIComponent(catId)}`,
        jar,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: new URLSearchParams({
            categoryId: catId,
            fileMap: '',
            searchTagTxt: '',
            search_flag: 'false',
            canEdit: 'false',
          }).toString(),
        }
      ).catch(() => ({ folders: [], textFiles: [], uploadedFiles: [] })),
      this._fetchAuthedJson(baseUrl, '/stu_getSharedDocumentCategory.json', jar).catch(() => []),
      this._fetchAuthedJson(
        baseUrl,
        `/stu_getUploadedDocumentAjax.json?categoryid=${encodeURIComponent(catId)}`,
        jar
      ).catch(() => []),
      this.fetchTerms({ baseUrl, upstreamSession }).catch(() => ({ terms: [] })),
    ]);

    return {
      categoryId: catId,
      officeRequests: Array.isArray(officeRequests) ? officeRequests : [],
      officeDocTypes: Array.isArray(officeDocTypes) ? officeDocTypes : [],
      dmsContents:
        dmsCategoryContents && typeof dmsCategoryContents === 'object'
          ? dmsCategoryContents
          : { folders: [], textFiles: [], uploadedFiles: [] },
      dmsShared: Array.isArray(dmsShared) ? dmsShared : [],
      dmsUploaded: Array.isArray(dmsUploaded) ? dmsUploaded : [],
      terms: Array.isArray(termsResult?.terms) ? termsResult.terms : [],
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchDocumentFile({ baseUrl, upstreamSession, source, docId, type = 'UPLOADED', name = 'document.pdf' }) {
    const jar = this._requireJar(upstreamSession);

    const path =
      source === 'office'
        ? `/stu_printOfficeLetterPDF.json?studentofficedocformatId=${encodeURIComponent(String(docId))}`
        : `/stu_download.json?${new URLSearchParams({
            id: String(docId),
            type: String(type || 'UPLOADED'),
            name: String(name || 'document.pdf'),
          }).toString()}`;

    const res = await this._fetch(
      `${baseUrl}${path}`,
      { method: 'GET', headers: { Accept: 'application/pdf,application/octet-stream,*/*' } },
      jar
    );

    if (isLoginRedirect(res, baseUrl) || res.status === 401 || res.status === 403) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }

    if (!res.ok) {
      throw new ErpClientError('Document file is not available from VCET ERP.', {
        status: 404,
        code: 'ERP_DOCUMENT_NOT_FOUND',
      });
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) {
      throw new ErpClientError('Document file is empty or not yet generated.', {
        status: 404,
        code: 'ERP_DOCUMENT_NOT_FOUND',
      });
    }

    const prefix = buf.subarray(0, 128).toString('utf8');
    if (prefix.includes('login.htm') || prefix.includes('<html') || prefix.includes('<!DOCTYPE')) {
      if (prefix.includes('login.htm') || prefix.includes('LoginPageApp')) {
        throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
          status: 401,
          code: 'ERP_SESSION_EXPIRED',
        });
      }
      throw new ErpClientError('Document file is not available for download.', {
        status: 404,
        code: 'ERP_DOCUMENT_NOT_FOUND',
      });
    }

    const isPdf = buf.subarray(0, 4).toString('ascii') === '%PDF';
    const contentType = isPdf
      ? 'application/pdf'
      : res.headers.get('content-type') || 'application/octet-stream';
    const safeName = String(name || (source === 'office' ? 'VCET_Office_Document.pdf' : 'VCET_Document.pdf'))
      .replace(/[^a-zA-Z0-9._-]/g, '_');

    return {
      buffer: buf,
      contentType,
      filename: safeName,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchHallTickets({ baseUrl, upstreamSession, examScheduleId }) {
    const jar = this._requireJar(upstreamSession);

    const [activeRaw, schedulesRaw] = await Promise.all([
      this._fetchAuthedJson(baseUrl, '/stu_examHallTicketDetailsByCurrentDateBySp.json', jar).catch(() => []),
      this._fetchAuthedJson(baseUrl, '/stu_getExamScheduleStudentSide.json', jar).catch(() => []),
    ]);

    const activeList = Array.isArray(activeRaw) ? activeRaw : [];
    const scheduleList = Array.isArray(schedulesRaw) ? schedulesRaw : [];

    // Build unified schedule list: active hall ticket schedules first, then past/upcoming exam schedules.
    const seenIds = new Set();
    const unified = [];
    for (const item of activeList) {
      const id = String(item.sheduleId || '');
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      unified.push({
        examScheduleId: id,
        examName: decodeJunoText(item.sheduleName || 'Exam'),
        semesterId: String(item.studSemId || ''),
        semesterName: '',
        courseName: decodeJunoText(item.CourseName || ''),
        isHandicapExam: item.ExamMakeupStatus === true || item.ExamMakeupStatus === 'true',
        isActiveWindow: true,
        examScheduleTimetableId: id,
        universitySyllabusId: '',
        resultDeclarationDate: '',
      });
    }

    for (const sc of scheduleList) {
      const id = String(sc.examScheduleTimetableId || sc.examScheduleId || '');
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      unified.push({
        examScheduleId: id,
        rawExamScheduleId: String(sc.examScheduleId || ''),
        examName: decodeJunoText(sc.ExamName || 'Exam'),
        semesterId: String(sc.semesterId || ''),
        semesterName: decodeJunoText(sc.semesterName || ''),
        courseName: '',
        isHandicapExam: false,
        isActiveWindow: false,
        examScheduleTimetableId: String(sc.examScheduleTimetableId || ''),
        universitySyllabusId: String(sc.universitySyllabusId || ''),
        resultDeclarationDate: decodeJunoText(sc.resultDeclarationDate || ''),
      });
    }

    const selected =
      (examScheduleId
        ? unified.find(
            (s) =>
              s.examScheduleId === String(examScheduleId) ||
              s.rawExamScheduleId === String(examScheduleId)
          )
        : null) ||
      unified[0] ||
      null;

    let hallTicketDetails = null;
    if (selected && selected.examScheduleId && selected.semesterId) {
      const details = await this._fetchAuthedJson(
        baseUrl,
        `/stu_getHallTicketByExamScheduleId.json?__examSchdId=${encodeURIComponent(
          selected.examScheduleId
        )}&studSemId=${encodeURIComponent(selected.semesterId)}`,
        jar
      ).catch(() => null);
      if (Array.isArray(details) && details.length > 0) {
        hallTicketDetails = details[0];
      }
    }

    return {
      schedules: unified,
      selectedSchedule: selected,
      hallTicketDetails,
      activeWindowCount: activeList.length,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchHallTicketPdf({
    baseUrl,
    upstreamSession,
    examScheduleId,
    examScheduleSyllabusId,
    semesterId,
    isHandicapExam = false,
  }) {
    const jar = this._requireJar(upstreamSession);
    const endpoint = isHandicapExam
      ? '/stuprintHallTicketByInstCourseIdForICCS.json'
      : '/stu_stuprintHallTicketByInstCourseId.json';

    const query = new URLSearchParams({
      instCourseIdArray: '0',
      __examSchdId: String(examScheduleId),
      __examScheduleSyllabusId: String(examScheduleSyllabusId),
      __semesterId: String(semesterId),
    });

    const buffer = await this._fetchAuthedPdf(baseUrl, `${endpoint}?${query.toString()}`, jar);
    return {
      buffer,
      filename: `VCET_Hall_Ticket_${String(examScheduleId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16)}.pdf`,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchTimetable({ baseUrl, upstreamSession, termId, startDate, endDate }) {
    const jar = this._requireJar(upstreamSession);
    const termsResult = await this.fetchTerms({ baseUrl, upstreamSession });
    const terms = Array.isArray(termsResult?.terms) ? termsResult.terms : [];

    const selectedTerm =
      (termId
        ? terms.find(
            (t) =>
              String(t.semesterId) === String(termId) ||
              String(t.terms2) === String(termId)
          )
        : null) ||
      terms.find((t) => t.terms2Status === true) ||
      terms[terms.length - 1] ||
      null;

    const resolvedTermId = selectedTerm
      ? String(selectedTerm.semesterId)
      : termId
      ? String(termId)
      : '';

    const toJunoDate = (val, fallbackDate) => {
      if (val && /^\d{4}-\d{2}-\d{2}$/.test(String(val).trim())) {
        const [y, m, d] = String(val).trim().split('-').map(Number);
        return formatJunoCalendarDate(new Date(y, m - 1, d));
      }
      if (val && /^[A-Za-z]{3}\s+\d{1,2},\s*\d{4}$/.test(String(val).trim())) {
        const parsed = parseJunoAttendanceDateKey(val);
        if (parsed) {
          const [y, m, d] = parsed.split('-').map(Number);
          return formatJunoCalendarDate(new Date(y, m - 1, d));
        }
      }
      return formatJunoCalendarDate(fallbackDate);
    };

    const now = new Date();
    const defaultStart = selectedTerm?.teachingStartDate
      ? selectedTerm.teachingStartDate
      : new Date(now.getFullYear(), now.getMonth(), 1);
    const defaultEnd = selectedTerm?.teachingEndDate
      ? selectedTerm.teachingEndDate
      : new Date(now.getFullYear(), now.getMonth() + 1, 0);

    const formattedStart = toJunoDate(
      startDate,
      defaultStart instanceof Date ? defaultStart : new Date(now.getFullYear(), now.getMonth(), 1)
    );
    const formattedEnd = toJunoDate(
      endDate,
      defaultEnd instanceof Date ? defaultEnd : new Date(now.getFullYear(), now.getMonth() + 1, 0)
    );

    let lectures = [];
    if (resolvedTermId) {
      const query = new URLSearchParams({
        startDate: formattedStart,
        endDate: formattedEnd,
        termId: resolvedTermId,
      });
      const rawLectures = await this._fetchAuthedJson(
        baseUrl,
        `/stu_getBetweenDatesTimetableForStudentSP.json?${query.toString()}`,
        jar
      );
      lectures = Array.isArray(rawLectures) ? rawLectures : [];
    }

    return {
      terms,
      selectedTerm,
      termId: resolvedTermId,
      startDate: parseJunoAttendanceDateKey(formattedStart) || '',
      endDate: parseJunoAttendanceDateKey(formattedEnd) || '',
      lectures,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async _fetchAuthorPhotoDataUrl(baseUrl, jar, userId) {
    if (!userId) return null;
    const res = await this._fetch(
      `${baseUrl}/getProfileImageByUserId.json?userId=${encodeURIComponent(String(userId))}`,
      { method: 'GET', headers: { Accept: 'image/*' } },
      jar
    ).catch(() => null);
    if (!res || !res.ok || isLoginRedirect(res, baseUrl)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 16 || buf.length > 512 * 1024) return null;
    let mimeType = null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) mimeType = 'image/jpeg';
    else if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) mimeType = 'image/png';
    else if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) mimeType = 'image/gif';
    if (!mimeType) return null;
    return `data:${mimeType};base64,${buf.toString('base64')}`;
  }

  async fetchBulletinBoard({ baseUrl, upstreamSession, limit = 30, offset = 0 }) {
    const jar = this._requireJar(upstreamSession);
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    const rawPosts = await this._fetchAuthedJson(
      baseUrl,
      `/stu_getAlumniPost.json?limit=${safeLimit}&offset=${safeOffset}`,
      jar
    );
    const posts = Array.isArray(rawPosts) ? rawPosts : [];

    // Fetch each unique author's profile photo once in parallel.
    const uniqueUserIds = [...new Set(posts.map((p) => String(p?.userId || p?.id || '')).filter(Boolean))];
    const authorPhotos = {};
    await Promise.all(
      uniqueUserIds.map(async (uid) => {
        const dataUrl = await this._fetchAuthorPhotoDataUrl(baseUrl, jar, uid);
        if (dataUrl) authorPhotos[uid] = dataUrl;
      })
    );

    return {
      posts,
      authorPhotos,
      limit: safeLimit,
      offset: safeOffset,
      updatedUpstreamSession: { ...upstreamSession, cookies: jar.toObject() },
    };
  }

  async fetchBulletinAttachment({ baseUrl, upstreamSession, id, name = 'attachment.pdf' }) {
    return this.fetchDocumentFile({
      baseUrl,
      upstreamSession,
      source: 'dms',
      docId: id,
      type: 'UPLOADED',
      name,
    });
  }

  async logoutUpstream({ baseUrl, upstreamSession }) {
    if (!upstreamSession?.cookies) return;
    const jar = new CookieJar(upstreamSession.cookies);
    await this._fetch(`${baseUrl}/logout.json`, { method: 'GET' }, jar).catch(() => {});
  }
}

module.exports = {
  VcetErpAdapter,
  decodeJunoText,
  CookieJar,
};
