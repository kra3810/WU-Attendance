import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dbPath = process.env.DATABASE_PATH || path.join(root, 'data', 'attendance.sqlite');
const outDir = path.join(root, 'data', 'supabase-export');
const args = new Set(process.argv.slice(2));

function toDateOrNull(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'null';
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function normalizeState(data, history) {
  const units = [
    ...(data.sports || []).map(u => ({ ...u, type: 'sport' })),
    ...(data.depts || []).map(u => ({ ...u, type: 'dept' }))
  ].map(u => ({
    code: u.code,
    event_id: data.event?.id || null,
    type: u.type,
    name: u.name || '',
    date_mode: u.dateMode === 'custom' ? 'custom' : 'range',
    start_date: toDateOrNull(u.startDate),
    end_date: toDateOrNull(u.endDate),
    work_dates: Array.isArray(u.workDates)
      ? u.workDates.filter(Boolean)
      : String(u.workDates || '').split(/[\s,]+/).filter(Boolean),
    work_date_notes: u.workDateNotes && typeof u.workDateNotes === 'object' ? u.workDateNotes : {},
    committee_name: u.committeeName || '',
    venue: u.venue || '',
    coordinator_name: u.coordinatorName || '',
    coordinator_phone: u.coordinatorPhone || '',
    requested_students: Number(u.requestedStudents) || 0,
    self_recruited: Number(u.selfRecruited) || 0,
    central_recruited: Number(u.centralRecruited) || 0,
    unallocated_recruited: Number(u.unallocatedRecruited) || 0,
    recruitment_source: u.recruitmentSource || 'unclassified',
    updated_on: toDateOrNull(u.updatedOn),
    expected_days: Number.isFinite(u.expectedDays) ? u.expectedDays : null,
    expected_hours_per_day: Number.isFinite(u.expectedHoursPerDay) ? u.expectedHoursPerDay : null,
    course_score_max: Number.isFinite(u.courseScoreMax) ? u.courseScoreMax : null,
    source_workbook: u.sourceWorkbook || '',
    source_sheet: u.sourceSheet || '',
    notes: u.notes || ''
  }));

  const unitSchedules = [];
  for (const [unitCode, list] of Object.entries(data.unitSchedules || {})) {
    for (const entry of Array.isArray(list) ? list : []) {
      const workDate = toDateOrNull(entry?.date);
      if (!workDate) continue;
      unitSchedules.push({
        unit_code: unitCode,
        work_date: workDate,
        is_open: entry.open !== false,
        slots: Array.isArray(entry.slots) ? entry.slots : []
      });
    }
  }

  const dailyNotes = [];
  for (const [unitCode, map] of Object.entries(data.dailyNotes || {})) {
    for (const [date, note] of Object.entries(map || {})) {
      const workDate = toDateOrNull(date);
      if (!workDate) continue;
      dailyNotes.push({ unit_code: unitCode, work_date: workDate, note: String(note ?? '') });
    }
  }

  const students = (data.students || []).map(s => ({
    id: s.id,
    name: s.name || '',
    faculty: s.faculty || '-',
    unit_code: s.unitCode || null,
    enrolled_sport: s.enrolledSport || '',
    eligible: s.eligible !== false,
    merit_category: s.meritCategory || '',
    date_source: s.dateSource || 'unit',
    work_plan: s.workPlan && typeof s.workPlan === 'object' ? s.workPlan : {},
    phone: s.phone || '',
    course_enrolled: Boolean(s.courseEnrolled),
    course_code: s.courseCode || '',
    course_name: s.courseName || '',
    shirt_size: s.shirtSize || '',
    shirt_chest_inches: Number.isFinite(s.shirtChestInches) ? s.shirtChestInches : null,
    shirt_length_inches: Number.isFinite(s.shirtLengthInches) ? s.shirtLengthInches : null,
    eligibility_confirmed: Boolean(s.eligibilityConfirmed),
    source_workbook: s.sourceWorkbook || '',
    source_sheet: s.sourceSheet || '',
    source_row: Number.isFinite(s.sourceRow) ? s.sourceRow : null
  }));

  const attendanceLogs = (data.logs || []).map(l => ({
    id: l.id,
    work_date: toDateOrNull(l.date),
    unit_code: l.unitCode,
    student_id: l.studentId,
    category: l.category || '',
    time_text: l.timeText || '',
    minutes: Number.isFinite(l.minutes) ? Math.round(l.minutes) : 0,
    manual_points: Number.isFinite(l.manualPoints) ? l.manualPoints : null,
    score_reason: l.scoreReason || '',
    created_by: l.createdBy || ''
  }));

  const defaultSlots = (data.defaultSlots || []).map((s, idx) => ({
    id: s.id,
    label: s.label || '',
    start_time: s.start || '',
    end_time: s.end || '',
    sort_order: idx
  }));

  const appSettings = Object.entries(data.settings || {}).map(([key, value]) => ({ key, value }));

  const contactLetters = (data.letters || []).map(l => ({
    id: l.id,
    unit_code: l.unitCode || '',
    unit_type: l.unitType || '',
    student_id: l.studentId || '',
    student_name: l.studentName || '',
    message: l.message || '',
    sent_at: l.sentAt || new Date().toISOString(),
    status: l.status || 'open'
  }));

  const historyEvents = (Array.isArray(history) ? history : []).map(h => ({
    id: h.id,
    at: h.at || new Date().toISOString(),
    actor: h.actor || 'ระบบ',
    changes: Array.isArray(h.changes) ? h.changes : []
  }));

  const events = data.event ? [{
    id: data.event.id,
    code: data.event.code || data.event.id,
    name: data.event.name || '',
    start_date: toDateOrNull(data.event.startDate),
    end_date: toDateOrNull(data.event.endDate),
    venue: data.event.venue || '',
    timezone: data.event.timezone || 'Asia/Bangkok',
    description: data.event.description || '',
    metadata: data.event.metadata || {}
  }] : [];

  const studentAssignments = (data.studentAssignments || []).map(a => ({
    id: a.id, event_id: a.eventId || data.event?.id || null,
    student_id: a.studentId, unit_code: a.unitCode, row_order: Number(a.rowOrder) || 0,
    recruitment_source: a.recruitmentSource || 'unclassified',
    shirt_size: a.shirtSize || '', shirt_chest_inches: Number.isFinite(a.shirtChestInches) ? a.shirtChestInches : null,
    shirt_length_inches: Number.isFinite(a.shirtLengthInches) ? a.shirtLengthInches : null,
    shirt_size_raw: a.shirtSizeRaw || '', course_enrolled: Boolean(a.courseEnrolled),
    course_code: a.courseCode || '', course_name: a.courseName || '', course_raw: a.courseRaw || '',
    source_workbook: a.sourceWorkbook || '', source_sheet: a.sourceSheet || '',
    source_row: Number.isFinite(a.sourceRow) ? a.sourceRow : null, status: a.status || 'active', notes: a.notes || ''
  }));

  const staffingTargets = (data.staffingTargets || []).map(t => ({
    id: t.id, event_id: t.eventId || data.event?.id || null, unit_code: t.unitCode || null,
    label: t.label || '', required_count: Number(t.requiredCount) || 0,
    self_recruited_count: Number(t.selfRecruitedCount) || 0,
    central_recruited_count: Number(t.centralRecruitedCount) || 0,
    unallocated_count: Number(t.unallocatedCount) || 0, notes: t.notes || '',
    source_workbook: t.sourceWorkbook || '', source_sheet: t.sourceSheet || '',
    source_row: Number.isFinite(t.sourceRow) ? t.sourceRow : null
  }));

  const unitBenefits = (data.unitBenefits || []).map(b => ({
    id: b.id, event_id: b.eventId || data.event?.id || null, unit_code: b.unitCode,
    benefit_type: b.benefitType || 'custom', name: b.name || '',
    amount: Number.isFinite(b.amount) ? b.amount : null,
    quantity: Number.isFinite(b.quantity) ? b.quantity : null,
    unit_label: b.unit || '', max_points: Number.isFinite(b.maxPoints) ? b.maxPoints : null,
    description: b.description || '', source_workbook: b.sourceWorkbook || '',
    source_sheet: b.sourceSheet || ''
  }));

  const eventScheduleEntries = (data.scheduleEntries || []).map(e => ({
    id: e.id, event_id: e.eventId || data.event?.id || null, unit_code: e.unitCode || null,
    work_date: toDateOrNull(e.workDate || e.date), activity_type: e.activityType || 'custom',
    title: e.title || '', venue: e.venue || '', source_label: e.sourceLabel || '',
    source_column: e.sourceColumn || '', duration_label: e.durationLabel || '',
    expected_hours: Number.isFinite(e.expectedHours) ? e.expectedHours : null,
    status: e.status || 'scheduled', needs_review: Boolean(e.needsReview),
    source_workbook: e.sourceWorkbook || '', source_sheet: e.sourceSheet || '',
    source_file: e.sourceFile || '', notes: e.notes || '', sort_order: Number(e.sortOrder) || 0
  }));

  const activitySelections = (data.plannedActivities || []).map(a => ({
    id: a.id, event_id: a.eventId || data.event?.id || null, assignment_id: a.assignmentId,
    student_id: a.studentId, unit_code: a.unitCode, work_date: toDateOrNull(a.workDate),
    activity_type: a.activityType || 'work_day', merit_category: a.meritCategory || '',
    merit_category_code: a.meritCategoryCode || '',
    planned_points: Number.isFinite(a.plannedPoints) ? a.plannedPoints : null,
    expected_hours: Number.isFinite(a.expectedHours) ? a.expectedHours : null,
    raw_value: a.rawValue || '', source_workbook: a.sourceWorkbook || '',
    source_sheet: a.sourceSheet || '', source_row: Number.isFinite(a.sourceRow) ? a.sourceRow : null,
    source_column: a.sourceColumn || '', status: a.status || 'planned'
  }));

  const meritCategories = (data.meritCategories || []).map((c, idx) => ({
    event_id: data.event?.id || null, code: c.code, name: c.name || '',
    cap_points: Number(c.cap) || 0, sort_order: Number.isFinite(c.sortOrder) ? c.sortOrder : idx
  }));

  const eventCalendarEntries = (data.eventCalendar || []).map(c => ({
    id: c.id, event_id: c.eventId || data.event?.id || null,
    work_date: toDateOrNull(c.date), activity_type: c.activityType || 'custom',
    title: c.title || '', venue: c.venue || '', source_file: c.sourceFile || '', notes: c.notes || ''
  }));

  const dataImportIssues = (data.importIssues || []).map(i => ({
    id: i.id, event_id: data.event?.id || null, severity: i.severity || 'warning',
    code: i.code || 'UNSPECIFIED', related_table: i.table || '',
    unit_code: i.unitCode || null, student_id: i.studentId || null,
    message: i.message || '', raw_value: i.rawValue || '',
    source_workbook: i.sourceWorkbook || '', source_sheet: i.sourceSheet || '',
    source_row: Number.isFinite(i.sourceRow) ? i.sourceRow : null,
    source_column: i.sourceColumn || ''
  }));

  return {
    events,
    units,
    unit_schedules: unitSchedules,
    daily_notes: dailyNotes,
    students,
    student_assignments: studentAssignments,
    unit_staffing_targets: staffingTargets,
    unit_benefits: unitBenefits,
    event_schedule_entries: eventScheduleEntries,
    assignment_activity_selections: activitySelections,
    merit_categories: meritCategories,
    event_calendar_entries: eventCalendarEntries,
    data_import_issues: dataImportIssues,
    attendance_logs: attendanceLogs,
    default_slots: defaultSlots,
    app_settings: appSettings,
    contact_letters: contactLetters,
    history_events: historyEvents
  };
}

function buildSeedRevisionSql(row) {
  return [
    '-- Generated from local SQLite revision ' + row.revision,
    '-- Keep this file private if it contains real student records.',
    'insert into public.state_revisions (revision, saved_at, payload, history)',
    'values (',
    `  ${Number(row.revision)},`,
    `  ${sqlLiteral(row.saved_at)}::timestamptz,`,
    `  ${sqlLiteral(row.payload)}::jsonb,`,
    `  ${sqlLiteral(row.history)}::jsonb`,
    ')',
    'on conflict (revision) do nothing;',
    ''
  ].join('\n');
}

async function pushRevisionToSupabase(row) {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const table = String(process.env.SUPABASE_TABLE_REVISIONS || 'state_revisions').trim();
  if (!url || !key) {
    throw new Error('ต้องตั้งค่า SUPABASE_URL และ SUPABASE_SECRET_KEY (หรือ legacy SUPABASE_SERVICE_ROLE_KEY) ก่อนใช้ --push');
  }
  const res = await fetch(`${url}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      apikey: key,
      ...(!key.startsWith('sb_secret_') ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=minimal'
    },
    body: JSON.stringify({
      revision: Number(row.revision),
      saved_at: row.saved_at,
      payload: JSON.parse(row.payload),
      history: JSON.parse(row.history)
    })
  });
  if (!res.ok) {
    throw new Error(`ส่งข้อมูลไป Supabase ไม่สำเร็จ (HTTP ${res.status})`);
  }
  console.log(`Pushed revision ${row.revision} to Supabase table "${table}".`);
}

if (!fs.existsSync(dbPath)) {
  throw new Error(`ไม่พบไฟล์ฐานข้อมูล SQLite: ${dbPath}`);
}

const db = new DatabaseSync(dbPath);
const row = db.prepare('SELECT revision, saved_at, payload, history FROM revisions ORDER BY revision DESC LIMIT 1').get();
db.close();

if (!row) {
  console.log('SQLite database is empty; nothing to export.');
  process.exit(0);
}

const payload = JSON.parse(row.payload);
const history = JSON.parse(row.history);
const normalized = normalizeState(payload, history);

fs.mkdirSync(outDir, { recursive: true });
const jsonPath = path.join(outDir, 'normalized-export.json');
const sqlPath = path.join(outDir, 'seed-state-revision.sql');
fs.writeFileSync(jsonPath, JSON.stringify({ revision: row.revision, saved_at: row.saved_at, ...normalized }, null, 2), 'utf8');
fs.writeFileSync(sqlPath, buildSeedRevisionSql(row), 'utf8');

console.log(`Exported revision ${row.revision}:`);
console.log(`  - Normalized JSON: ${path.relative(root, jsonPath)}`);
console.log(`  - Seed SQL:        ${path.relative(root, sqlPath)}`);
for (const [table, items] of Object.entries(normalized)) {
  console.log(`    ${table}: ${items.length} rows`);
}

if (args.has('--push')) {
  await pushRevisionToSupabase(row);
}
