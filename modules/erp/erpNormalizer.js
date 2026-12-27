/**
 * Normalizes raw VCET ERP payloads into stable, strongly-structured JSON
 * contracts consumed by the UniFiX mobile client.
 */

function toSafeNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function toNullableNumber(value) {
  if (value === null || value === undefined || value === '' || value === '-') return null;
  const num = Number(String(value).replace('%', '').trim());
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
}

function toCleanString(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  const trimmed = String(value).replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed === '-' || trimmed === 'undefined' || trimmed === 'null') {
    return fallback;
  }
  return trimmed;
}

function computePercentage(attended, conducted, explicitPct) {
  if (explicitPct !== undefined && explicitPct !== null && explicitPct !== '') {
    const parsed = Number(String(explicitPct).replace('%', '').trim());
    if (Number.isFinite(parsed)) {
      return Math.round(parsed * 100) / 100;
    }
  }
  if (conducted <= 0) return 0;
  return Math.round((attended / conducted) * 10000) / 100;
}

function normalizeSubject(raw = {}) {
  const attended = toSafeNumber(
    raw.attended ?? raw.lecturesAttended ?? raw.present ?? 0
  );
  const conducted = toSafeNumber(
    raw.conducted ?? raw.totalLectures ?? raw.total ?? 0
  );

  return {
    code: String(raw.code ?? raw.subjectCode ?? '').trim(),
    name: String(raw.name ?? raw.subjectName ?? 'Unknown Subject').trim(),
    attended,
    conducted,
    percentage: computePercentage(attended, conducted, raw.percentage),
  };
}

function normalizeAttendanceResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const studentRaw = raw.student || {};
  const subjectsRaw = Array.isArray(raw.subjects) ? raw.subjects : [];
  const subjects = subjectsRaw.map(normalizeSubject);

  const totalAttended = subjects.reduce((sum, s) => sum + s.attended, 0);
  const totalConducted = subjects.reduce((sum, s) => sum + s.conducted, 0);

  const overallAttended =
    raw.overall?.attended !== undefined
      ? toSafeNumber(raw.overall.attended)
      : totalAttended;
  const overallConducted =
    raw.overall?.conducted !== undefined
      ? toSafeNumber(raw.overall.conducted)
      : totalConducted;

  const overallPercentage = computePercentage(
    overallAttended,
    overallConducted,
    raw.overall?.percentage
  );

  return {
    student: {
      name: toCleanString(studentRaw.name),
      rollNumber: toCleanString(studentRaw.rollNumber),
      department: toCleanString(studentRaw.department),
      semester: toCleanString(studentRaw.semester),
    },
    overall: {
      attended: overallAttended,
      conducted: overallConducted,
      percentage: overallPercentage,
    },
    subjects,
    lastSyncedAt: syncedAt,
  };
}

function normalizeTermsResponse(rawTerms = []) {
  return (Array.isArray(rawTerms) ? rawTerms : []).map((t) => ({
    termId: String(t.semesterId ?? t.termId ?? ''),
    name: toCleanString(t.terms2Name ?? t.name, 'Term'),
    isCurrent: Boolean(t.terms2Status),
    startDate: toCleanString(t.teachingStartDate),
    endDate: toCleanString(t.teachingEndDate),
  }));
}

function normalizeSubjectsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const subjects = (Array.isArray(raw.subjects) ? raw.subjects : []).map((s) => ({
    subjectId: toCleanString(s.subjectId, ''),
    subBatchId: toCleanString(s.subBatchId, ''),
    code: toCleanString(s.code, ''),
    name: toCleanString(s.name, 'Unknown Subject'),
    category: toCleanString(s.category, 'CORE_SUBJECT'),
    credits: toNullableNumber(s.credits),
    plannedSessions: toNullableNumber(s.sessions),
    facultyName: toCleanString(s.facultyName),
    internalMaxMarks: toNullableNumber(s.internalMaxMarks),
    externalMaxMarks: toNullableNumber(s.externalMaxMarks),
    totalMaxMarks: toNullableNumber(s.totalMaxMarks),
    attended: toSafeNumber(s.attended),
    conducted: toSafeNumber(s.conducted),
    percentage: computePercentage(toSafeNumber(s.attended), toSafeNumber(s.conducted)),
    nextLectureDate: toCleanString(s.nextLectureDate),
    nextLectureTime: toCleanString(s.nextLectureTime),
  }));

  return {
    term: raw.term || null,
    terms: Array.isArray(raw.terms) ? raw.terms : [],
    subjects,
    lastSyncedAt: syncedAt,
  };
}

function normalizeSyllabusResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const chapters = (Array.isArray(raw.chapters) ? raw.chapters : []).map((c) => ({
    chapterId: toCleanString(c.chapterId, ''),
    chapterNo: toCleanString(c.chapterNo, ''),
    title: toCleanString(c.title, 'Unit'),
    learningOutcome: toCleanString(c.learningOutcome),
    bookReference: toCleanString(c.bookReference),
    unitWeightage: toCleanString(c.unitWeightage),
    topics: (Array.isArray(c.topics) ? c.topics : []).map((tp) => ({
      topicId: toCleanString(tp.topicId, ''),
      topicNo: toCleanString(tp.topicNo, ''),
      title: toCleanString(tp.title, 'Topic'),
      bookReference: toCleanString(tp.bookReference),
      duration: toCleanString(tp.duration),
    })),
  }));

  return {
    subjectId: toCleanString(raw.subjectId, ''),
    chapters,
    lastSyncedAt: syncedAt,
  };
}

