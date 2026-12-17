const { ErpClientError } = require('./erpClient');

const DEFAULT_TIMEOUT_MS = 15000;

function decodeJunoText(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Decode percent-encoded text safely when valid, without breaking literal '%'.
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

/**
 * Read-only VCET JUNO Campus ERP adapter (`https://erp.vcet.edu.in`).
 * Uses Spring Security form authentication (`POST /j_spring_security_check`)
 * and official student CourseFile/Profile JSON endpoints.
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

  async _fetchAuthedText(baseUrl, path, jar) {
    const res = await this._fetch(`${baseUrl}${path}`, { method: 'GET' }, jar);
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

  async _fetchAuthedJson(baseUrl, path, jar) {
    const res = await this._fetch(
      `${baseUrl}${path}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json, text/javascript, */*' },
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
      // JUNO sometimes returns an HTML login/session-timeout wrapper with 200.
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

  async authenticate({ baseUrl, loginId, password }) {
    const jar = new CookieJar();

    // Step 1: Initialize JSESSIONID and __Host-JUNO_DEVICE cookies.
    const initRes = await this._fetch(`${baseUrl}/login.htm`, { method: 'GET' }, jar);
    if (!initRes.ok && initRes.status !== 302) {
      throw new ErpClientError('Unable to reach VCET ERP login page.', {
        status: 503,
        code: 'ERP_UPSTREAM_UNAVAILABLE',
      });
    }

    // Step 2: Authenticate via Spring Security form POST (credentials stay in memory only).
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

    // Step 3: Verify authenticated landing page and role.
    const homeHtml = await this._fetchAuthedText(baseUrl, '/home.htm', jar).catch((err) => {
      if (err?.code === 'ERP_SESSION_EXPIRED') {
        throw new ErpClientError('Invalid VCET ERP Login ID or Password.', {
          status: 401,
          code: 'ERP_INVALID_CREDENTIALS',
        });
      }
      throw err;
    });

    const roleMatch = homeHtml.match(/id\s*=\s*["']hdnUserRole["'][^>]*value\s*=\s*["']([^"']+)["']/i)
      || homeHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*id\s*=\s*["']hdnUserRole["']/i);
    if (roleMatch && roleMatch[1].trim().toLowerCase() !== 'student') {
      await this.logoutUpstream({ baseUrl, upstreamSession: { cookies: jar.toObject() } }).catch(() => {});
      throw new ErpClientError('Only registered VCET student ERP accounts can access this section.', {
        status: 403,
        code: 'ERP_STUDENT_ACCOUNT_REQUIRED',
      });
    }

    const welcomeMatch = homeHtml.match(/id\s*=\s*["']hdWelcomeName["'][^>]*value\s*=\s*["']([^"']+)["']/i)
      || homeHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*id\s*=\s*["']hdWelcomeName["']/i);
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

  async _fetchStudentProfile(baseUrl, jar, fallbackName) {
    await this._fetchAuthedText(baseUrl, '/stu_studentProfile.htm', jar);

    const personalArr = await this._fetchAuthedJson(
      baseUrl,
      '/stu_getStudentPersonalinfo.json',
      jar
    );
    const qualArr = await this._fetchAuthedJson(
      baseUrl,
      '/stu_getStudentCurrentQualification.json',
      jar
    );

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
      name: assembledName || fallbackName || null,
      rollNumber: rollNumber || null,
      department: department || null,
      semester: currSem || null,
    };
  }

  async fetchAttendance({ baseUrl, upstreamSession, refresh = false }) {
    if (!upstreamSession?.cookies) {
      throw new ErpClientError('Your VCET ERP session has expired. Please sign in to ERP again.', {
        status: 401,
        code: 'ERP_SESSION_EXPIRED',
      });
    }

    const jar = new CookieJar(upstreamSession.cookies);

    // 1. Initialize CourseFile context and inspect CourseType.
    const cfHtml = await this._fetchAuthedText(baseUrl, '/studentCourseFileNew.htm', jar);
    const courseTypeMatch =
      cfHtml.match(/id\s*=\s*["']CourseType["'][^>]*value\s*=\s*["']([^"']+)["']/i) ||
      cfHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*id\s*=\s*["']CourseType["']/i);
    const isNewCourseType = courseTypeMatch?.[1]?.trim().toLowerCase() === 'true';

    const termsEndpoint = isNewCourseType
      ? '/stu_getTermsOfStudentForCourceFileNew.json'
      : '/stu_getTermsOfStudentForCourceFile.json';

    const terms = await this._fetchAuthedJson(baseUrl, termsEndpoint, jar);
    const termsArr = Array.isArray(terms) ? terms : [];

    // 2. Fetch or reuse student profile metadata.
    let profile = !refresh && upstreamSession.cachedProfile ? { ...upstreamSession.cachedProfile } : null;
    if (!profile) {
      try {
        profile = await this._fetchStudentProfile(baseUrl, jar, upstreamSession.welcomeName);
      } catch (err) {
        if (err?.code === 'ERP_SESSION_EXPIRED') throw err;
        profile = {
          name: upstreamSession.welcomeName || null,
          rollNumber: null,
          department: null,
          semester: null,
        };
      }
    }

    if (termsArr.length === 0) {
      return {
        student: profile,
        subjects: [],
        updatedUpstreamSession: {
          cookies: jar.toObject(),
          welcomeName: upstreamSession.welcomeName || profile.name,
          cachedProfile: profile,
        },
      };
    }

    // 3. Pick active term (terms2Status === true) or most recent term.
    const activeTerm =
      termsArr.find((t) => t.terms2Status === true) || termsArr[termsArr.length - 1];

    const query = new URLSearchParams({
      termId: String(activeTerm.semesterId ?? ''),
      refreshData: refresh ? 'refreshData' : '0',
      subjectwisestudentids: String(activeTerm.subjectwiseStudentIds ?? ''),
      subejctwiseBatchIds: String(activeTerm.subejctwiseBatchIds ?? ''),
      batchsemestercapacity: String(activeTerm.batchsemesterCapacity ?? ''),
    });

    const subjectsRaw = await this._fetchAuthedJson(
      baseUrl,
      `/stu_getSubjectOnChangeWithSemId1.json?${query.toString()}`,
      jar
    );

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
      activeTerm.terms2Name || list[0]?.termName || profile.semester || ''
    );

    const student = {
      ...profile,
      semester: termLabel || profile.semester || null,
    };

    return {
      student,
      subjects,
      updatedUpstreamSession: {
        cookies: jar.toObject(),
        welcomeName: upstreamSession.welcomeName || student.name,
        cachedProfile: student,
      },
    };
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
