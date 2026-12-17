/**
 * Normalizes raw VCET ERP payloads into a stable, read-only JSON contract
 * consumed by the UniFiX mobile client.
 */

function toSafeNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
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
      name: String(studentRaw.name ?? '').trim() || null,
      rollNumber: String(studentRaw.rollNumber ?? '').trim() || null,
      department: String(studentRaw.department ?? '').trim() || null,
      semester: String(studentRaw.semester ?? '').trim() || null,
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

module.exports = {
  normalizeAttendanceResponse,
  normalizeSubject,
  computePercentage,
};