function parseRomanNumeral(roman) {
  if (!roman) return null;
  const map = { I: 1, V: 5, X: 10, L: 50 };
  const s = String(roman).trim().toUpperCase();
  if (!/^[IVXL]+$/.test(s)) return null;
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = map[s[i]];
    const next = map[s[i + 1]] || 0;
    total += cur < next ? -cur : cur;
  }
  return total > 0 ? total : null;
}

function parseSemesterRank(semesterName) {
  if (!semesterName) return 0;
  const text = String(semesterName).trim();
  // Match standalone Roman numeral or trailing Roman numeral (e.g., "IV", "SEM V", "Semester III")
  const romanMatch = text.match(/(?:^|\b)(?:SEM(?:ESTER)?\s*)?([IVXL]+)\b/i);
  if (romanMatch) {
    const val = parseRomanNumeral(romanMatch[1]);
    if (val !== null) return val;
  }
  // Match numeric semester (e.g., "5", "Sem 5", "Semester 4")
  const numMatch = text.match(/(\d+)/);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function parseExamDateMs(item) {
  if (!item || typeof item !== 'object') return 0;
  const rawDate = item.resultDeclarationDate || item.declarationDate || '';
  if (rawDate) {
    const parsed = Date.parse(String(rawDate).trim());
    if (!Number.isNaN(parsed)) return parsed;
  }
  // Fallback: parse month/year from examName (e.g., "NOV-2026", "MAY 2026", "DEC 2025")
  const examName = String(item.ExamName ?? item.examName ?? '').trim();
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const m = examName.match(/([A-Za-z]{3})[a-z]*[\s\-_/]*(\d{4})/);
  if (m) {
    const monthIdx = months[m[1].toLowerCase()];
    const year = Number(m[2]);
    if (monthIdx !== undefined && Number.isFinite(year)) {
      return Date.UTC(year, monthIdx, 1);
    }
  }
  return 0;
}

function compareExamSchedulesDesc(a, b) {
  const rankA = parseSemesterRank(a?.semesterName);
  const rankB = parseSemesterRank(b?.semesterName);
  if (rankA !== rankB) return rankB - rankA;

  const dateA = parseExamDateMs(a);
  const dateB = parseExamDateMs(b);
  if (dateA !== dateB) return dateB - dateA;

  const ttA = Number(a?.examScheduleTimetableId || 0);
  const ttB = Number(b?.examScheduleTimetableId || 0);
  if (Number.isFinite(ttA) && Number.isFinite(ttB) && ttA !== ttB) {
    return ttB - ttA;
  }
  return 0;
}

function normalizeResultsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const schedules = (Array.isArray(raw.schedules) ? raw.schedules : [])
    .map((s) => ({
      examScheduleId: String(s.examScheduleId || ''),
      examName: toCleanString(s.ExamName ?? s.examName, 'Exam'),
      semesterName: toCleanString(s.semesterName, ''),
      resultDeclarationDate: toCleanString(s.resultDeclarationDate),
    }))
    .sort(compareExamSchedulesDesc);

  const rows = Array.isArray(raw.subjects) ? raw.subjects : [];
  const first = rows[0] || {};

  const subjects = rows.map((r) => ({
    subjectCode: toCleanString(r.subjectCode, ''),
    subjectName: toCleanString(r.subjectName, 'Subject'),
    internalMarks: toNullableNumber(r.InternalMarks),
    internalMax: toNullableNumber(r.int),
    internalPassing: toNullableNumber(r.intPassing),
    externalMarks: toNullableNumber(r.ExternalMarks),
    externalMax: toNullableNumber(r.ext),
    externalPassing: toNullableNumber(r.extPassing),
    totalMarks: toNullableNumber(r.internalExternalTotal),
    grade: toCleanString(r.Grade),
    pointer: toNullableNumber(r.Pointer),
    creditPoint: toNullableNumber(r.creditPoint),
    earnedCredit: toNullableNumber(r.earnedCredit),
    creditGrade: toNullableNumber(r.cg),
    status: toCleanString(r.status || r.resultStatus),
  }));

  const history = (Array.isArray(raw.history) ? raw.history : [])
    .map((h) => ({
      examScheduleId: String(h.examScheduleId || ''),
      examName: toCleanString(h.examName, 'Exam'),
      semesterName: toCleanString(h.semesterName, ''),
      resultDeclarationDate: toCleanString(h.resultDeclarationDate),
      sgpa: toNullableNumber(h.sgpa),
      cgpa: toNullableNumber(h.cgpa),
      percentage: toNullableNumber(h.percentage),
      obtainedMarks: toNullableNumber(h.obtainedMarks),
      outOfMarks: toNullableNumber(h.outOfMarks),
      status: toCleanString(h.status),
    }))
    .sort(compareExamSchedulesDesc);

  return {
    schedules,
    selectedSchedule: raw.selectedSchedule || schedules[0] || null,
    isHeld: Boolean(raw.isHeld),
    heldMessage: toCleanString(raw.heldMessage),
    student: rows.length
      ? {
          studentName: toCleanString(first.studentName),
          motherName: toCleanString(first.motherName),
          seatNo: toCleanString(first.seatNo),
          programName: toCleanString(first.programName),
        }
      : null,
    summary: rows.length
      ? {
          studentName: toCleanString(first.studentName),
          motherName: toCleanString(first.motherName),
          seatNo: toCleanString(first.seatNo),
          programName: toCleanString(first.programName),
          sgpa: toNullableNumber(first.sgpa),
          cgpa: toNullableNumber(first.cgpa),
          percentage: toNullableNumber(first.percentage),
          obtainedMarks: toNullableNumber(first.sgpaObtainedMarks),
          outOfMarks: toNullableNumber(first.outOff),
          creditsTotal: toNullableNumber(first.sgpaCreditPointTotal),
          totalCredits: toNullableNumber(first.sgpaCreditPointTotal),
          totalCreditGrade: toNullableNumber(first.cgTotal),
          creditsEarned: toNullableNumber(first.sgpaEarnedPointsTotal),
          status: toCleanString(first.resultStatus || first.status),
        }
      : null,
    subjects,
    history,
    lastSyncedAt: syncedAt,
  };
}

function normalizeAssignmentsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const items = (Array.isArray(raw.assignments) ? raw.assignments : []).map((a) => {
    const rawSub = toCleanString(a.submissionDate);
    const submitted = Boolean(rawSub && rawSub !== '0' && rawSub !== 'false');
    return {
      id: toCleanString(a.eDocId || a.docId || a.ESSDid, ''),
      subjectCode: toCleanString(a.subjectCode, ''),
      subjectName: toCleanString(a.subjectName, 'Subject'),
      title: toCleanString(a.assessmentName, 'Assessment'),
      type: toCleanString(a.evaluationParameterName, 'Evaluation'),
      fromDate: toCleanString(a.fromDate),
      toDate: toCleanString(a.ToDate),
      windowLabel: toCleanString(a.ToDateWithTime),
      startTime: toCleanString(a.startTime),
      endTime: toCleanString(a.endTime),
      submitted,
      submissionDate: submitted ? rawSub : null,
      remark: toCleanString(a.remark),
    };
  });

  return {
    term: raw.term || null,
    terms: Array.isArray(raw.terms) ? raw.terms : [],
    totalCount: items.length,
    submittedCount: items.filter((i) => i.submitted).length,
    pendingCount: items.filter((i) => !i.submitted).length,
    assignments: items,
    lastSyncedAt: syncedAt,
  };
}

function normalizeFeesResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const profile = raw.feeProfile || {};
  const structures = (Array.isArray(raw.structures) ? raw.structures : []).map((f) => {
    const payable = toSafeNumber(f.StudentPayable);
    const paid = toSafeNumber(f.StudentPaidNew ?? f.StudentPaid);
    return {
      feeItemId: String(f.feeItemId ?? ''),
      invoiceId: toCleanString(f.studentFeeInvoiceId, ''),
      name: toCleanString(f.feestructurename, 'Academic Fee'),
      year: toCleanString(f.year, ''),
      category: toCleanString(f.category),
      admissionType: toCleanString(f.Admissiontype),
      payable,
      paid,
      due: Math.max(0, payable - paid),
      sponsorshipReceivable: toSafeNumber(f.sponsorshiprecevable),
      sponsorshipReceived: toSafeNumber(f.sponsorshipreceived),
      concessionAmount: toSafeNumber(f.concessionAmount ?? f.concessionAmt),
      currency: toCleanString(f.currencyCode, 'INR'),
      isCurrent: Boolean(f.currentFeeStructre),
      registrationStatus: toCleanString(f.regFlag),
    };
  });

  const receipts = (Array.isArray(raw.bills) ? raw.bills : []).map((b) => ({
    studentBillId: String(b.studentBillId || ''),
    billNo: toCleanString(b.billNo, 'Receipt'),
    billDate: toCleanString(b.billDate || b.receiptdate),
    amount: toSafeNumber(b.amount),
    paymentMode: toCleanString(b.paymentMode, 'Online'),
    referenceNo: toCleanString(b.paymentDetails?.[0]?.chequeDDNo),
    description: toCleanString(b.desc),
  }));

  const totalPayable = structures.reduce((sum, s) => sum + s.payable, 0);
  const totalPaid = structures.reduce((sum, s) => sum + s.paid, 0);

  return {
    student: {
      name: toCleanString(profile.studentname),
      rollNumber: toCleanString(profile.rollNo),
      grNumber: toCleanString(profile.grNo),
      course: toCleanString(profile.coourseName),
      batch: toCleanString(profile.batch),
      semester: toCleanString(profile.semester),
      division: toCleanString(profile.division),
      admissionCategory: toCleanString(profile.admissioncategory),
      admissionType: toCleanString(profile.Admissiontype),
      status: toCleanString(profile.status),
    },
    totals: {
      payable: totalPayable,
      paid: totalPaid,
      due: Math.max(0, totalPayable - totalPaid),
      finesCount: Array.isArray(raw.fines) ? raw.fines.length : 0,
      currency: structures[0]?.currency || 'INR',
    },
    structures,
    receipts,
    lastSyncedAt: syncedAt,
  };
}

