import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SOURCE = path.join(ROOT, 'data', 'import-source');
const EVENT_ID = 'TUM-PANG-GAMES-52-2570';
const EVENT_YEAR = 2027;
const EVENT_NAME = 'กีฬามหาวิทยาลัยแห่งประเทศไทย ครั้งที่ 52 (ตุมปังเกมส์)';
const MERIT = [
  { code: 'GRATITUDE', name: 'ความกตัญญู', cap: 20 },
  { code: 'DISCIPLINE', name: 'การรู้วินัย', cap: 30 },
  { code: 'VOLUNTEER', name: 'การมีใจอาสา', cap: 40 },
  { code: 'LEADERSHIP', name: 'การพัฒนาภาวะผู้นำ', cap: 20 },
  { code: 'PATRIOTISM', name: 'ความรักชาติ', cap: 20 }
];

globalThis.window = globalThis;
globalThis.self = globalThis;
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'public', 'assets', 'xlsx.full.min.js'), 'utf8'));
const XLSX = globalThis.XLSX;

const text = value => String(value ?? '').replace(/\u00a0/g, ' ').trim();
const squash = value => text(value).replace(/\s+/g, ' ');
const asInt = value => {
  const found = String(value ?? '').replace(/,/g, '').match(/-?\d+/);
  return found ? Number(found[0]) : 0;
};
const idText = value => text(value).replace(/\s+/g, '');
const rowsFor = ws => XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
const toIso = (day, year = EVENT_YEAR) => {
  const yyyy = year > 2500 ? year - 543 : year;
  return yyyy + '-01-' + String(day).padStart(2, '0');
};
const normalizeUnitName = value => squash(value)
  .replace(/^\d+\s*[.、)\-]?\s*/, '')
  .replace(/\s*\((?:เต็มแล้ว|ครบแล้ว|ครบ)\)\s*/g, '')
  .replace(/^กีฬา/, '')
  .replace(/^ฝ่าน/, 'ฝ่าย')
  .replace(/ซอฟบอล/g, 'ซอฟท์บอล')
  .replace(/\s+/g, '')
  .toLowerCase();
const cleanUnitName = value => squash(value)
  .replace(/^\d+\s*[.、)\-]?\s*/, '')
  .replace(/\s*\((?:เต็มแล้ว|ครบแล้ว|ครบ)\)\s*/g, '')
  .trim();
const encodeCol = index => XLSX.utils.encode_col(index);

