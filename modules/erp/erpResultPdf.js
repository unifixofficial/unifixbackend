/**
 * Pure-Node A4 Landscape PDF 1.4 generator for unofficial VCET ERP result copies.
 * Zero external dependencies; renders a crisp, light-themed table matching the
 * VCET JUNO autonomous student result layout.
 */

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MARGIN_X = 28;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 785.89 pt

function pdfSafeText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .trim();
}

function fmtNum(val, decimals = 2) {
  if (val === null || val === undefined || val === '') return '-';
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val);
  return n.toFixed(decimals);
}

function fitText(text, maxChars) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 3))}...`;
}

function wrapText(text, maxChars) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function buildResultPdfBuffer(result) {
  const cmds = [];
  const push = (line) => cmds.push(line);

  const setFillRgb = (r, g, b) => push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
  const setStrokeRgb = (r, g, b) => push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
  const drawRect = (x, yBottom, w, h, fillRgb, strokeRgb, lineWidth = 0.6) => {
    if (fillRgb && strokeRgb) {
      setFillRgb(...fillRgb);
      setStrokeRgb(...strokeRgb);
      push(`${lineWidth} w ${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re B`);
    } else if (fillRgb) {
      setFillRgb(...fillRgb);
      push(`${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    } else if (strokeRgb) {
      setStrokeRgb(...strokeRgb);
      push(`${lineWidth} w ${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
    }
  };

  const drawText = (text, x, yBaseline, font = 'F1', size = 8.5, rgb = [0.1, 0.12, 0.16]) => {
    const safe = pdfSafeText(text);
    if (!safe) return;
    setFillRgb(...rgb);
    push(`BT /${font} ${size} Tf ${x.toFixed(2)} ${yBaseline.toFixed(2)} Td (${safe}) Tj ET`);
  };

  const approxTextWidth = (text, size) => String(text || '').length * size * 0.5;
  const drawCenteredText = (text, xCenter, yBaseline, font = 'F1', size = 8.5, rgb) => {
    const w = approxTextWidth(text, size);
    drawText(text, xCenter - w / 2, yBaseline, font, size, rgb);
  };
  const drawRightText = (text, xRight, yBaseline, font = 'F1', size = 8.5, rgb) => {
    const w = approxTextWidth(text, size);
    drawText(text, xRight - w, yBaseline, font, size, rgb);
  };

  const BLUE = [0.118, 0.353, 0.659];
  const TEAL = [0.192, 0.522, 0.678];
  const GREEN = [0.149, 0.529, 0.298];
  const RED = [0.78, 0.18, 0.18];
  const DARK = [0.09, 0.11, 0.14];
  const MUTED = [0.35, 0.39, 0.45];
  const BORDER = [0.84, 0.86, 0.89];
  const HEADER_BG = [0.965, 0.973, 0.984];
  const ALT_ROW_BG = [0.985, 0.988, 0.992];
  const WHITE = [1, 1, 1];
  const AMBER_BG = [0.996, 0.953, 0.78];
  const AMBER_TXT = [0.573, 0.251, 0.055];

  // Page background (light document)
  drawRect(0, 0, PAGE_W, PAGE_H, WHITE, null);

  let yTop = PAGE_H - 24;

  // Unofficial Result Copy Banner
  drawRect(MARGIN_X, yTop - 16, CONTENT_W, 16, AMBER_BG, [0.96, 0.82, 0.45], 0.5);
  drawCenteredText(
    'UNOFFICIAL RESULT COPY - GENERATED FROM VCET ERP (FOR REFERENCE ONLY)',
    PAGE_W / 2,
    yTop - 11.5,
    'F2',
    7.5,
    AMBER_TXT
  );
  yTop -= 22;

  // College Header Box
  const programName = result.student?.programName || result.student?.department || 'Engineering';
  drawRect(MARGIN_X, yTop - 44, CONTENT_W, 44, HEADER_BG, BORDER, 0.6);
  drawCenteredText('Vidyavardhini', PAGE_W / 2, yTop - 14, 'F2', 9.5, BLUE);
  drawCenteredText(
    'Vidyavardhini Campus, KT Marg, Vasai Road West',
    PAGE_W / 2,
    yTop - 26,
    'F2',
    8.5,
    BLUE
  );
  drawCenteredText(`[ ${programName} ]`, PAGE_W / 2, yTop - 38, 'F2', 8.5, DARK);
  yTop -= 50;

  // Student & Exam Metadata Table (2 rows x 4 cols)
  const metaCols = [105, 290, 105, CONTENT_W - 500];
  const metaRows = [
    [
      { text: 'Student Name', font: 'F2', color: BLUE },
      { text: result.student?.studentName || '-', font: 'F2', color: DARK },
      { text: 'Exam Name', font: 'F2', color: BLUE },
      {
        text: `${result.selectedSchedule?.examName || '-'}${
          result.selectedSchedule?.semesterName ? ` ( Term - ${result.selectedSchedule.semesterName} )` : ''
        }`,
        font: 'F2',
        color: DARK,
      },
    ],
    [
      { text: 'Mother Name', font: 'F2', color: BLUE },
      { text: result.student?.motherName || '-', font: 'F2', color: DARK },
      { text: 'Seat No.', font: 'F2', color: BLUE },
      { text: result.student?.seatNo || '-', font: 'F2', color: DARK },
    ],
  ];

  const metaRowH = 20;
  for (const row of metaRows) {
    let x = MARGIN_X;
    for (let c = 0; c < 4; c++) {
      const w = metaCols[c];
      drawRect(x, yTop - metaRowH, w, metaRowH, WHITE, BORDER, 0.5);
      drawText(fitText(row[c].text, Math.floor(w / 4.8)), x + 6, yTop - 13, row[c].font, 8, row[c].color);
      x += w;
    }
    yTop -= metaRowH;
  }

  // 10-Column Marks Table
  const cols = [
    { label: 'Sr.No', w: 34, align: 'right' },
    { label: 'Course Code', w: 72, align: 'left' },
    { label: 'Course', w: 224, align: 'left' },
    { label: 'Internal Marks', w: 68, align: 'right' },
    { label: 'External Marks', w: 68, align: 'right' },
    { label: 'Total Marks', w: 72, align: 'right' },
    { label: 'Credit Point (C)', w: 68, align: 'right' },
    { label: 'Grade', w: 48, align: 'center' },
    { label: 'Pointer (G)', w: 58, align: 'right' },
    { label: 'Credit Grade (C*G)', w: CONTENT_W - 712, align: 'right' },
  ];

  const tblHeadH = 26;
  let hx = MARGIN_X;
  for (const col of cols) {
    drawRect(hx, yTop - tblHeadH, col.w, tblHeadH, HEADER_BG, BORDER, 0.5);
    const words = col.label.split(' ');
    if (words.length >= 2 && col.w < 85) {
      const mid = Math.ceil(words.length / 2);
      drawCenteredText(words.slice(0, mid).join(' '), hx + col.w / 2, yTop - 10.5, 'F2', 7.5, BLUE);
      drawCenteredText(words.slice(mid).join(' '), hx + col.w / 2, yTop - 20.5, 'F2', 7.5, BLUE);
    } else {
      drawCenteredText(col.label, hx + col.w / 2, yTop - 15.5, 'F2', 7.5, BLUE);
    }
    hx += col.w;
  }
  yTop -= tblHeadH;

  const subjects = Array.isArray(result.subjects) ? result.subjects : [];
  for (let i = 0; i < subjects.length; i++) {
    const sub = subjects[i];
    const courseLines = wrapText(sub.subjectName || 'Subject', 44).slice(0, 2);
    const hasSubCodeNote = sub.internalMax !== null || sub.externalMax !== null;
    const rowH = courseLines.length > 1 || hasSubCodeNote ? 24 : 18;
    const bg = i % 2 === 1 ? ALT_ROW_BG : WHITE;

    const cgVal =
      sub.creditGrade !== null && sub.creditGrade !== undefined
        ? sub.creditGrade
        : sub.creditPoint !== null && sub.pointer !== null
        ? sub.creditPoint * sub.pointer
        : null;

    let rx = MARGIN_X;
    for (let c = 0; c < cols.length; c++) {
      drawRect(rx, yTop - rowH, cols[c].w, rowH, bg, BORDER, 0.45);
      rx += cols[c].w;
    }

    rx = MARGIN_X;
    const baseLine = yTop - (rowH > 18 ? 10 : 12);

    // 0: Sr.No
    drawRightText(String(i + 1), rx + cols[0].w - 6, baseLine, 'F1', 7.8, DARK);
    rx += cols[0].w;

    // 1: Course Code + Int/Ext max
    drawText(sub.subjectCode || '-', rx + 5, baseLine, 'F2', 7.8, DARK);
    if (hasSubCodeNote) {
      drawText(
        `Int:${sub.internalMax ?? 0} Ext:${sub.externalMax ?? 0}`,
        rx + 5,
        baseLine - 9.5,
        'F1',
        6.8,
        MUTED
      );
    }
    rx += cols[1].w;

    // 2: Course Name
    if (courseLines.length === 1) {
      drawRightText(courseLines[0], rx + cols[2].w - 6, baseLine, 'F2', 7.6, DARK);
    } else {
      drawRightText(courseLines[0], rx + cols[2].w - 6, yTop - 9.5, 'F2', 7.4, DARK);
      drawRightText(courseLines[1], rx + cols[2].w - 6, yTop - 19, 'F2', 7.4, DARK);
    }
    rx += cols[2].w;

    // 3: Internal Marks
    drawRightText(fmtNum(sub.internalMarks), rx + cols[3].w - 6, baseLine, 'F1', 7.8, DARK);
    rx += cols[3].w;

    // 4: External Marks
    drawRightText(fmtNum(sub.externalMarks), rx + cols[4].w - 6, baseLine, 'F1', 7.8, DARK);
    rx += cols[4].w;

    // 5: Total Marks
    drawRightText(fmtNum(sub.totalMarks), rx + cols[5].w - 6, baseLine, 'F1', 7.8, DARK);
    rx += cols[5].w;

    // 6: Credit Point (C)
    drawRightText(fmtNum(sub.creditPoint), rx + cols[6].w - 6, baseLine, 'F1', 7.8, DARK);
    rx += cols[6].w;

    // 7: Grade
    drawCenteredText(sub.grade || '-', rx + cols[7].w / 2, baseLine, 'F1', 7.8, DARK);
    rx += cols[7].w;

    // 8: Pointer (G)
    drawRightText(fmtNum(sub.pointer, 1), rx + cols[8].w - 6, baseLine, 'F1', 7.8, DARK);
    rx += cols[8].w;

    // 9: Credit Grade (C*G)
    drawRightText(fmtNum(cgVal), rx + cols[9].w - 6, baseLine, 'F1', 7.8, DARK);

    yTop -= rowH;
  }

  // TOTAL Row
  const totalH = 20;
  let tx = MARGIN_X;
  for (let c = 0; c < cols.length; c++) {
    drawRect(tx, yTop - totalH, cols[c].w, totalH, HEADER_BG, BORDER, 0.5);
    tx += cols[c].w;
  }
  const tBase = yTop - 13;
  tx = MARGIN_X + cols[0].w + cols[1].w;
  drawRightText('TOTAL', tx + cols[2].w - 6, tBase, 'F2', 8, BLUE);
  tx += cols[2].w;
  drawRightText('-', tx + cols[3].w - 6, tBase, 'F2', 8, BLUE);
  tx += cols[3].w;
  drawRightText('-', tx + cols[4].w - 6, tBase, 'F2', 8, BLUE);
  tx += cols[4].w;
  const totalMarksText =
    result.summary?.obtainedMarks !== null && result.summary?.outOfMarks !== null
      ? `${fmtNum(result.summary.obtainedMarks, 1)} / ${fmtNum(result.summary.outOfMarks, 1)}`
      : '-';
  drawRightText(totalMarksText, tx + cols[5].w - 6, tBase, 'F2', 8, BLUE);
  tx += cols[5].w;
  drawRightText(fmtNum(result.summary?.totalCredits, 1), tx + cols[6].w - 6, tBase, 'F2', 8, BLUE);
  tx += cols[6].w + cols[7].w;
  drawRightText('-', tx + cols[8].w - 6, tBase, 'F2', 8, BLUE);
  tx += cols[8].w;
  drawRightText(fmtNum(result.summary?.totalCreditGrade), tx + cols[9].w - 6, tBase, 'F2', 8, BLUE);
  yTop -= totalH + 14;

  // Bottom 4 Summary Pills (SGPA, CGPA, Percentage, Result)
  const pillGap = 12;
  const pillW = (CONTENT_W - pillGap * 3) / 4;
  const pillH = 22;
  const statusUpper = String(result.summary?.status || '-').toUpperCase();
  const pills = [
    { label: `SGPA: ${fmtNum(result.summary?.sgpa)}`, bg: TEAL },
    { label: `CGPA: ${fmtNum(result.summary?.cgpa)}`, bg: TEAL },
    { label: `Percentage: ${fmtNum(result.summary?.percentage, 2)}`, bg: TEAL },
    {
      label: `Result: ${statusUpper}`,
      bg: statusUpper === 'PASS' ? GREEN : RED,
    },
  ];

  let px = MARGIN_X;
  for (const pill of pills) {
    drawRect(px, yTop - pillH, pillW, pillH, pill.bg, null);
    drawCenteredText(pill.label, px + pillW / 2, yTop - 14.5, 'F2', 9, WHITE);
    px += pillW + pillGap;
  }

  // Footer
  drawText(
    `Unofficial Result Copy - Generated from VCET ERP on ${new Date().toISOString().slice(0, 10)}`,
    MARGIN_X,
    18,
    'F1',
    7.5,
    MUTED
  );

  // Assemble PDF 1.4 document
  const contentStream = cmds.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'ascii')} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'ascii');
}

module.exports = {
  buildResultPdfBuffer,
};
