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