function openWorkbook(file) {
  if (!fs.existsSync(file)) throw new Error('ไม่พบไฟล์ต้นทาง: ' + file);
  return XLSX.read(fs.readFileSync(file), { type: 'buffer', cellDates: false });
}
function findRosterHeader(rows) {
  for (let i = 0; i < Math.min(25, rows.length); i++) {
    const joined = (rows[i] || []).map(text).join(' ');
    if (joined.includes('รหัสนักศึกษา') && joined.includes('ชื่อ')) return i;
  }
  return -1;
}
function findSummaryRows(workbook) {
  const ws = workbook.Sheets['จำนวนนักศึกษาช่วยงาน'];
  if (!ws) return { header: -1, rows: [] };
  const rows = rowsFor(ws);
  const header = rows.findIndex(row => row.some(v => text(v).includes('ชนิดกีฬา')) &&
    row.some(v => text(v).includes('จำนวนนักศึกษา')));
  if (header < 0) return { header, rows: [] };
  const records = [];
  for (let i = header + 2; i < rows.length; i++) {
    const row = rows[i] || [];
    if (text(row[0]) === 'รวมทั้งสิ้น') break;
    const requiredText = text(row[2]);
    if (!requiredText || !/^\d[\d,]*$/.test(requiredText)) continue;
    records.push({
      sourceRow: i + 1,
      label: cleanUnitName(row[1]) || ('ไม่ระบุชื่อหน่วยงาน รายการที่ ' + (i - header - 1)),
      required: asInt(row[2]),
      self: asInt(row[3]),
      central: asInt(row[4]),
      notes: text(row[5])
    });
  }
  return { header, rows: records };
}
function mapSummaryTarget(unitName, targets, usedCount = new Map()) {
  const key = normalizeUnitName(unitName);
  const candidates = targets.filter(t => {
    const other = normalizeUnitName(t.label);
    return other && (other === key || other.startsWith(key) || key.startsWith(other));
  });
  if (!candidates.length) return null;
  const candidate = candidates.sort((a, b) => {
    const aExact = normalizeUnitName(a.label) === key ? 0 : 1;
    const bExact = normalizeUnitName(b.label) === key ? 0 : 1;
    return aExact - bExact || Math.abs(normalizeUnitName(a.label).length - key.length) -
      Math.abs(normalizeUnitName(b.label).length - key.length);
  })[0];
  usedCount.set(candidate.sourceRow, (usedCount.get(candidate.sourceRow) || 0) + 1);
  return candidate;
}
function getCellText(rows, rowIndex, colIndex) {
  return text(rows[rowIndex]?.[colIndex]);
}
function findText(rows, regex, maxRows = 12) {
  for (let r = 0; r < Math.min(maxRows, rows.length); r++) {
    for (let c = 0; c < (rows[r] || []).length; c++) {
      const value = text(rows[r][c]);
      if (regex.test(value)) return { value, row: r + 1, col: c + 1 };
    }
  }
  return null;
}
function parseContact(raw) {
  if (!raw) return { name: '', phone: '' };
  const phones = [...raw.matchAll(/(?:\+66|0)[\d\s().-]{7,16}/g)]
    .map(m => m[0].replace(/[^\d+]/g, '').replace(/^\+66/, '0'))
    .filter(v => v.length >= 9 && v.length <= 10);
  let name = raw.replace(/^.*?(?:โปรดระบุ\s*[:：]|ดูแลนักศึกษาช่วยงาน\s*[:：])\s*/i, '');
  name = name.replace(/เบอร์ติดต่อ.*$/i, '').replace(/\b(?:โทร|เบอร์)\b.*$/i, '');
  for (const phone of phones) name = name.replace(new RegExp(phone.replace(/[.*+?^{}()|[\]\\]/g, '\\$&')), '');
  name = name.replace(/[.\s…:：]+$/g, '').trim();
  return { name, phone: phones[0] || '' };
}
function parseBuddhistDate(raw) {
  const value = squash(raw);
  let match = value.match(/(?:วันที่\s*)?(\d{1,2})\s*มกราคม(?:\s*(\d{4}))?/);
  if (match) {
    const yearRaw = match[2] ? Number(match[2]) : EVENT_YEAR + 543;
    const year = yearRaw > 2500 ? yearRaw - 543 : yearRaw;
    return { date: year + '-01-' + String(Number(match[1])).padStart(2, '0'), year, day: Number(match[1]), explicitYear: Boolean(match[2]) };
  }
  match = value.match(/วันที่\s*(\d{1,2})(?!\d)/);
  if (match) return { date: toIso(Number(match[1])), year: EVENT_YEAR, day: Number(match[1]), explicitYear: false };
  return null;
}
function parseShirt(value) {
  const raw = squash(value);
  const match = raw.match(/^(XS|S|M|L|XL|2XL|3XL|4XL|5XL)?\s*\(?\s*(\d{2})\s*[/,]\s*(\d{2})\s*\)?/i);
  return {
    raw,
    size: (raw.match(/^(XS|S|M|L|XL|2XL|3XL|4XL|5XL)/i)?.[1] || '').toUpperCase(),
    chest: match ? Number(match[2]) : null,
    length: match ? Number(match[3]) : null
  };
}
function normalizeMerit(raw) {
  const value = squash(raw);
  if (!value) return null;
  if (/หมายเหตุ|ไม่มีให้เลือก|ไม่ให้เลือก|ติดต่อ/.test(value)) return { category: null, invalid: true };
  if (/กตัญญู/.test(value)) return { category: MERIT[0].name, code: MERIT[0].code };
  if (/รู้วินัย|วินัย/.test(value)) return { category: MERIT[1].name, code: MERIT[1].code };
  if (/ใจอาสา|อาสา/.test(value)) return { category: MERIT[2].name, code: MERIT[2].code };
  if (/ภาวะผู้นำ|ผู้นำ/.test(value)) return { category: MERIT[3].name, code: MERIT[3].code };
  if (/รักชาติ|รักประเทศชาติ/.test(value)) return { category: MERIT[4].name, code: MERIT[4].code };
  return { category: null, invalid: true };
}
function parseUnitMetadata(rows, headerRow) {
  const committeeCell = findText(rows, /คณะอนุกรรมการจัดการแข่งขัน/);
  const venueCell = findText(rows, /สถานที่(?:แข่งขัน)?\s*[:：]/);
  const coordinatorCell = findText(rows, /ชื่อผู้ประสานกำกับดูแลนักศึกษาช่วยงาน/);
  const targetCell = findText(rows.slice(0, Math.max(5, headerRow)), /(?:รับ\s*)?\d[\d,]*\s*คน/);
  const updatedCell = findText(rows, /อัปเดตข้อมูล\s*ณ\s*วันที่/);
  const committee = committeeCell?.value.replace(/^.*?[:：]\s*/, '').trim() || '';
  const venue = venueCell?.value.replace(/^.*?สถานที่(?:แข่งขัน)?\s*[:：]\s*/, '').trim() || '';
  const contact = parseContact(coordinatorCell?.value || '');
  const target = targetCell ? asInt(targetCell.value.match(/\d[\d,]*/)?.[0]) : null;
  const updatedMatch = updatedCell?.value.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const updatedOn = updatedMatch
    ? (Number(updatedMatch[3]) > 2500 ? Number(updatedMatch[3]) - 543 : Number(updatedMatch[3])) +
      '-' + String(Number(updatedMatch[2])).padStart(2, '0') + '-' + String(Number(updatedMatch[1])).padStart(2, '0')
    : null;
  const allText = rows.slice(0, Math.max(0, headerRow)).flat().map(squash).join(' | ');
  const mealMatch = allText.match(/ค่าอาหารเหมาจ่ายวันละ\s*(\d[\d,]*)\s*บาท/);
  const courseMatch = allText.match(/คะแนนรายวิชากีฬา\s*สูงสุด\s*(\d+(?:\.\d+)?)\s*คะแนน/);
  const expectedDaysMatch = String(rows[headerRow]?.[8] || '').match(/รวมปฎิบัติงาน\s*(\d+)\s*วัน/);
  const hoursMatch = allText.match(/เฉลี่ยวันละ\s*(\d+(?:\.\d+)?)\s*ชั่วโมง|วันละ\s*(\d+(?:\.\d+)?)\s*ชั่วโมง/);
  const recruitmentText = rows.slice(0, Math.max(0, headerRow)).flat().map(squash).join(' ');
  let recruitmentSource = '';
  if (recruitmentText.includes('คณะทำงานจัดหาเอง')) recruitmentSource = 'unit';
  else if (recruitmentText.includes('ส่วนกลางจัดให้')) recruitmentSource = 'central';
  return {
    committeeName: committee,
    venue,
    coordinatorName: contact.name,
    coordinatorPhone: contact.phone,
    requestedStudents: target,
    updatedOn,
    mealAllowance: mealMatch ? Number(mealMatch[1].replace(/,/g, '')) : null,
    courseScoreMax: courseMatch ? Number(courseMatch[1]) : null,
    expectedDays: expectedDaysMatch ? Number(expectedDaysMatch[1]) : null,
    expectedHoursPerDay: hoursMatch ? Number(hoursMatch[1] || hoursMatch[2]) : null,
    recruitmentSource,
    sourceDateLabels: updatedCell?.value || ''
  };
}
function classifyActivity(label, colIndex) {
  const v = squash(label);
  if (colIndex === 8 || /ประชุมรวม/.test(v)) return 'general_meeting';
  if (colIndex === 9 || /ประชุม(?:ย่อย|ฝ่าย)/.test(v)) return 'unit_meeting';
  if (/เตรียมงาน/.test(v)) return 'preparation';
  if (/วันที่\s*\d/.test(v)) return 'work_day';
  if (/ปฎิบัติงาน|ปฏิบัติงาน/.test(v)) return 'work_day';
  return 'custom';
}
function makeSchedule(unitCode, rows, headerRow, unitMeta, sourceWorkbook, sourceSheet) {
  const header = rows[headerRow] || [];
  const subHeader = rows[headerRow + 1] || [];
  const entries = [];
  for (let c = 8; c < Math.max(header.length, subHeader.length); c++) {
    const top = squash(header[c]);
    const sub = squash(subHeader[c]);
    const label = [top, sub].filter(Boolean).join(' / ');
    if (!label) continue;
    const activityType = classifyActivity(label, c);
    const parsedDate = parseBuddhistDate(label);
    const date = parsedDate?.date || null;
    const needsReview = Boolean(parsedDate && (parsedDate.year < EVENT_YEAR - 1 || parsedDate.year > EVENT_YEAR + 1));
    entries.push({
      id: unitCode + '-SCH-' + encodeCol(c),
      unitCode,
      date,
      activityType,
      title: activityType === 'general_meeting' ? 'ประชุมรวมนักศึกษาช่วยงาน'
        : activityType === 'unit_meeting' ? 'ประชุมย่อยประจำหน่วยงาน'
        : activityType === 'preparation' ? 'เตรียมงาน'
        : activityType === 'work_day' ? 'วันปฏิบัติงาน'
        : label,
      venue: unitMeta.venue || '',
      sourceLabel: label,
      sourceColumn: encodeCol(c),
      sourceWorkbook,
      sourceSheet,
      expectedHours: activityType === 'work_day' ? unitMeta.expectedHoursPerDay : null,
      durationLabel: /ครึ่งวัน/.test(label) ? 'ครึ่งวัน' : '',
      status: needsReview ? 'needs_review' : date ? 'scheduled' : 'to_be_confirmed',
      needsReview
    });
  }
  return entries;
}

