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

function normalizeDocumentsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const officeRequests = Array.isArray(raw.officeRequests) ? raw.officeRequests : [];
  const officeDocTypes = Array.isArray(raw.officeDocTypes) ? raw.officeDocTypes : [];
  const dmsContents = raw.dmsContents && typeof raw.dmsContents === 'object' ? raw.dmsContents : {};
  const dmsFolders = Array.isArray(dmsContents.folders) ? dmsContents.folders : [];
  const dmsUploadedFiles = Array.isArray(dmsContents.uploadedFiles) ? dmsContents.uploadedFiles : [];
  const dmsTextFiles = Array.isArray(dmsContents.textFiles) ? dmsContents.textFiles : [];
  const dmsShared = Array.isArray(raw.dmsShared) ? raw.dmsShared : [];
  const dmsUploadedDirect = Array.isArray(raw.dmsUploaded) ? raw.dmsUploaded : [];
  const terms = Array.isArray(raw.terms) ? raw.terms : [];

  const documents = [];
  const seenKeys = new Set();

  const pushDoc = (doc) => {
    const key = `${doc.source}:${doc.id}:${doc.fileName}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    documents.push(doc);
  };

  for (let i = 0; i < officeRequests.length; i++) {
    const r = officeRequests[i] || {};
    const formatId = toCleanString(r.studentofficedocformatId || r.studentOfficeDocFormatId || r.id || '');
    const docId = toCleanString(r.studentOfficeDocId || r.docId || formatId || `office-${i}`);
    const title = toCleanString(r.documentTypeName || r.docTypeName || r.documentName || r.title || 'Office Document');
    const fileName = toCleanString(r.fileName || r.documentName || `${title.replace(/\s+/g, '_')}.pdf`);
    const status = toCleanString(r.status || r.requestStatus || r.approvalStatus || 'Requested');
    const academicYear = toCleanString(r.academicYear || r.sessionName || r.termName || '');
    const date = toCleanString(r.requestDate || r.createdDate || r.addedOn || '');

    pushDoc({
      id: docId,
      title,
      category: 'Office Requests',
      documentType: 'Office Letter',
      academicYear: academicYear || 'General',
      termName: toCleanString(r.semesterName || r.termName || ''),
      status,
      date,
      fileName,
      mimeType: 'application/pdf',
      source: 'office',
      downloadable: Boolean(formatId),
      downloadParams: formatId ? { source: 'office', id: formatId, name: fileName } : null,
      sizeLabel: '',
    });
  }

  const normalizeDmsFile = (f, idx, categoryLabel) => {
    const docPathId = toCleanString(f.eDocPathId || f.documentPathId || f.docId || f.id || '');
    const fileName = toCleanString(f.name || f.fileName || f.documentName || `Document_${idx + 1}.pdf`);
    const lowerName = fileName.toLowerCase();
    const isPdf = lowerName.endsWith('.pdf');
    const mimeType = isPdf ? 'application/pdf' : 'application/octet-stream';
    const academicYear = toCleanString(f.academicYear || f.sessionName || '');
    const date = toCleanString(f.uploadedDate || f.createdDate || f.addedOn || '');

    pushDoc({
      id: docPathId || `dms-${categoryLabel}-${idx}`,
      title: toCleanString(f.title || f.documentName || fileName),
      category: categoryLabel,
      documentType: isPdf ? 'PDF Document' : 'File',
      academicYear: academicYear || 'General',
      termName: toCleanString(f.semesterName || f.termName || ''),
      status: 'Available',
      date,
      fileName,
      mimeType,
      source: 'dms',
      downloadable: Boolean(docPathId),
      downloadParams: docPathId
        ? { source: 'dms', id: docPathId, type: 'UPLOADED', name: fileName }
        : null,
      sizeLabel: toCleanString(f.fileSize || f.size || ''),
    });
  };

  dmsUploadedFiles.forEach((f, idx) => normalizeDmsFile(f, idx, 'My Files (DMS)'));
  dmsUploadedDirect.forEach((f, idx) => normalizeDmsFile(f, idx, 'My Files (DMS)'));

  for (let i = 0; i < dmsTextFiles.length; i++) {
    const t = dmsTextFiles[i] || {};
    const id = toCleanString(t.id || t.textDocId || `text-${i}`);
    const title = toCleanString(t.name || t.title || 'Text Note');
    pushDoc({
      id,
      title,
      category: 'My Files (DMS)',
      documentType: 'Note',
      academicYear: 'General',
      termName: '',
      status: 'Available',
      date: toCleanString(t.createdDate || t.addedOn || ''),
      fileName: `${title}.txt`,
      mimeType: 'text/plain',
      source: 'dms',
      downloadable: false,
      downloadParams: null,
      sizeLabel: '',
    });
  }

  for (const sharedBlock of dmsShared) {
    if (!sharedBlock || typeof sharedBlock !== 'object') continue;
    const pathFiles = Array.isArray(sharedBlock.path) ? sharedBlock.path : [];
    const sharedDocs = Array.isArray(sharedBlock.documents) ? sharedBlock.documents : [];
    pathFiles.forEach((f, idx) => normalizeDmsFile(f, idx, 'Shared Documents'));
    sharedDocs.forEach((f, idx) => normalizeDmsFile(f, idx, 'Shared Documents'));
  }

  const folders = dmsFolders.map((folder, idx) => ({
    id: toCleanString(folder.categoryId || folder.id || `folder-${idx}`),
    name: toCleanString(folder.categoryName || folder.name || `Folder ${idx + 1}`),
    parentId: toCleanString(folder.parentCategoryId || raw.categoryId || '0'),
    isShared: Boolean(folder.isShared),
  }));

  const normalizedDocTypes = officeDocTypes.map((dt, idx) => ({
    id: toCleanString(dt.docTypeId || dt.id || `type-${idx}`),
    name: toCleanString(dt.docTypeName || dt.name || 'Document Type'),
    amount: toSafeNumber(dt.amount || dt.docAmount),
  }));

  const categoryCounts = new Map([
    ['All', documents.length],
    ['Office Requests', 0],
    ['My Files (DMS)', 0],
    ['Shared Documents', 0],
  ]);
  for (const doc of documents) {
    categoryCounts.set(doc.category, (categoryCounts.get(doc.category) || 0) + 1);
  }
  const categories = Array.from(categoryCounts.entries()).map(([name, count]) => ({
    id: name,
    name,
    count,
  }));

  const yearSet = new Set(['All']);
  for (const t of terms) {
    const label = toCleanString(t.academicYear || t.sessionName || t.semesterName || t.termName || '');
    if (label) yearSet.add(label);
  }
  for (const doc of documents) {
    if (doc.academicYear && doc.academicYear !== 'General') {
      yearSet.add(doc.academicYear);
    }
  }

  return {
    categoryId: toCleanString(raw.categoryId || '0'),
    categories,
    academicYears: Array.from(yearSet),
    documents,
    folders,
    officeDocTypes: normalizedDocTypes,
    summary: {
      totalDocuments: documents.length,
      officeRequestsCount: categoryCounts.get('Office Requests') || 0,
      dmsFilesCount: categoryCounts.get('My Files (DMS)') || 0,
      sharedFilesCount: categoryCounts.get('Shared Documents') || 0,
      foldersCount: folders.length,
    },
    lastSyncedAt: syncedAt,
  };
}

function normalizeHallTicketsResponse(raw = {}, syncedAt = new Date().toISOString()) {
  const schedules = Array.isArray(raw.schedules) ? raw.schedules : [];
  const selected = raw.selectedSchedule || null;
  const details = raw.hallTicketDetails && typeof raw.hallTicketDetails === 'object' ? raw.hallTicketDetails : null;

  let available = false;
  let eligible = false;
  let message = 'Hall ticket is not published yet for this examination.';
  let minRequiredAttendance = null;
  let examScheduleSyllabusId = selected?.universitySyllabusId || '';
  let semesterId = selected?.semesterId || '';
  let isHandicapExam = Boolean(selected?.isHandicapExam);
  let instituteId = '';

  if (schedules.length === 0) {
    message = 'No examination schedules are currently available on your ERP account.';
  } else if (details) {
    const canPrint = Boolean(details.printHallTicket);
    const attendanceOk = details.isRestrictionConfigInExamAttendence !== false;
    minRequiredAttendance =
      details.minRequiredAttendance !== undefined && details.minRequiredAttendance !== null
        ? toSafeNumber(details.minRequiredAttendance)
        : null;
    examScheduleSyllabusId = toCleanString(details.examScheduleSyllabusId || examScheduleSyllabusId);
    semesterId = toCleanString(details.semesterId || semesterId);
    isHandicapExam = details.isHandicapExam === true || details.isHandicapExam === 'true' || isHandicapExam;
    instituteId = toCleanString(details.instituteId || '');

    if (!canPrint) {
      available = false;
      eligible = false;
      message = 'Hall ticket is not enabled for printing for this examination.';
    } else if (!attendanceOk) {
      available = true;
      eligible = false;
      message =
        minRequiredAttendance !== null
          ? `Hall ticket download is restricted because your attendance is below ${minRequiredAttendance}%.`
          : 'Hall ticket download is restricted due to attendance requirements.';
    } else {
      available = true;
      eligible = Boolean(selected?.examScheduleId && examScheduleSyllabusId && semesterId);
      message = eligible
        ? 'Hall ticket is ready to view and download.'
        : 'Hall ticket metadata is incomplete on the ERP portal.';
    }
  } else if (selected && !selected.isActiveWindow) {
    message = `Hall ticket window for ${selected.examName || 'this examination'} is not active right now.`;
  }

  return {
    schedules: schedules.map((s) => ({
      examScheduleId: toCleanString(s.examScheduleId || ''),
      examName: toCleanString(s.examName || 'Exam'),
      semesterId: toCleanString(s.semesterId || ''),
      semesterName: toCleanString(s.semesterName || ''),
      courseName: toCleanString(s.courseName || ''),
      isActiveWindow: Boolean(s.isActiveWindow),
      isHandicapExam: Boolean(s.isHandicapExam),
      resultDeclarationDate: toCleanString(s.resultDeclarationDate || ''),
    })),
    selectedSchedule: selected
      ? {
          examScheduleId: toCleanString(selected.examScheduleId || ''),
          examName: toCleanString(selected.examName || 'Exam'),
          semesterId: toCleanString(selected.semesterId || ''),
          semesterName: toCleanString(selected.semesterName || ''),
          isActiveWindow: Boolean(selected.isActiveWindow),
        }
      : null,
    status: {
      available,
      eligible,
      message,
      minRequiredAttendance,
      examScheduleId: toCleanString(selected?.examScheduleId || ''),
      examScheduleSyllabusId,
      semesterId,
      isHandicapExam,
      instituteId,
    },
    summary: {
      activeWindowCount: toSafeNumber(raw.activeWindowCount),
      totalSchedulesCount: schedules.length,
    },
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

function decodeBulletinHtml(raw) {
  if (!raw) return { title: 'Bulletin Post', body: '', links: [] };
  let decoded = String(raw);
  if (decoded.includes('%')) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep original string if '%' is literal.
    }
  }

  const links = [];
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let lm;
  while ((lm = linkRegex.exec(decoded)) !== null) {
    const url = lm[1].trim();
    const label = lm[2].replace(/<[^>]+>/g, '').trim() || url;
    if (/^https?:\/\//i.test(url)) {
      links.push({ label, url });
    }
  }

  const textWithBreaks = decoded
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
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
  return { title, body, links };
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
      const { title, body, links } = decodeBulletinHtml(p.description);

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
  normalizeDocumentsResponse,
  normalizeHallTicketsResponse,
  normalizeTimetableResponse,
  compareExamSchedulesDesc,
  normalizeBulletinBoardResponse,
};
