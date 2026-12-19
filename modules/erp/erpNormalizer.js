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

function normalizeResultsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const schedules = (Array.isArray(raw.schedules) ? raw.schedules : []).map((s) => ({
    examScheduleId: String(s.examScheduleId || ''),
    examName: toCleanString(s.ExamName ?? s.examName, 'Exam'),
    semesterName: toCleanString(s.semesterName, ''),
    resultDeclarationDate: toCleanString(s.resultDeclarationDate),
  }));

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
    status: toCleanString(r.status || r.resultStatus),
  }));

  const history = (Array.isArray(raw.history) ? raw.history : []).map((h) => ({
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
  }));

  return {
    schedules,
    selectedSchedule: raw.selectedSchedule || schedules[0] || null,
    isHeld: Boolean(raw.isHeld),
    heldMessage: toCleanString(raw.heldMessage),
    summary: rows.length
      ? {
          studentName: toCleanString(first.studentName),
          seatNo: toCleanString(first.seatNo),
          programName: toCleanString(first.programName),
          sgpa: toNullableNumber(first.sgpa),
          cgpa: toNullableNumber(first.cgpa),
          percentage: toNullableNumber(first.percentage),
          obtainedMarks: toNullableNumber(first.sgpaObtainedMarks),
          outOfMarks: toNullableNumber(first.outOff),
          creditsTotal: toNullableNumber(first.sgpaCreditPointTotal),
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

function normalizeUpdatesResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const announcements = (Array.isArray(raw.announcements) ? raw.announcements : []).map((a, idx) => ({
    id: String(a.announcementId ?? a.id ?? idx),
    title: toCleanString(a.title ?? a.subject ?? a.announcementTitle, 'Announcement'),
    body: toCleanString(a.description ?? a.message ?? a.announcementDesc, ''),
    date: toCleanString(a.date ?? a.createdDate ?? a.publishedDate),
    postedBy: toCleanString(a.postedBy ?? a.facultyName),
  }));

  const messages = (Array.isArray(raw.messages) ? raw.messages : []).map((m, idx) => ({
    id: String(m.messageId ?? m.id ?? idx),
    title: toCleanString(m.subject ?? m.title, 'Message'),
    body: toCleanString(m.message ?? m.description, ''),
    date: toCleanString(m.date ?? m.sentDate),
    sender: toCleanString(m.senderName ?? m.from),
  }));

  const events = (Array.isArray(raw.events) ? raw.events : []).map((e, idx) => ({
    id: String(e.eventId ?? idx),
    title: toCleanString(e.eventName ?? e.title, 'Academic Event'),
    startDate: toCleanString(e.startDate),
    endDate: toCleanString(e.endDate),
    color: toCleanString(e.color),
  }));

  return {
    unreadAnnouncementsCount: toSafeNumber(raw.unreadAnnouncementsCount),
    announcements,
    messages,
    calendarMonth: raw.calendarMonth ?? null,
    calendarYear: raw.calendarYear ?? null,
    events,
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
      pendingAssignmentsCount: toSafeNumber(raw.pendingAssignmentsCount),
      unreadAnnouncementsCount: toSafeNumber(raw.unreadAnnouncementsCount),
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
};