const sportsWb = openWorkbook(path.join(SOURCE, 'sports-rosters.xlsx'));
const opsWb = openWorkbook(path.join(SOURCE, 'operations-rosters.xlsx'));
const summaries = [findSummaryRows(sportsWb), findSummaryRows(opsWb)];
const units = { sports: [], depts: [] };
const students = new Map();
const studentAssignments = [];
const staffingTargets = [];
const unitBenefits = [];
const scheduleEntries = [];
const plannedActivities = [];
const issues = [];
const rosterStats = [];
const allWorkbooks = [
  { wb: sportsWb, type: 'sport', prefix: 'G', sourceWorkbook: 'sports-rosters.xlsx', summary: summaries[0] },
  { wb: opsWb, type: 'dept', prefix: 'D', sourceWorkbook: 'operations-rosters.xlsx', summary: summaries[1] }
];
const globalGeneralDate = '2027-01-13';

for (const source of allWorkbooks) {
  const usedTargets = new Map();
  let unitIndex = 0;
  const worksheetInfos = source.wb.SheetNames
    .filter(name => name !== 'จำนวนนักศึกษาช่วยงาน')
    .map(name => ({ name, rows: rowsFor(source.wb.Sheets[name]) }))
    .filter(x => findRosterHeader(x.rows) >= 0);

  for (const info of worksheetInfos) {
    const headerRow = findRosterHeader(info.rows);
    const unitCode = source.prefix + String(++unitIndex).padStart(2, '0');
    const unitName = cleanUnitName(info.name);
    const meta = parseUnitMetadata(info.rows, headerRow);
    const target = mapSummaryTarget(unitName, source.summary.rows, usedTargets);
    const unit = {
      code: unitCode,
      type: source.type,
      name: unitName,
      password: '1234',
      dateMode: 'custom',
      startDate: '2027-01-19',
      endDate: '2027-01-30',
      workDates: '',
      workDateNotes: {},
      committeeName: meta.committeeName,
      venue: meta.venue,
      coordinatorName: meta.coordinatorName,
      coordinatorPhone: meta.coordinatorPhone,
      requestedStudents: target?.required ?? meta.requestedStudents ?? 0,
      selfRecruited: target?.self ?? 0,
      centralRecruited: target?.central ?? 0,
      unallocatedRecruited: target ? Math.max(0, target.required - target.self - target.central) : 0,
      recruitmentSource: meta.recruitmentSource,
      updatedOn: meta.updatedOn,
      expectedDays: meta.expectedDays,
      expectedHoursPerDay: meta.expectedHoursPerDay ?? null,
      courseScoreMax: meta.courseScoreMax,
      sourceWorkbook: source.sourceWorkbook,
      sourceSheet: info.name,
      notes: target?.notes || ''
    };
    (source.type === 'sport' ? units.sports : units.depts).push(unit);

    if (meta.mealAllowance !== null) {
      unitBenefits.push({
        id: unitCode + '-BEN-MEAL',
        unitCode,
        benefitType: 'meal_allowance',
        name: 'ค่าอาหาร',
        amount: meta.mealAllowance,
        unit: 'THB/day',
        description: 'ค่าอาหารเหมาจ่ายต่อวันตามเอกสารต้นทาง'
      });
    }
    unitBenefits.push({
      id: unitCode + '-BEN-SHIRT',
      unitCode,
      benefitType: 'staff_shirt',
      name: 'เสื้อสตาฟ',
      quantity: 1,
      description: 'เสื้อสตาฟ 1 ตัว (ตามเอกสารต้นทาง)'
    });
    unitBenefits.push({
      id: unitCode + '-BEN-CERT',
      unitCode,
      benefitType: 'certificate',
      name: 'เกียรติบัตร',
      description: 'เกียรติบัตรรับรองการปฏิบัติงาน'
    });
    if (meta.courseScoreMax !== null) {
      unitBenefits.push({
        id: unitCode + '-BEN-COURSE',
        unitCode,
        benefitType: 'course_score',
        name: 'คะแนนรายวิชากีฬา',
        maxPoints: meta.courseScoreMax,
        description: 'เฉพาะผู้เรียนรายวิชากีฬา'
      });
    }

    const unitSchedule = makeSchedule(unitCode, info.rows, headerRow, meta, source.sourceWorkbook, info.name);
    scheduleEntries.push(...unitSchedule);
    for (const entry of unitSchedule.filter(item => item.needsReview)) {
      issues.push({ id: 'DATE-' + entry.id, severity: 'warning', code: 'SCHEDULE_DATE_OUTSIDE_EVENT', table: 'event_schedule_entries', unitCode, message: 'วันที่ในหัวตารางไม่อยู่ในช่วงปีของกิจกรรม ต้องให้ผู้ดูแลตรวจสอบ', rawValue: entry.sourceLabel, sourceWorkbook: source.sourceWorkbook, sourceSheet: info.name });
    }
    for (const row of info.rows.slice(0, headerRow)) {
      for (const cell of row) {
        const v = squash(cell);
        if (!v) continue;
        if (/คะแนนความดี/.test(v) && /เพดานคะแนน/.test(v)) {
          for (const item of MERIT) {
            if (new RegExp(item.code === 'GRATITUDE' ? 'กตัญญู\\s*20' :
              item.code === 'DISCIPLINE' ? 'รู้วินัย\\s*30' :
              item.code === 'VOLUNTEER' ? 'ใจอาสา\\s*40' :
              item.code === 'LEADERSHIP' ? 'ภาวะผู้นำ\\s*20' : 'รักชาติ\\s*20').test(v)) {
              unitBenefits.push({
                id: unitCode + '-BEN-MERIT-' + item.code,
                unitCode, benefitType: 'merit_cap', name: item.name, maxPoints: item.cap,
                description: 'เพดานคะแนนความดีรายด้านตามเอกสารต้นทาง'
              });
            }
          }
        }
      }
    }

    let localRows = 0;
    for (let ri = headerRow + 2; ri < info.rows.length; ri++) {
      const row = info.rows[ri] || [];
      const studentId = idText(row[1]);
      if (!/^\d{7,12}$/.test(studentId)) continue;
      localRows++;
      const name = squash(row[2]);
      const phone = text(row[3]);
      const shirt = parseShirt(row[4]);
      const courseFlag = text(row[6]).toLowerCase() === 'true';
      const courseRaw = squash(row[7]);
      const courseCodeMatch = courseRaw.match(/\b(?:CSP|PED)[\s-]*[A-Z0-9-]+/i);
      const courseCode = courseCodeMatch ? courseCodeMatch[0].replace(/\s+/g, '').toUpperCase() : '';
      const courseName = courseCode ? courseRaw.replace(courseCodeMatch[0], '').trim() : courseRaw;
      const existing = students.get(studentId);
      if (!existing) {
        students.set(studentId, {
          id: studentId,
          name,
          faculty: '-',
          unitCode,
          enrolledSport: courseRaw,
          courseEnrolled: courseFlag,
          courseCode,
          courseName,
          phone,
          shirtSize: shirt.size,
          shirtChestInches: shirt.chest,
          shirtLengthInches: shirt.length,
          eligible: false,
          eligibilityConfirmed: false,
          meritCategory: MERIT[0].name,
          dateSource: 'unit',
          workPlan: {}
        });
      } else {
        if (existing.name && name && existing.name !== name) {
          issues.push({ id: 'NAME-' + studentId + '-' + unitCode + '-' + ri, severity: 'warning', code: 'STUDENT_NAME_MISMATCH', table: 'students', studentId, message: 'พบชื่อของรหัสนักศึกษาไม่ตรงกันระหว่างชีต', rawValue: 'ข้อมูลหลัก: ' + existing.name + ' | ชีตนี้: ' + name, sourceWorkbook: source.sourceWorkbook, sourceSheet: info.name, sourceRow: ri + 1 });
        }
        if (existing.phone && phone && existing.phone !== phone) {
          issues.push({ id: 'PHONE-' + studentId + '-' + unitCode + '-' + ri, severity: 'warning', code: 'STUDENT_PHONE_MISMATCH', table: 'students', studentId, message: 'พบเบอร์โทรศัพท์ของรหัสนักศึกษาไม่ตรงกันระหว่างชีต', rawValue: 'ข้อมูลหลัก: ' + existing.phone + ' | ชีตนี้: ' + phone, sourceWorkbook: source.sourceWorkbook, sourceSheet: info.name, sourceRow: ri + 1 });
        }
      }

      const assignmentId = unitCode + '-' + studentId + '-R' + String(ri + 1);
      const assignment = {
        id: assignmentId,
        studentId,
        unitCode,
        rowOrder: asInt(row[0]),
        recruitmentSource: meta.recruitmentSource || 'unclassified',
        shirtSize: shirt.size,
        shirtChestInches: shirt.chest,
        shirtLengthInches: shirt.length,
        shirtSizeRaw: shirt.raw,
        courseEnrolled: courseFlag,
        courseCode,
        courseName,
        courseRaw,
        sourceWorkbook: source.sourceWorkbook,
        sourceSheet: info.name,
        sourceRow: ri + 1,
        status: 'active'
      };
      studentAssignments.push(assignment);

      const header = info.rows[headerRow] || [];
      const subHeader = info.rows[headerRow + 1] || [];
      for (let c = 8; c < Math.max(row.length, header.length, subHeader.length); c++) {
        const raw = squash(row[c]);
        if (!raw) continue;
        const merit = normalizeMerit(raw);
        if (!merit?.category) {
          issues.push({
            id: 'CELL-' + assignmentId + '-' + encodeCol(c),
            severity: 'warning',
            code: 'UNRECOGNIZED_MERIT_VALUE',
            table: 'assignment_activity_selections',
            studentId,
            message: 'พบข้อความในช่องกิจกรรมที่ไม่ตรงกับหมวดคะแนนมาตรฐาน',
            rawValue: raw.slice(0, 160),
            sourceWorkbook: source.sourceWorkbook,
            sourceSheet: info.name,
            sourceRow: ri + 1,
            sourceColumn: encodeCol(c)
          });
          continue;
        }
        const schedule = unitSchedule.find(s => s.sourceColumn === encodeCol(c));
        const points = raw.match(/(\d+(?:\.\d+)?)\s*คะแนน/);
        plannedActivities.push({
          id: assignmentId + '-ACT-' + encodeCol(c),
          assignmentId,
          studentId,
          unitCode,
          workDate: schedule?.date || null,
          activityType: schedule?.activityType || 'custom',
          meritCategory: merit.category,
          meritCategoryCode: merit.code,
          plannedPoints: points ? Number(points[1]) : null,
          expectedHours: schedule?.expectedHours ?? null,
          rawValue: raw,
          sourceWorkbook: source.sourceWorkbook,
          sourceSheet: info.name,
          sourceRow: ri + 1,
          sourceColumn: encodeCol(c)
        });
      }
    }

    const ids = new Map();
    for (const a of studentAssignments.filter(x => x.unitCode === unitCode)) {
      ids.set(a.studentId, (ids.get(a.studentId) || 0) + 1);
    }
    for (const [id, count] of ids) {
      if (count > 1) {
        issues.push({
          id: 'DUP-' + unitCode + '-' + id,
          severity: 'warning',
          code: 'DUPLICATE_STUDENT_IN_UNIT',
          table: 'student_assignments',
          studentId: id,
          unitCode,
          message: 'พบรหัสนักศึกษาซ้ำภายในชีตหน่วยงานเดียวกัน จำนวน ' + count + ' แถว',
          sourceWorkbook: source.sourceWorkbook,
          sourceSheet: info.name
        });
      }
    }
    rosterStats.push({
      workbook: source.sourceWorkbook,
      unitCode,
      unitName,
      sourceSheet: info.name,
      headerRow: headerRow + 1,
      assignmentRows: localRows,
      requiredStudents: unit.requestedStudents,
      assignedTargetGap: Math.max(0, unit.requestedStudents - localRows)
    });
  }

  for (const target of source.summary.rows) {
    const targetId = (source.type === 'sport' ? 'SPORT' : 'OPS') + '-TARGET-' + target.sourceRow;
    const candidates = (source.type === 'sport' ? units.sports : units.depts)
      .filter(u => {
        const a = normalizeUnitName(u.name), b = normalizeUnitName(target.label);
        return b && (a === b || a.startsWith(b) || b.startsWith(a));
      });
    const mappedUnit = candidates[0] || null;
    const unallocated = Math.max(0, target.required - target.self - target.central);
    staffingTargets.push({
      id: targetId,
      unitCode: mappedUnit?.code || null,
      label: target.label,
      requiredCount: target.required,
      selfRecruitedCount: target.self,
      centralRecruitedCount: target.central,
      unallocatedCount: unallocated,
      notes: target.notes,
      sourceWorkbook: source.sourceWorkbook,
      sourceSheet: 'จำนวนนักศึกษาช่วยงาน',
      sourceRow: target.sourceRow
    });
  }
}