function normalizeTransactionsResponse(raw = [], syncedAt = new Date().toISOString()) {
  const transactions = (Array.isArray(raw) ? raw : []).map((t) => ({
    id: String(t.onlinePaymentTransactionId || t.transactionUniqueReference || ''),
    reference: toCleanString(t.transactionUniqueReference, ''),
    bankReferenceId: toCleanString(t.bankReferenceId),
    gatewayReferenceId: toCleanString(t.paymentGatewayReferenceId),
    amount: toNullableNumber(t.transactionAmount) ?? 0,
    category: toCleanString(t.transactionCategory, 'Fee Payment'),
    description: toCleanString(t.transactionDescription),
    status: toCleanString(t.transactionStatus, 'Unknown'),
    requestedAt: toCleanString(t.paymentRequestTime),
    respondedAt: toCleanString(t.paymentResponseTime),
    errorDescription: toCleanString(t.errorDescription),
  }));

  return {
    transactions,
    lastSyncedAt: syncedAt,
  };
}

function classifyCalendarEvent(title) {
  const lower = String(title || '').toLowerCase();
  if (lower.includes('weekly off') || lower.includes('week off')) {
    return 'weekly_off';
  }
  if (
    lower.includes('exam') ||
    lower.includes('viva') ||
    lower.includes('commencement') ||
    lower.includes('orientation') ||
    lower.includes('induction') ||
    lower.includes('submission') ||
    lower.includes('practical') ||
    lower.includes('term') ||
    lower.includes('academic')
  ) {
    return 'academic';
  }
  return 'holiday';
}

function normalizeUpdatesResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const rawEvents = Array.isArray(raw.events) ? raw.events : [];
  const rawTerms = Array.isArray(raw.terms) ? raw.terms : [];

  const events = rawEvents
    .map((e, idx) => {
      if (!e || typeof e !== 'object') return null;
      const title = toCleanString(e.eventName ?? e.title, 'Academic Event');
      const startDate = toCleanString(e.startDate);
      const endDate = toCleanString(e.endDate) || startDate;
      const category = classifyCalendarEvent(title);
      return {
        id: String(e.eventId ?? idx),
        title,
        startDate,
        endDate,
        color: toCleanString(e.color),
        category,
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));

  const byDate = {};
  for (const ev of events) {
    if (!ev.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(ev.startDate)) continue;
    const endStr = ev.endDate && /^\d{4}-\d{2}-\d{2}$/.test(ev.endDate) ? ev.endDate : ev.startDate;
    const startMs = Date.parse(`${ev.startDate}T00:00:00Z`);
    const endMs = Date.parse(`${endStr}T00:00:00Z`);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) continue;
    // Cap span at 60 days as a safety guard against malformed ranges.
    const maxDays = Math.min(60, Math.round((endMs - startMs) / 86400000));
    for (let d = 0; d <= maxDays; d++) {
      const cur = new Date(startMs + d * 86400000);
      const key = cur.toISOString().slice(0, 10);
      if (!byDate[key]) byDate[key] = [];
      byDate[key].push(ev);
    }
  }

  let weeklyOffCount = 0;
  let holidayCount = 0;
  let academicCount = 0;
  for (const ev of events) {
    if (ev.category === 'weekly_off') weeklyOffCount++;
    else if (ev.category === 'academic') academicCount++;
    else holidayCount++;
  }

  const terms = rawTerms.map((t) => ({
    termId: toCleanString(t.semesterId || ''),
    termName: toCleanString(t.terms2Name || t.termName || ''),
    isCurrent: Boolean(t.terms2Status),
    teachingStartDate: toCleanString(t.teachingStartDate || ''),
    teachingEndDate: toCleanString(t.teachingEndDate || ''),
  }));

  return {
    calendarMonth: raw.calendarMonth ?? null,
    calendarYear: raw.calendarYear ?? null,
    teachingPlanStartDate: toCleanString(raw.teachingPlanStartDate),
    teachingPlanEndDate: toCleanString(raw.teachingPlanEndDate),
    terms,
    events,
    byDate,
    summary: {
      totalEvents: events.length,
      weeklyOffCount,
      holidayCount,
      academicCount,
    },
    lastSyncedAt: syncedAt,
  };
}

function normalizeProfileResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const p = raw.personal || {};
  const q = raw.qualification || {};
  const a = raw.academic || {};

  const fullName = [p.firstName, p.middleName, p.lastName]
    .map((x) => toCleanString(x))
    .filter(Boolean)
    .join(' ');

  return {
    name: fullName || toCleanString(raw.fallbackName),
    rollNumber: toCleanString(p.rollNo || a.rollNo || p.studPCNumber),
    grNumber: toCleanString(a.studentUniqueId || p.registrationNo),
    universityPrn: toCleanString(p.uniPRNNo || p.uniRegiNo),
    email: toCleanString(p.alternetEmailID || p.personalEmailId),
    mobile: toCleanString(p.mobileNo),
    dob: toCleanString(p.dob),
    gender: toCleanString(p.Gender),
    bloodGroup: toCleanString(p.bloodGroup),
    category: toCleanString(p.categoryName),
    department: toCleanString(q.degreeName || q.degreeStreamName || a.courseName),
    courseCode: toCleanString(a.courseName),
    division: toCleanString(a.divisionName),
    batch: toCleanString(a.academicBatch),
    semester: toCleanString(a.semesterName || (q.currSem ? `Sem ${q.currSem}` : null)),
    totalSemesters: toNullableNumber(q.currTotalNoOfSem ?? q.currTotSem),
    passingYear: toCleanString(q.yearOfPassing),
    instituteName: toCleanString(q.instName, 'Vidyavardhini College of Engineering and Technology'),
    universityName: toCleanString(q.universityName, 'University of Mumbai'),
    lastSyncedAt: syncedAt,
  };
}

function normalizeOverviewResponse(raw = {}, syncedAt = new Date().toISOString()) {
  return {
    student: {
      name: toCleanString(raw.name),
      rollNumber: toCleanString(raw.rollNumber),
      department: toCleanString(raw.department),
      division: toCleanString(raw.division),
      batch: toCleanString(raw.batch),
      semester: toCleanString(raw.semester),
    },
    metrics: {
      overallAttendancePercentage: toNullableNumber(raw.overallAttendancePercentage),
      subjectCount: toNullableNumber(raw.subjectCount),
      latestSgpa: toNullableNumber(raw.latestSgpa),
      latestCgpa: toNullableNumber(raw.latestCgpa),
      latestResultExam: toCleanString(raw.latestResultExam),
      latestResultDeclarationDate: toCleanString(raw.latestResultDeclarationDate),
      pendingAssignmentsCount: toSafeNumber(raw.pendingAssignmentsCount),
    },
    upcomingAssignments: Array.isArray(raw.upcomingAssignments) ? raw.upcomingAssignments : [],
    availableFeatures: {
      attendance: true,
      subjects: true,
      syllabus: true,
      results: true,
      assignments: true,
      fees: true,
      transactions: true,
      receipts: true,
      updates: true,
      profile: true,
    },
    lastSyncedAt: syncedAt,
  };
}

function normalizeSubjectAttendanceLogsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const dailyLogs = {};
  const rawLogs = raw.dailyLogs && typeof raw.dailyLogs === 'object' ? raw.dailyLogs : {};

  for (const [dateKey, records] of Object.entries(rawLogs)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !Array.isArray(records)) continue;
    const normalized = records
      .filter((r) => r && (r.status === 'present' || r.status === 'absent'))
      .map((r, idx) => ({
        id: String(r.id || `${dateKey}-${idx}`),
        date: dateKey,
        status: r.status,
        time: toCleanString(r.time),
        type: toCleanString(r.type),
        sessionNo: toCleanString(r.sessionNo),
        faculty: toCleanString(r.faculty),
        remark: toCleanString(r.remark),
        subjectCode: toCleanString(r.subjectCode),
        subjectName: toCleanString(r.subjectName),
      }));
    if (normalized.length > 0) {
      dailyLogs[dateKey] = normalized;
    }
  }

  return {
    termId: toCleanString(raw.termId, ''),
    termName: toCleanString(raw.termName, ''),
    semesterStartDate: toCleanString(raw.semesterStartDate),
    semesterEndDate: toCleanString(raw.semesterEndDate),
    subjectCode: toCleanString(raw.subjectCode, ''),
    subjectName: toCleanString(raw.subjectName, ''),
    totalPresent: toSafeNumber(raw.totalPresent),
    totalAbsent: toSafeNumber(raw.totalAbsent),
    totalConducted: toSafeNumber(raw.totalConducted),
    dailyLogs,
    lastSyncedAt: syncedAt,
  };
}

function parseTimeToMinutes(timeStr) {
  if (!timeStr) return 0;
  const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return 0;
  let hours = Number(m[1]);
  const mins = Number(m[2]);
  const meridiem = m[3] ? m[3].toUpperCase() : null;
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  return hours * 60 + mins;
}

function normalizeTimetableDateKey(raw) {
  if (!raw) return null;
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const months = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const m = str.match(/^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})$/);
  if (m) {
    const mm = months[m[1].toLowerCase()];
    if (mm) return `${m[3]}-${mm}-${String(m[2]).padStart(2, '0')}`;
  }
  return null;
}

function normalizeTimetableResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const rawTerms = Array.isArray(raw.terms) ? raw.terms : [];
  const rawLectures = Array.isArray(raw.lectures) ? raw.lectures : [];

  const terms = rawTerms.map((t) => ({
    termId: toCleanString(t.semesterId || ''),
    termName: toCleanString(t.terms2Name || t.termName || ''),
    isCurrent: Boolean(t.terms2Status),
    teachingStartDate: normalizeTimetableDateKey(t.teachingStartDate) || toCleanString(t.teachingStartDate || ''),
    teachingEndDate: normalizeTimetableDateKey(t.teachingEndDate) || toCleanString(t.teachingEndDate || ''),
  }));

  const lectures = rawLectures
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null;
      const date =
        normalizeTimetableDateKey(item.lectureDateWithoutFormat) ||
        normalizeTimetableDateKey(item.lectureDate);
      if (!date) return null;

      const decodeText = (v) => {
        const s = toCleanString(v || '');
        if (!s || !s.includes('%')) return s;
        try {
          return toCleanString(decodeURIComponent(s));
        } catch {
          return s;
        }
      };

      const startTime = toCleanString(item.lectureStartTime || '');
      const endTime = toCleanString(item.lectureEndTime || '');
      const rawTopic = decodeText(item.chapterName || '');
      const topic = !rawTopic || rawTopic === '-' ? '' : rawTopic;
      const rawDesc = decodeText(item.guestLecDescription || '');
      const description = !rawDesc || rawDesc === '-' ? '' : rawDesc;

      const textDocs = Array.isArray(item.documents) ? item.documents : [];
      const uploadedDocs = Array.isArray(item.documentUpl) ? item.documentUpl : [];
      const sharedDocuments = [
        ...textDocs.map((d, dIdx) => ({
          id: toCleanString(d.eDocId || `txt-${dIdx}`),
          name: toCleanString(d.dName || 'Document'),
          ext: toCleanString(d.dext || ''),
          kind: 'text',
          downloadable: false,
        })),
        ...uploadedDocs.map((d, dIdx) => {
          const id = toCleanString(d.eDocPathId || `upl-${dIdx}`);
          const name = toCleanString(d.dName || 'Document');
          return {
            id,
            name,
            ext: toCleanString(d.dext || ''),
            kind: 'uploaded',
            downloadable: Boolean(d.eDocPathId),
          };
        }),
      ];

      return {
        id: `${date}-${startTime}-${toCleanString(item.subjectName || 'sub')}-${toCleanString(item.sessoionNo || idx)}-${idx}`,
        date,
        dateLabel: toCleanString(item.lectureDate || date),
        day: toCleanString(item.lectureDay || ''),
        startTime,
        endTime,
        startMinutes: parseTimeToMinutes(startTime),
        endMinutes: parseTimeToMinutes(endTime),
        sessionNo: toCleanString(item.sessoionNo || item.sessionNo || ''),
        subjectName: toCleanString(item.subjectName || 'Subject'),
        topic,
        classRoom: toCleanString(item.classRoom || ''),
        facultyName: toCleanString(item.facultyName || ''),
        description,
        sharedLink: toCleanString(item.sharedLink || ''),
        meetingLink:
          item.isWebConferenceAvailable === true || item.isWebConferenceAvailable === 'true'
            ? toCleanString(item.link || '')
            : '',
        sharedDocuments,
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.startMinutes !== b.startMinutes) return a.startMinutes - b.startMinutes;
      if (a.endMinutes !== b.endMinutes) return a.endMinutes - b.endMinutes;
      return String(a.sessionNo).localeCompare(String(b.sessionNo), undefined, { numeric: true });
    });

  const byDate = {};
  for (const lec of lectures) {
    if (!byDate[lec.date]) byDate[lec.date] = [];
    byDate[lec.date].push(lec);
  }

  return {
    termId: toCleanString(raw.termId || raw.selectedTerm?.semesterId || ''),
    termName: toCleanString(raw.selectedTerm?.terms2Name || ''),
    startDate: toCleanString(raw.startDate || ''),
    endDate: toCleanString(raw.endDate || ''),
    terms,
    lectures,
    byDate,
    summary: {
      totalLectures: lectures.length,
      activeDaysCount: Object.keys(byDate).length,
    },
    lastSyncedAt: syncedAt,
  };
}

function sanitizeBulletinHtml(rawHtml) {
  if (!rawHtml) return '';
  let html = String(rawHtml);
  // Remove dangerous or non-content tags completely with their inner content
  html = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*(script|style|iframe|object|embed|noscript|svg|form|input|button|textarea|select)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|meta|link|base)[^>]*\/?>/gi, '');

  // Strip inline event handlers (onClick, onload, etc.)
  html = html.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Sanitize href attributes: only allow http(s), mailto, tel
  html = html.replace(
    /(<a\b[^>]*?\bhref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (match, prefix, dq, sq, bare) => {
      const url = (dq ?? sq ?? bare ?? '').trim();
      if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) {
        return `${prefix}"${url.replace(/"/g, '&quot;')}"`;
      }
      return `${prefix}"#"`;
    }
  );

  // Remove leading "New Post:" boilerplate if it's the very first text block
  html = html.replace(/^\s*(?:<(?:p|div|strong|b|span)[^>]*>\s*)*New Post\s*:?\s*(?:<\/(?:p|div|strong|b|span)>\s*)*(?:<br\s*\/?>\s*)*/i, '');

  return html.trim();
}

