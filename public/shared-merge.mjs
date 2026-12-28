export class MergeConflict extends Error {
  constructor(path) {
    super('ข้อมูลถูกแก้ไขพร้อมกัน: ' + (path || 'ข้อมูลหลัก'));
    this.name = 'MergeConflict';
    this.path = path;
  }
}
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (object(a) && object(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return false;
}
function arrayKey(path) {
  if (path === 'sports' || path === 'depts') return 'code';
  if (['students', 'logs', 'letters', 'defaultSlots', 'studentAssignments', 'staffingTargets', 'unitBenefits', 'scheduleEntries', 'plannedActivities', 'eventCalendar', 'importIssues'].includes(path)) return 'id';
  if (path === 'meritCategories') return 'code';
  if (/^unitSchedules\.[^.]+$/.test(path)) return 'date';
  return null;
}
function index(rows, key, path) {
  const map = new Map();
  for (const row of rows) {
    if (!object(row) || row[key] == null || map.has(String(row[key]))) throw new MergeConflict(path);
    map.set(String(row[key]), row);
  }
  return map;
}
export function mergeState(base, ours, theirs, path = '') {
  if (equal(ours, base)) return theirs;
  if (equal(theirs, base) || equal(ours, theirs)) return ours;
  if (base === undefined && /^unitSchedules\.[^.]+$/.test(path) && Array.isArray(ours) && Array.isArray(theirs))
    return mergeState([], ours, theirs, path);
  if (base === undefined && /^dailyNotes\.[^.]+$/.test(path) && object(ours) && object(theirs))
    return mergeState({}, ours, theirs, path);
  if (object(base) && object(ours) && object(theirs)) {
    const result = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) {
      const value = mergeState(base[key], ours[key], theirs[key], path ? path + '.' + key : key);
      if (value !== undefined) result[key] = value;
    }
    return result;
  }
  const key = arrayKey(path);
  if (key && Array.isArray(base) && Array.isArray(ours) && Array.isArray(theirs)) {
    const b = index(base, key, path), o = index(ours, key, path), t = index(theirs, key, path);
    const result = [];
    for (const id of new Set([...t.keys(), ...o.keys(), ...b.keys()])) {
      const value = mergeState(b.get(id), o.get(id), t.get(id), path + '[' + id + ']');
      if (value !== undefined) result.push(value);
    }
    return result;
  }
  throw new MergeConflict(path);
}
function intervals(text) {
  const mins = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  return [...String(text || '').matchAll(/(\d{2}:\d{2})\s*[-–]\s*(\d{2}:\d{2})/g)]
    .map(m => [mins(m[1]), mins(m[2])]).filter(([a, b]) => b > a);
}
export function checkConcurrentAttendance(base, ours, theirs) {
  const ids = new Set((base?.logs || []).map(l => l.id));
  const otherNew = (theirs?.logs || []).filter(l => !ids.has(l.id));
  for (const a of (ours?.logs || []).filter(l => !ids.has(l.id))) {
    for (const b of otherNew) {
      if (a.id === b.id || a.studentId !== b.studentId || a.date !== b.date) continue;
      const bothManual = Number.isFinite(a.manualPoints) && Number.isFinite(b.manualPoints);
      const overlaps = intervals(a.timeText).some(([x, y]) => intervals(b.timeText).some(([u, v]) => x < v && u < y));
      if ((bothManual && a.unitCode === b.unitCode) || overlaps)
        throw new MergeConflict('logs[' + a.studentId + ' ' + a.date + ']');
    }
  }
}