issues.push({
  id: 'SOURCE-FACULTY-NOT-PROVIDED', severity: 'warning', code: 'SOURCE_FIELD_NOT_PROVIDED',
  table: 'students',
  message: 'ไฟล์รายชื่อทั้งสองชุดไม่มีคอลัมน์คณะ/สำนักวิชา จึงตั้งค่าเป็น - ไว้ให้ Admin เติมข้อมูลภายหลัง',
  rawValue: 'ไม่มีคอลัมน์คณะหรือสำนักวิชาในต้นฉบับ',
  sourceWorkbook: 'sports-rosters.xlsx + operations-rosters.xlsx', sourceSheet: 'ทุกชีต'
});

const targetGroupsByUnit = new Map();
for (const target of staffingTargets) {
  if (!target.unitCode) {
    issues.push({
      id: 'TARGET-UNMAPPED-' + target.id, severity: 'warning', code: 'UNMAPPED_STAFFING_TARGET',
      table: 'unit_staffing_targets',
      message: 'แถวสรุปเป้าหมายกำลังคนไม่มีชื่อหน่วยงานที่จับคู่ได้ จึงเก็บเป็นรายการแยกโดยไม่ผูกกับหน่วยใด',
      rawValue: target.label + ' • ต้องการ ' + target.requiredCount + ' คน',
      sourceWorkbook: target.sourceWorkbook, sourceSheet: target.sourceSheet, sourceRow: target.sourceRow
    });
    continue;
  }
  targetGroupsByUnit.set(target.unitCode, [...(targetGroupsByUnit.get(target.unitCode) || []), target]);
}
for (const unit of [...units.sports, ...units.depts]) {
  const targets = targetGroupsByUnit.get(unit.code) || [];
  if (!targets.length) {
    issues.push({
      id: 'TARGET-MISSING-' + unit.code, severity: 'warning', code: 'STAFFING_TARGET_NOT_LISTED',
      table: 'unit_staffing_targets', unitCode: unit.code,
      message: 'ไม่พบรายการเป้าหมายจำนวนผู้ช่วยงานของหน่วยงานนี้ในชีตสรุป ควรตรวจสอบก่อนกำหนดจำนวนคน',
      sourceWorkbook: unit.sourceWorkbook, sourceSheet: 'จำนวนนักศึกษาช่วยงาน'
    });
  }
  if (targets.length) {
    unit.requestedStudents = targets.reduce((sum, item) => sum + item.requiredCount, 0);
    unit.selfRecruited = targets.reduce((sum, item) => sum + item.selfRecruitedCount, 0);
    unit.centralRecruited = targets.reduce((sum, item) => sum + item.centralRecruitedCount, 0);
    unit.unallocatedRecruited = targets.reduce((sum, item) => sum + item.unallocatedCount, 0);
  }
  const workDates = [...new Set(scheduleEntries
    .filter(entry => entry.unitCode === unit.code && entry.date && ['work_day', 'preparation'].includes(entry.activityType))
    .map(entry => entry.date))].sort();
  unit.workDates = workDates.join(', ');
  if (workDates.length) { unit.startDate = workDates[0]; unit.endDate = workDates[workDates.length - 1]; }
}
for (const activity of plannedActivities) {
  if (!activity.workDate || activity.plannedPoints !== null) continue;
  const student = students.get(activity.studentId);
  if (student && student.unitCode === activity.unitCode && !student.workPlan[activity.workDate])
    student.workPlan[activity.workDate] = activity.meritCategory;
}