function decodeBulletinHtml(raw) {
  if (!raw) return { title: 'Bulletin Post', body: '', bodyHtml: '', links: [] };
  let decoded = String(raw);
  if (decoded.includes('%')) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep original string if '%' is literal.
    }
  }

  const bodyHtml = sanitizeBulletinHtml(decoded);

  const links = [];
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let lm;
  while ((lm = linkRegex.exec(bodyHtml)) !== null) {
    const url = lm[1].trim();
    const label = lm[2].replace(/<[^>]+>/g, '').trim() || url;
    if (/^https?:\/\//i.test(url)) {
      links.push({ label, url });
    }
  }

  // Convert HTML tables cleanly for plain-text fallback so cells stay on the same row
  const withReadableTables = bodyHtml.replace(
    /<table\b[^>]*>([\s\S]*?)<\/table>/gi,
    (_, tableInner) => {
      const rows = [];
      const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
      let trMatch;
      while ((trMatch = trRegex.exec(tableInner)) !== null) {
        const cells = [];
        const cellRegex = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
        let cellMatch;
        while ((cellMatch = cellRegex.exec(trMatch[1])) !== null) {
          const cellText = cellMatch[1]
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (cellText) cells.push(cellText);
        }
        if (cells.length > 0) rows.push(cells.join(' | '));
      }
      return rows.length > 0 ? `\n${rows.join('\n')}\n` : '\n';
    }
  );

  const textWithBreaks = withReadableTables
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  const lines = textWithBreaks
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .filter((l) => !/^New Post:?$/i.test(l));

  const title = lines[0] || 'Bulletin Post';
  const body = lines.join('\n\n');
  return { title, body, bodyHtml, links };
}

function parseBulletinTimestampMs(dateStr, timeStr) {
  const combined = `${String(dateStr || '').trim()} ${String(timeStr || '').trim()}`.trim();
  if (!combined) return 0;
  const parsed = Date.parse(combined);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function normalizeBulletinBoardResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const rawPosts = Array.isArray(raw.posts) ? raw.posts : [];
  const authorPhotos = raw.authorPhotos && typeof raw.authorPhotos === 'object' ? raw.authorPhotos : {};

  const posts = rawPosts
    .map((p, idx) => {
      if (!p || typeof p !== 'object') return null;
      const postId = toCleanString(p.alumniRingPostId || p.alumniRingPostDetailId || `post-${idx}`);
      const userId = toCleanString(p.userId || p.id || '');
      const author = toCleanString(p.name || 'VCET Faculty');
      const date = toCleanString(p.date || '');
      const time = toCleanString(p.time || '');
      const dateLabel = [date, time].filter(Boolean).join(' · ') || null;
      const timestampMs = parseBulletinTimestampMs(date, time);
      const { title, body, bodyHtml, links } = decodeBulletinHtml(p.description);

      const rawAtts = Array.isArray(p.attachments) ? p.attachments : [];
      const attachments = rawAtts
        .map((a, aIdx) => {
          if (!a || typeof a !== 'object') return null;
          const id = toCleanString(a.eDocId || a.documentId || `att-${aIdx}`);
          const name = toCleanString(a.name || `Attachment_${aIdx + 1}`);
          const ext = toCleanString(a.type || '').toLowerCase();
          return {
            id,
            name,
            ext,
            isPdf: ext === 'pdf' || name.toLowerCase().endsWith('.pdf'),
            downloadable: Boolean(a.eDocId),
          };
        })
        .filter(Boolean);

      return {
        id: postId,
        author,
        authorId: userId,
        authorPhotoUrl: userId && authorPhotos[userId] ? authorPhotos[userId] : null,
        date: dateLabel,
        rawDate: date,
        rawTime: time,
        timestampMs,
        title,
        body,
        bodyHtml,
        isNew: Boolean(p.latestPost),
        links,
        attachments,
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
      return Number(b.id || 0) - Number(a.id || 0);
    });

  return {
    posts,
    totalCount: posts.length,
    lastSyncedAt: syncedAt,
  };
}

function parseJunoQuizDateTime(raw) {
  if (!raw) return null;
  const clean = String(raw)
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Format 1: "06 Aug, 2026 (04:55 PM)"
  const m1 = clean.match(/^(\d{1,2})\s+([A-Za-z]{3}),?\s+(\d{4})\s*\((\d{1,2}):(\d{2})\s*(AM|PM)\)$/i);
  if (m1) {
    const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    const mon = months[m1[2].toLowerCase()];
    if (mon === undefined) return null;
    let hr = Number(m1[4]);
    const min = Number(m1[5]);
    const ampm = m1[6].toUpperCase();
    if (ampm === 'PM' && hr < 12) hr += 12;
    if (ampm === 'AM' && hr === 12) hr = 0;
    // Construct IST timestamp (UTC+05:30)
    return Date.UTC(Number(m1[3]), mon, Number(m1[1]), hr, min) - 330 * 60 * 1000;
  }
  // Format 2: "2026/12/20 20:05"
  const m2 = clean.match(/^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})$/);
  if (m2) {
    return Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]), Number(m2[4]), Number(m2[5])) - 330 * 60 * 1000;
  }
  return null;
}

function normalizeQuizzesResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const termsList = normalizeTermsResponse(raw.terms || []);
  const activeTerm = termsList.find((t) => t.isCurrent) || termsList[termsList.length - 1] || null;
  const rawTerm = raw.term || null;
  const term = rawTerm
    ? {
        termId: String(rawTerm.termId ?? rawTerm.semesterId ?? ''),
        semesterName: toCleanString(rawTerm.semesterName ?? rawTerm.terms2Name, 'Current Semester'),
      }
    : activeTerm;

  const seenIds = new Set();
  const quizzes = (Array.isArray(raw.quizzes) ? raw.quizzes : [])
    .map((q) => {
      const id = String(
        q.testSettingStudentConfigId || q.testSettingConfigId || q.testSettingId || ''
      ).trim();
      if (!id || seenIds.has(id)) return null;
      seenIds.add(id);

      const scheduleRaw = String(q.testSchedule || '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const parts = scheduleRaw.split(/\s+to\s+/i);
      const startDateText = parts[0] ? parts[0].trim() : null;
      const endDateText = parts[1] ? parts[1].trim() : null;

      const startTs = parseJunoQuizDateTime(startDateText);
      const endTs = parseJunoQuizDateTime(endDateText);
      const nowTs = parseJunoQuizDateTime(q.currentDateTime) ?? Date.now();

      const rawStatus = toCleanString(q.testStatus, '');
      let status = 'expired';
      if (rawStatus) {
        status = 'completed';
      } else if (startTs !== null && nowTs < startTs) {
        status = 'upcoming';
      } else if (endTs !== null && nowTs <= endTs && (startTs === null || nowTs >= startTs)) {
        status = 'active';
      } else {
        status = 'expired';
      }

      const header = q._scoreHeader || null;
      const maxMarks = toNullableNumber(header?.testTotalMarks ?? q.totalMarks);
      const obtainedMarks =
        status === 'completed' && header?.showToStudent !== false
          ? toNullableNumber(header?.totalObtainMarks)
          : null;
      const passingMarks = toNullableNumber(header?.testPassingMarks ?? q.passingMarks);
      const totalQuestions = toNullableNumber(q._totalQuestions);
      const correctCount = toNullableNumber(q._correctCount);
      const wrongCount = toNullableNumber(q._wrongCount);
      const skippedCount = toNullableNumber(q._skippedCount);
      const percentage =
        obtainedMarks !== null && maxMarks !== null && maxMarks > 0
          ? Number(((obtainedMarks / maxMarks) * 100).toFixed(1))
          : null;
      const passed =
        obtainedMarks !== null && passingMarks !== null ? obtainedMarks >= passingMarks : null;

      return {
        id,
        testSettingId: String(q.testSettingId || ''),
        testConfigId: String(q.testSettingConfigId || ''),
        title: toCleanString(q.testName, 'Quiz'),
        subjectName: toCleanString(q._subjectName, 'Subject'),
        subjectCode: toCleanString(q._subjectCode),
        subBatchId: toCleanString(q._subBatchId),
        semesterName: toCleanString(q._semesterName),
        termId: toCleanString(q._termId),
        startDate: startDateText,
        deadline: endDateText,
        startTimestampMs: startTs,
        deadlineTimestampMs: endTs,
        durationMinutes: toNullableNumber(q.testDuration),
        totalQuestions,
        maxMarks,
        obtainedMarks,
        passingMarks,
        correctCount,
        wrongCount,
        skippedCount,
        percentage,
        passed,
        negativeMarksPercent: toNullableNumber(q.testSkippedNegativeMarks),
        level: toCleanString(q.testLevel),
        attemptStatus: rawStatus ? 'Submitted' : status === 'expired' ? 'Expired' : 'Not Attempted',
        status,
        scorePublished: String(q.publishToStudent || '').toLowerCase() === 'true',
        resultAvailable: status === 'completed' && obtainedMarks !== null,
        aiProtected: Boolean(q.aiProtected),
      };
    })
    .filter(Boolean);

  const statusOrder = { active: 0, upcoming: 1, completed: 2, expired: 3 };
  quizzes.sort((a, b) => {
    const oa = statusOrder[a.status] ?? 4;
    const ob = statusOrder[b.status] ?? 4;
    if (oa !== ob) return oa - ob;
    const ta = a.deadlineTimestampMs ?? a.startTimestampMs ?? 0;
    const tb = b.deadlineTimestampMs ?? b.startTimestampMs ?? 0;
    return tb - ta;
  });

  const toAttemptCount = quizzes.filter((q) => q.status === 'active' || q.status === 'upcoming').length;
  const attemptedCount = quizzes.filter((q) => q.status === 'completed' || q.status === 'expired').length;

  return {
    term,
    terms: termsList,
    quizzes,
    counts: {
      total: quizzes.length,
      toAttempt: toAttemptCount,
      attempted: attemptedCount,
      upcoming: quizzes.filter((q) => q.status === 'upcoming').length,
      active: quizzes.filter((q) => q.status === 'active').length,
      completed: quizzes.filter((q) => q.status === 'completed').length,
      expired: quizzes.filter((q) => q.status === 'expired').length,
    },
    lastSyncedAt: syncedAt,
  };
}

module.exports = {
  normalizeAttendanceResponse,
  normalizeSubjectAttendanceLogsResponse,
  normalizeSubject,
  computePercentage,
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
  compareExamSchedulesDesc,
  normalizeBulletinBoardResponse,
  normalizeQuizzesResponse,
};