const event = {
  id: EVENT_ID,
  code: 'TPG52-2570',
  name: EVENT_NAME,
  startDate: '2027-01-19',
  endDate: '2027-01-30',
  venue: 'มหาวิทยาลัยวลัยลักษณ์ จังหวัดนครศรีธรรมราช',
  timezone: 'Asia/Bangkok',
  description: 'ข้อมูลจากแบบแจ้งรายชื่อฝ่ายเทคนิคกีฬาและฝ่ายดำเนินงาน พร้อมกำหนดการแข่งขัน'
};

const eventCalendar = [
  { id: 'TPG52-CALENDAR-OPEN', date: '2027-01-21', activityType: 'opening_ceremony', title: 'พิธีเปิดการแข่งขัน', venue: 'สนามกีฬากลาง มหาวิทยาลัยวลัยลักษณ์', sourceFile: 'event-calendar.jpg' },
  { id: 'TPG52-CALENDAR-CONFERENCE', date: '2027-01-22', activityType: 'academic_conference', title: 'ประชุมวิชาการ', venue: '', sourceFile: 'event-calendar.jpg' },
  { id: 'TPG52-CALENDAR-CLOSE', date: '2027-01-30', activityType: 'closing_ceremony', title: 'พิธีปิดการแข่งขัน', venue: '', sourceFile: 'event-calendar.jpg' }
];

const studentList = [...students.values()];
const idAssignments = new Map();
for (const assignment of studentAssignments) {
  idAssignments.set(assignment.studentId, [...(idAssignments.get(assignment.studentId) || []), assignment]);
}
const crossWorkbookIds = [...idAssignments.entries()].filter(([, assignments]) =>
  new Set(assignments.map(a => a.sourceWorkbook)).size > 1);
const duplicateAssignments = [...idAssignments.entries()].filter(([, assignments]) => assignments.length > 1);
const targetTotals = staffingTargets.reduce((acc, target) => {
  acc.required += target.requiredCount;
  acc.self += target.selfRecruitedCount;
  acc.central += target.centralRecruitedCount;
  acc.unallocated += target.unallocatedCount;
  return acc;
}, { required: 0, self: 0, central: 0, unallocated: 0 });

const state = {
  event,
  sports: units.sports,
  depts: units.depts,
  students: studentList,
  studentAssignments,
  staffingTargets,
  unitBenefits,
  scheduleEntries,
  plannedActivities,
  eventCalendar,
  meritCategories: MERIT,
  defaultSlots: [
    { id: 's1', label: 'ช่วงที่ 1', start: '07:00', end: '12:00' },
    { id: 's2', label: 'ช่วงที่ 2', start: '12:00', end: '17:00' },
    { id: 's3', label: 'ช่วงที่ 3', start: '17:00', end: '22:00' }
  ],
  settings: { dailyMax: 10, categoryCaps: [20, 30, 40, 20, 20] },
  unitSchedules: Object.fromEntries(units.sports.concat(units.depts).map(unit => {
    const dates = [...new Set(scheduleEntries.filter(entry => entry.unitCode === unit.code && entry.date && ['work_day', 'preparation'].includes(entry.activityType)).map(entry => entry.date))].sort();
    return [unit.code, dates.map(date => ({ date, open: true, slots: [], activityType: 'work_day' }))];
  })),
  dailyNotes: {},
  logs: [],
  letters: [],
  importIssues: issues
};

const report = {
  event: event.name,
  sourceFiles: ['sports-rosters.xlsx', 'operations-rosters.xlsx', 'event-calendar.jpg'],
  tabCounts: { sportsWorkbook: sportsWb.SheetNames.length, operationsWorkbook: opsWb.SheetNames.length },
  unitCounts: { sports: units.sports.length, departments: units.depts.length, total: units.sports.length + units.depts.length },
  assignmentRows: studentAssignments.length,
  uniqueStudents: studentList.length,
  studentIdsWithMultipleAssignments: duplicateAssignments.length,
  idsAcrossBothWorkbooks: crossWorkbookIds.length,
  plannedActivitySelections: plannedActivities.length,
  scheduleEntries: scheduleEntries.length,
  staffingTargets: { rows: staffingTargets.length, ...targetTotals },
  benefits: unitBenefits.length,
  importIssues: issues.length,
  issuesByCode: issues.reduce((acc, issue) => { acc[issue.code] = (acc[issue.code] || 0) + 1; return acc; }, {}),
  rosterTabsWithData: rosterStats.filter(s => s.assignmentRows > 0).length,
  rosterTabsEmpty: rosterStats.filter(s => s.assignmentRows === 0).length,
  rosterStats,
  notes: [
    'ต้นฉบับไม่มีคอลัมน์ยืนยันสิทธิ์คะแนนความดี จึงตั้งนักศึกษาทุกคนเป็นสถานะรอยืนยัน (eligible=false, eligibilityConfirmed=false) เพื่อไม่ให้ระบบถือว่ามีสิทธิ์ก่อนผู้ดูแลตรวจสอบ',
    'ต้นฉบับไม่มีคอลัมน์คณะ/สำนักวิชา จึงเว้นเป็น - และเพิ่มประเด็นแจ้ง Admin ให้กรอกข้อมูลภายหลัง',
    'ชีตว่ายน้ำมีป้ายวันประชุมรวมเป็น 13 มกราคม 2567 ซึ่งไม่ตรงกับปีงาน 2570 จึงเก็บวันที่ตามต้นฉบับและตั้งสถานะ needs_review',
    'รายชื่อซ้ำข้ามหน่วยงานถูกเก็บเป็นหลาย assignments ภายใต้ student_id เดียว ไม่ลบหรือรวม assignment',
    'รายการเป้าหมายฝ่ายดำเนินงานบางบรรทัดระบุชื่อฝ่ายซ้ำหรือเว้นชื่อไว้ จึงเก็บเป็น staffing target แยกบรรทัด พร้อม source row'
  ]
};

fs.mkdirSync(SOURCE, { recursive: true });
fs.writeFileSync(path.join(SOURCE, 'event-import.json'), JSON.stringify(state), 'utf8');
fs.writeFileSync(path.join(SOURCE, 'event-import-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({
  report,
  output: {
    state: path.relative(ROOT, path.join(SOURCE, 'event-import.json')),
    report: path.relative(ROOT, path.join(SOURCE, 'event-import-report.json'))
  }
}, null, 2));
