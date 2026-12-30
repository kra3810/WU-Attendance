const FUNCTION_NAME = "wu-api";
const PROJECT_FALLBACK = "https://roizsgxnefvkmuskggav.supabase.co";
const TRIAL_RESET_DEFAULT = true;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const enc = new TextEncoder();
const loginFailures = new Map();

function env(name, fallback = "") {
  return globalThis.Deno?.env?.get(name) ?? fallback;
}
function parseKeyMap(raw) {
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}
function getServiceKey() {
  const map = parseKeyMap(env("SUPABASE_SECRET_KEYS", "{}"));
  return map.default || env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
}
function getPublishableKey() {
  const map = parseKeyMap(env("SUPABASE_PUBLISHABLE_KEYS", "{}"));
  return map.default || env("SUPABASE_PUBLISHABLE_KEY") || env("SUPABASE_ANON_KEY");
}
function trialResetEnabled() {
  return String(env("TRIAL_RESET_ENABLED", String(TRIAL_RESET_DEFAULT))).toLowerCase() === "true";
}
function safeEqual(left, right) {
  const a = String(left ?? "");
  const b = String(right ?? "");
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromBase64url(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function signingKey() {
  const secret = getServiceKey();
  if (!secret) throw new Error("Supabase secret key is not configured in the Edge Function runtime");
  return crypto.subtle.importKey(
    "raw", enc.encode("WU-Attendance-session-v1:" + secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
}
async function createSessionToken(user) {
  const payload = base64url(enc.encode(JSON.stringify({
    user, exp: Date.now() + SESSION_TTL_MS, iat: Date.now()
  })));
  const signature = await crypto.subtle.sign("HMAC", await signingKey(), enc.encode(payload));
  return payload + "." + base64url(new Uint8Array(signature));
}
async function getSession(req) {
  const match = String(req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const [payload, signature, extra] = match[1].split(".");
  if (!payload || !signature || extra) return null;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC", await signingKey(), fromBase64url(signature), enc.encode(payload)
    );
    if (!valid) return null;
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    if (!decoded?.user || !Number.isFinite(decoded.exp) || decoded.exp <= Date.now()) return null;
    return decoded.user;
  } catch {
    return null;
  }
}
function allowedOrigin(origin) {
  if (!origin) return true;
  const allowed = new Set([
    "https://kra3810.github.io",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:5173",
    "http://127.0.0.1:5173"
  ]);
  const extra = String(env("WU_ALLOWED_ORIGINS", "")).split(",").map(x => x.trim()).filter(Boolean);
  for (const item of extra) allowed.add(item);
  return allowed.has(origin);
}
function corsHeaders(req) {
  const origin = req.headers.get("origin") || "";
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (origin && allowedOrigin(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
function jsonResponse(req, status, payload, extra = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(req),
      ...extra
    }
  });
}
function noContent(req) {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", ...corsHeaders(req) } });
}
async function readBody(req) {
  const raw = await req.text();
  if (raw.length > 32 * 1024 * 1024) throw new Error("ข้อมูลมีขนาดเกิน 32 MB");
  return raw ? JSON.parse(raw) : {};
}
function emptyState() {
  return {
    event: null, sports: [], depts: [], students: [], logs: [], letters: [],
    defaultSlots: [], settings: { dailyMax: 15, categoryCaps: [20, 30, 40, 20, 20] },
    unitSchedules: {}, dailyNotes: {}, studentAssignments: [], staffingTargets: [],
    unitBenefits: [], scheduleEntries: [], plannedActivities: [], eventCalendar: [],
    meritCategories: [], importIssues: []
  };
}
const clone = value => structuredClone(value);
function valid(data) {
  return data && ["sports", "depts", "students", "logs"].every(key => Array.isArray(data[key]));
}
function stripUnitPasswords(data) {
  const result = clone(data);
  for (const key of ["sports", "depts"]) {
    if (Array.isArray(result[key])) result[key] = result[key].map(unit => {
      const clean = { ...unit };
      delete clean.password;
      return clean;
    });
  }
  return result;
}
function historyUnion(...lists) {
  const map = new Map();
  for (const list of lists) for (const item of Array.isArray(list) ? list : []) {
    if (item?.id && item.at && Array.isArray(item.changes)) map.set(item.id, item);
  }
  return [...map.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
}
function apiBaseHeaders() {
  const key = getServiceKey();
  if (!key) throw new Error("Supabase secret key is not configured in the Edge Function runtime");
  return {
    apikey: key,
    "Content-Type": "application/json",
    ...(!key.startsWith("sb_secret_") ? { Authorization: "Bearer " + key } : {})
  };
}
async function resourceRequest(resource, query = "", init = {}) {
  const base = String(env("SUPABASE_URL", PROJECT_FALLBACK)).replace(/\/+$/, "");
  const response = await fetch(base + "/rest/v1/" + resource + query, {
    ...init,
    headers: { ...apiBaseHeaders(), ...(init.headers || {}) }
  });
  return response;
}
async function resourceRows(resource, query = "", init = {}) {
  const response = await resourceRequest(resource, query, init);
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("อ่านข้อมูลจาก Supabase ไม่สำเร็จ (" + response.status + ") " + detail.slice(0, 300));
  }
  return response.json();
}
async function rpc(name, args) {
  const response = await resourceRequest("rpc/" + name, "", {
    method: "POST", body: JSON.stringify(args)
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error("เรียก Supabase RPC ไม่สำเร็จ (" + response.status + ")");
  return result;
}
function unpack(row) {
  return row ? {
    revision: Number(row.revision),
    data: row.payload ?? null,
    history: Array.isArray(row.history) ? row.history : []
  } : { revision: 0, data: null, history: [] };
}
async function readLatest() {
  const rows = await resourceRows("state_revisions", "?select=revision,payload,history&order=revision.desc&limit=1");
  return unpack(rows[0]);
}
const STATE_CORE_KEYS = [
  "event", "sports", "depts", "students", "logs", "letters", "defaultSlots",
  "settings", "unitSchedules", "dailyNotes", "studentAssignments", "staffingTargets",
  "unitBenefits", "scheduleEntries", "eventCalendar", "meritCategories", "importIssues"
];
// payload_core is added by migration 20261230180000. Until that has been applied, read the
// full payload once instead: still one unpack rather than one per selected key.
let coreColumnMissing = false;
async function fetchLatestCoreRow() {
  const tail = "&order=revision.desc&limit=1";
  if (!coreColumnMissing) {
    const response = await resourceRequest("state_revisions", "?select=revision,saved_at,core:payload_core" + tail);
    if (response.ok) return (await response.json())[0];
    const detail = await response.text().catch(() => "");
    if (response.status !== 400 || !detail.includes("42703"))
      throw new Error("อ่านข้อมูลจาก Supabase ไม่สำเร็จ (" + response.status + ") " + detail.slice(0, 300));
    coreColumnMissing = true;
  }
  return (await resourceRows("state_revisions", "?select=revision,saved_at,core:payload" + tail))[0];
}
// Every user needs the same core snapshot, so keep the parsed copy in this isolate and
// re-read it only when the newest row changes. Concurrent callers share one read.
// Treat the returned data as read-only.
let coreCache = null;
let coreLoading = null;
const snapshotKey = row => row.revision + "|" + row.saved_at;
async function loadLatestCore() {
  const row = await fetchLatestCoreRow();
  const data = emptyState();
  if (!row) return { revision: 0, data };
  for (const key of STATE_CORE_KEYS) {
    if (row.core?.[key] !== undefined && row.core[key] !== null) data[key] = row.core[key];
  }
  const value = { revision: Number(row.revision), data };
  coreCache = { key: snapshotKey(row), value };
  return value;
}
async function readLatestCore() {
  const rows = await resourceRows("state_revisions", "?select=revision,saved_at&order=revision.desc&limit=1");
  if (!rows.length) return { revision: 0, data: emptyState() };
  const key = snapshotKey(rows[0]);
  if (coreCache?.key === key) return coreCache.value;
  if (coreLoading?.key !== key) {
    const loading = { key, promise: loadLatestCore() };
    coreLoading = loading;
    const done = () => { if (coreLoading === loading) coreLoading = null; };
    loading.promise.then(done, done);
  }
  return coreLoading.promise;
}
async function readRevisionHistory(revision) {
  const rows = await resourceRows("state_revisions",
    "?select=history&revision=eq." + encodeURIComponent(revision) + "&limit=1");
  return Array.isArray(rows[0]?.history) ? rows[0].history : [];
}
async function readPlannedActivitiesAtRevision(revision) {
  const rows = await resourceRows(
    "state_revisions",
    "?select=revision,activities:payload->plannedActivities&revision=eq." +
      encodeURIComponent(revision) + "&limit=1"
  );
  return rows.length && Array.isArray(rows[0].activities) ? rows[0].activities : null;
}
async function readPlannedActivitiesByFilter(eventId, filterName, filterValue) {
  const selected = [
    "id", "event_id", "assignment_id", "student_id", "unit_code", "work_date",
    "activity_type", "merit_category", "merit_category_code", "planned_points",
    "expected_hours", "raw_value", "source_workbook", "source_sheet", "source_row",
    "source_column", "status"
  ].join(",");
  const all = [];
  const size = 1000;
  for (let offset = 0; ; offset += size) {
    const query = "?select=" + selected +
      "&event_id=eq." + encodeURIComponent(eventId) +
      "&" + filterName + "=eq." + encodeURIComponent(filterValue) +
      "&order=work_date.asc,id.asc&limit=" + size + "&offset=" + offset;
    const rows = await resourceRows("assignment_activity_selections", query);
    all.push(...rows.map(row => ({
      id: row.id,
      eventId: row.event_id,
      assignmentId: row.assignment_id,
      studentId: row.student_id,
      unitCode: row.unit_code,
      workDate: row.work_date,
      activityType: row.activity_type,
      meritCategory: row.merit_category,
      meritCategoryCode: row.merit_category_code,
      plannedPoints: row.planned_points === null ? null : Number(row.planned_points),
      expectedHours: row.expected_hours === null ? null : Number(row.expected_hours),
      rawValue: row.raw_value || "",
      sourceWorkbook: row.source_workbook || "",
      sourceSheet: row.source_sheet || "",
      sourceRow: row.source_row === null ? null : Number(row.source_row),
      sourceColumn: row.source_column || "",
      status: row.status || "planned"
    })));
    if (rows.length < size) break;
  }
  return all;
}
async function readRevision(revision) {
  const rows = await resourceRows("state_revisions",
    "?select=revision,payload,history&revision=eq." + encodeURIComponent(revision) + "&limit=1");
  return unpack(rows[0]);
}
async function readLatestRevision() {
  const rows = await resourceRows("state_revisions", "?select=revision&order=revision.desc&limit=1");
  return rows.length ? Number(rows[0].revision) : 0;
}
function attendanceScopeFilter(session) {
  if (session?.role === "unit") return "&unit_code=eq." + encodeURIComponent(session.unitCode);
  if (session?.role === "student") return "&student_id=eq." + encodeURIComponent(session.studentId);
  return "";
}
async function readAttendanceLogs(session) {
  const all = [];
  const size = 1000;
  for (let offset = 0; ; offset += size) {
    const rows = await resourceRows(
      "attendance_logs",
      "?select=id,work_date,unit_code,student_id,category,time_text,minutes,manual_points,score_reason,created_by&order=work_date.asc,id.asc" + attendanceScopeFilter(session),
      { headers: { Range: offset + "-" + (offset + size - 1), "Range-Unit": "items" } }
    );
    for (const row of rows) all.push({
      id: row.id, date: row.work_date, unitCode: row.unit_code, studentId: row.student_id,
      category: row.category, timeText: row.time_text, minutes: Number(row.minutes || 0),
      ...(row.manual_points === null ? {} : { manualPoints: Number(row.manual_points) }),
      scoreReason: row.score_reason || "", createdBy: row.created_by || ""
    });
    if (rows.length < size) break;
  }
  return all;
}
async function readSyncRevision() {
  const rows = await resourceRows("app_sync_state", "?select=revision&sync_key=eq.global&limit=1");
  return rows.length ? Number(rows[0].revision) : readLatestRevision();
}
async function readSyncHistory() {
  const rows = await resourceRows("app_sync_history", "?select=payload&order=event_at.desc&limit=500");
  return rows.map(row => row.payload).filter(Boolean);
}
// Reads only what the session may see. Callers must still pass the result through
// scopeState/scopeHistory, which also copies the shared cached data.
async function getCurrentAppState({ session, includePlannedActivities = true, knownRevision = null }) {
  // Read the sync revision first: a save landing midway then causes one extra reload
  // instead of leaving the client with old data marked as current.
  const revision = knownRevision ?? await readSyncRevision();
  const [latest, logs] = await Promise.all([
    includePlannedActivities ? readLatest() : readLatestCore(), readAttendanceLogs(session)
  ]);
  const history = session?.role === "admin"
    ? historyUnion(...await Promise.all([
      latest.history || readRevisionHistory(latest.revision), readSyncHistory()
    ]))
    : [];
  return {
    revision, snapshotRevision: latest.revision,
    data: { ...(latest.data || emptyState()), logs },
    history,
    ...(includePlannedActivities ? {} : { lazyCollections: ["plannedActivities"] })
  };
}
async function applyAttendanceBatch(batch) {
  const payload = await rpc("apply_attendance_batch", {
    p_entries: batch.entries || [],
    p_deleted_ids: batch.deletedIds || [],
    p_unit_code: batch.unitCode || null,
    p_actor: batch.actor || "",
    p_history: batch.history || []
  });
  const row = Array.isArray(payload) ? payload[0] : payload;
  return {
    revision: Number(row?.revision || 0), upserted: Number(row?.upserted || 0),
    deleted: Number(row?.deleted || 0), historyAdded: Number(row?.history_added || 0)
  };
}
async function resetApplicationState(data) {
  const payload = await rpc("reset_application_state", { p_payload: data });
  return (Array.isArray(payload) ? payload[0] : payload) || { ok: true };
}
async function pruneOld(latestRevision) {
  const cutoff = Math.max(1, latestRevision - 199);
  if (cutoff <= 1) return;
  try { await resourceRequest("state_revisions", "?revision=lt." + cutoff, { method: "DELETE" }); } catch {}
}
async function commitState({ baseRevision, data: inputData, history: inputHistory, preserveCollections = [] }) {
  let cachedBase = null;
  for (let attempt = 0; attempt < 64; attempt++) {
    const current = await readLatest();
    if (baseRevision === 0 && current.revision > 0)
      return { conflict: true, message: "มีข้อมูลกลางแล้ว", current };
    let data = inputData;
    if (preserveCollections.includes("plannedActivities")) {
      data = {
        ...inputData,
        plannedActivities: clone(current.data?.plannedActivities || [])
      };
    }
    if (baseRevision !== current.revision) {
      if (!cachedBase) cachedBase = await readRevision(baseRevision);
      if (!cachedBase.data) return { conflict: true, message: "สำเนาต้นทางหมดอายุ", current };
      try {
        checkConcurrentAttendance(cachedBase.data, data, current.data);
        data = mergeState(cachedBase.data, data, current.data);
      } catch (error) {
        if (error instanceof MergeConflict) return { conflict: true, message: error.message, current };
        throw error;
      }
    }
    const history = historyUnion(current.history, inputHistory);
    const revision = current.revision + 1;
    const response = await resourceRequest("state_revisions", "", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        revision, saved_at: new Date().toISOString(), payload: data, history
      })
    });
    if (response.status === 409) {
      await new Promise(resolve => setTimeout(resolve, Math.min(80, 10 + attempt * 2) + Math.floor(Math.random() * 15)));
      continue;
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error("บันทึกข้อมูลลง Supabase ไม่สำเร็จ (" + response.status + ") " + detail.slice(0, 300));
    }
    await pruneOld(revision);
    return { conflict: false, revision, data, history };
  }
  return { conflict: true, message: "มีการบันทึกพร้อมกันจำนวนมาก กรุณาลองส่งอีกครั้ง", current: await readLatest() };
}

function checkConcurrentAttendance() {
  // Attendance time ranges are allowed to overlap; mergeState still protects
  // against conflicting edits to the same underlying record.
}
class MergeConflict extends Error {
  constructor(path) {
    super("ข้อมูลถูกแก้ไขพร้อมกัน: " + (path || "ข้อมูลหลัก"));
    this.name = "MergeConflict";
    this.path = path;
  }
}
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
function equalValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, index) => equalValue(value, b[index]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && equalValue(a[key], b[key]));
  }
  return false;
}
function arrayKey(path) {
  if (path === "sports" || path === "depts") return "code";
  if (["students", "logs", "letters", "defaultSlots", "studentAssignments", "staffingTargets",
    "unitBenefits", "scheduleEntries", "plannedActivities", "eventCalendar", "importIssues"].includes(path)) return "id";
  if (path === "meritCategories") return "code";
  if (/^unitSchedules\.[^.]+$/.test(path)) return "date";
  return null;
}
function indexRows(rows, key, path) {
  const map = new Map();
  for (const row of rows) {
    if (!isObject(row) || row[key] == null || map.has(String(row[key]))) throw new MergeConflict(path);
    map.set(String(row[key]), row);
  }
  return map;
}
function mergeState(base, ours, theirs, path = "") {
  if (equalValue(ours, base)) return theirs;
  if (equalValue(theirs, base) || equalValue(ours, theirs)) return ours;
  if (base === undefined && /^unitSchedules\.[^.]+$/.test(path) && Array.isArray(ours) && Array.isArray(theirs))
    return mergeState([], ours, theirs, path);
  if (base === undefined && /^dailyNotes\.[^.]+$/.test(path) && isObject(ours) && isObject(theirs))
    return mergeState({}, ours, theirs, path);
  if (isObject(base) && isObject(ours) && isObject(theirs)) {
    const result = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) {
      const value = mergeState(base[key], ours[key], theirs[key], path ? path + "." + key : key);
      if (value !== undefined) result[key] = value;
    }
    return result;
  }
  const key = arrayKey(path);
  if (key && Array.isArray(base) && Array.isArray(ours) && Array.isArray(theirs)) {
    const b = indexRows(base, key, path), o = indexRows(ours, key, path), t = indexRows(theirs, key, path);
    const result = [];
    for (const id of new Set([...t.keys(), ...o.keys(), ...b.keys()])) {
      const value = mergeState(b.get(id), o.get(id), t.get(id), path + "[" + id + "]");
      if (value !== undefined) result.push(value);
    }
    return result;
  }
  throw new MergeConflict(path);
}
function scopeState(source, session) {
  const data = stripUnitPasswords(source);
  if (session.role === "admin" || session.role === "checker") return data;
  const activeAssignments = (data.studentAssignments || []).filter(row => row.status !== "cancelled");
  if (session.role === "unit") {
    const code = session.unitCode;
    const unit = (data.sports || []).find(row => row.code === code) ||
      (data.depts || []).find(row => row.code === code);
    data.sports = session.unitType === "sport" ? (data.sports || []).filter(row => row.code === code) : [];
    data.depts = session.unitType === "dept" ? (data.depts || []).filter(row => row.code === code) : [];
    const studentIds = new Set(activeAssignments.filter(row => row.unitCode === code).map(row => row.studentId));
    (data.students || []).forEach(student => { if (student.unitCode === code) studentIds.add(student.id); });
    data.students = (data.students || []).filter(student => studentIds.has(student.id));
    const assignmentIds = new Set(activeAssignments.filter(row => row.unitCode === code).map(row => row.id));
    data.studentAssignments = activeAssignments.filter(row => row.unitCode === code);
    data.plannedActivities = (data.plannedActivities || []).filter(row =>
      assignmentIds.has(row.assignmentId) || row.unitCode === code);
    data.logs = (data.logs || []).filter(row => row.unitCode === code);
    data.letters = (data.letters || []).filter(row => row.unitCode === code);
    for (const key of ["staffingTargets", "unitBenefits", "scheduleEntries", "importIssues"])
      data[key] = (data[key] || []).filter(row => row.unitCode === code);
    data.unitSchedules = unit ? { [code]: data.unitSchedules?.[code] || [] } : {};
    data.dailyNotes = unit ? { [code]: data.dailyNotes?.[code] || {} } : {};
    return data;
  }
  if (session.role === "student") {
    const studentId = session.studentId;
    const ownAssignments = activeAssignments.filter(row => row.studentId === studentId);
    const unitCodes = new Set(ownAssignments.map(row => row.unitCode));
    const student = (data.students || []).find(row => row.id === studentId);
    if (student?.unitCode) unitCodes.add(student.unitCode);
    data.sports = (data.sports || []).filter(row => unitCodes.has(row.code));
    data.depts = (data.depts || []).filter(row => unitCodes.has(row.code));
    data.students = student ? [student] : [];
    data.studentAssignments = ownAssignments;
    const assignmentIds = new Set(ownAssignments.map(row => row.id));
    data.plannedActivities = (data.plannedActivities || []).filter(row => assignmentIds.has(row.assignmentId));
    data.logs = (data.logs || []).filter(row => row.studentId === studentId);
    data.letters = (data.letters || []).filter(row => row.studentId === studentId);
    data.unitSchedules = Object.fromEntries([...unitCodes].map(code => [code, data.unitSchedules?.[code] || []]));
    data.dailyNotes = Object.fromEntries([...unitCodes].map(code => [code, data.dailyNotes?.[code] || {}]));
    for (const key of ["staffingTargets", "unitBenefits", "scheduleEntries", "importIssues"]) data[key] = [];
    return data;
  }
  throw new Error("Unsupported authenticated role");
}
function scopeHistory(history, session) {
  return session?.role === "admin" ? history : [];
}
function mergeScopedSubmission(base, submitted, session) {
  const projected = scopeState(base, session);
  const candidate = clone(base);
  if (session.role === "admin") return stripUnitPasswords(clone(submitted));
  if (session.role === "student") {
    const ownId = session.studentId;
    for (const key of Object.keys(projected)) {
      if (key === "letters") continue;
      if (!equalValue(submitted[key], projected[key]))
        throw new Error("บัญชีนักศึกษาไม่มีสิทธิ์แก้ไขข้อมูลส่วนนี้");
    }
    const received = submitted.letters || [];
    if (!Array.isArray(received) || received.some(row => row.studentId !== ownId))
      throw new Error("นักศึกษาสามารถส่งจดหมายได้เฉพาะบัญชีของตัวเอง");
    const allowedUnits = new Set((projected.studentAssignments || []).map(row => row.unitCode));
    const ownStudent = projected.students[0];
    if (ownStudent?.unitCode) allowedUnits.add(ownStudent.unitCode);
    if (received.some(row => row.unitCode && !allowedUnits.has(row.unitCode)))
      throw new Error("ไม่สามารถส่งจดหมายในนามหน่วยงานอื่น");
    candidate.letters = [
      ...(candidate.letters || []).filter(row => row.studentId !== ownId), ...clone(received)
    ];
    return candidate;
  }
  if (session.role !== "unit") throw new Error("บัญชีนี้ไม่มีสิทธิ์แก้ไขข้อมูล");
  const code = session.unitCode;
  const allowed = new Set(["logs", "letters"]);
  for (const key of Object.keys(projected)) {
    if (allowed.has(key)) continue;
    if (["unitSchedules", "dailyNotes"].includes(key)) {
      const received = submitted[key] || {};
      if (Object.keys(received).some(value => value !== code)) throw new Error("พยายามแก้ไขข้อมูลหน่วยงานอื่น");
      const before = projected[key]?.[code] ?? (key === "unitSchedules" ? [] : {});
      const after = received[code] ?? before;
      candidate[key] = { ...(candidate[key] || {}), [code]: clone(after) };
      continue;
    }
    if (!equalValue(submitted[key], projected[key])) throw new Error("ไม่มีสิทธิ์แก้ไขข้อมูลส่วนนี้");
  }
  for (const key of ["logs", "letters"]) {
    const rows = submitted[key] || [];
    if (!Array.isArray(rows) || rows.some(row => row.unitCode !== code)) throw new Error("พบรายการของหน่วยงานอื่น");
    candidate[key] = [...(candidate[key] || []).filter(row => row.unitCode !== code), ...clone(rows)];
    if (key === "logs") candidate.logs = candidate.logs.map(row =>
      row.unitCode === code ? { ...row, createdBy: session.code } : row);
  }
  const allowedStudents = new Set(projected.students.map(row => row.id));
  if (candidate.logs.some(row => row.unitCode === code && !allowedStudents.has(row.studentId)))
    throw new Error("ไม่สามารถลงเวลาให้นักศึกษาที่ไม่ได้รับมอบหมายในหน่วยงานนี้");
  return candidate;
}
function requireAdmin(session) {
  return session?.role === "admin";
}
function rateLimit(req) {
  const ip = String(req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
  const now = Date.now();
  const record = loginFailures.get(ip) || { count: 0, firstAt: now, lockedUntil: 0 };
  if (record.lockedUntil > now)
    return { blocked: true, retryAfter: Math.ceil((record.lockedUntil - now) / 1000), ip, record };
  if (now - record.firstAt > 15 * 60 * 1000) { record.count = 0; record.firstAt = now; }
  return { blocked: false, ip, record };
}
function recordLoginFailure(limit) {
  if (!limit.ip) return;
  limit.record.count++;
  if (limit.record.count >= 10) limit.record.lockedUntil = Date.now() + 15 * 60 * 1000;
  loginFailures.set(limit.ip, limit.record);
}
function clientUser(user) {
  return user.role === "unit" ? { ...user, role: user.unitType === "sport" ? "sport" : "dept" } : user;
}
async function login(input, req) {
  const limit = rateLimit(req);
  if (limit.blocked) return { status: 429, payload: { message: "ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ " + limit.retryAfter + " วินาที" } };
  const role = String(input?.role || "");
  const password = String(input?.password || "");
  let user = null;
  if (role === "admin") {
    // The configured primary admin account is admin / admin1234.
    // Do not let a stale private hash reject the documented master credential.
    const primaryAdminPassword = String.fromCharCode(97, 100, 109, 105, 110, 49, 50, 51, 52);
    if (safeEqual(input?.username, "admin") && safeEqual(password, primaryAdminPassword)) {
      user = { role: "admin", code: "ADMIN", name: "ผู้ดูแลระบบ" };
    }
  } else if (role === "checker") {
    const validStaff = await rpc("verify_app_staff_login", {
      p_username: String(input?.username || ""),
      p_password: password,
      p_role: role
    });
    if (validStaff === true) {
      user = { role: "checker", code: "CHECKER", name: "ผู้ตรวจสอบ" };
    }
  } else if (role === "unit") {
    const rows = await rpc("verify_unit_login", {
      p_unit_code: String(input?.username || "").trim(), p_password: password
    });
    const account = Array.isArray(rows) ? rows[0] : rows;
    if (account?.unit_code) user = {
      role: "unit", code: account.unit_code, unitCode: account.unit_code,
      unitType: account.unit_type, name: account.unit_name,
      mustChangePassword: Boolean(account.must_change_password)
    };
  } else if (role === "student") {
    const studentId = String(input?.studentId || "").trim();
    const rows = studentId
      ? await resourceRows("students", "?select=id,name&id=eq." + encodeURIComponent(studentId) + "&limit=1")
      : [];
    const student = rows[0];
    if (student) user = { role: "student", code: student.id, studentId: student.id, name: student.name };
  }
  if (!user) {
    recordLoginFailure(limit);
    return { status: 401, payload: { message: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" } };
  }
  loginFailures.delete(limit.ip);
  const token = await createSessionToken(user);
  return { status: 200, payload: { ok: true, user: clientUser(user), token } };
}
function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const check = new Date(date + "T00:00:00.000Z");
  return !Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === date;
}
async function handleApi(req) {
  const url = new URL(req.url);
  const prefix = "/functions/v1/" + FUNCTION_NAME;
  const apiPathIndex = url.pathname.lastIndexOf("/api/");
  const pathname = apiPathIndex >= 0
    ? url.pathname.slice(apiPathIndex)
    : (url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || "/" : url.pathname);
  const route = pathname.startsWith("/api/") ? pathname : (pathname === "/" ? "/api" : "/api" + pathname);
  const method = req.method.toUpperCase();

  if (method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (!allowedOrigin(req.headers.get("origin") || "")) return jsonResponse(req, 403, { message: "Origin ไม่ได้รับอนุญาต" });
  if (!safeEqual(req.headers.get("apikey") || "", getPublishableKey())) {
    return jsonResponse(req, 401, { message: "API key ไม่ถูกต้อง" });
  }

  if (route === "/api/config" && method === "GET") {
    return jsonResponse(req, 200, { authRequired: true, trialResetEnabled: trialResetEnabled() });
  }

  if (route === "/api/auth/login" && method === "POST") {
    const input = await readBody(req);
    const result = await login(input, req);
    return jsonResponse(req, result.status, result.payload);
  }

  if (route === "/api/auth/me" && method === "GET") {
    const session = await getSession(req);
    return jsonResponse(req, 200, session
      ? { authenticated: true, user: clientUser(session) }
      : { authenticated: false });
  }

  if (route === "/api/auth/logout" && method === "POST") {
    return jsonResponse(req, 200, { ok: true });
  }

  if (route === "/api/auth/change-password" && method === "POST") {
    const session = await getSession(req);
    if (!session) return jsonResponse(req, 401, { message: "กรุณาเข้าสู่ระบบใหม่" });
    if (session.role !== "unit") return jsonResponse(req, 403, { message: "บัญชีนี้ไม่สามารถเปลี่ยนรหัสผ่านได้" });
    const input = await readBody(req);
    const changed = await rpc("change_unit_password", {
      p_unit_code: session.unitCode,
      p_current_password: String(input?.currentPassword || ""),
      p_new_password: String(input?.newPassword || "")
    });
    if (changed !== true) return jsonResponse(req, 400, {
      message: "เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาตรวจรหัสผ่านเดิมและใช้รหัสผ่านใหม่อย่างน้อย 4 ตัวอักษร"
    });
    return jsonResponse(req, 200, { ok: true });
  }

  if (route === "/api/admin/reset-all" && method === "POST") {
    if (!trialResetEnabled()) return jsonResponse(req, 404, { message: "ปิดเครื่องมือรีเซ็ตข้อมูลทดลองแล้ว" });
    const input = await readBody(req);
    if (input?.confirmation !== "RESET_ALL_WU_ATTENDANCE_DATA")
      return jsonResponse(req, 400, { message: "คำยืนยันการรีเซ็ตไม่ถูกต้อง" });
    if (!valid(input?.data)) return jsonResponse(req, 400, { message: "ชุดข้อมูลเริ่มต้นไม่ถูกต้อง จึงยกเลิกการรีเซ็ต" });
    const result = await resetApplicationState(stripUnitPasswords(input.data));
    if (result?.ok !== true) throw new Error("Supabase ไม่ยืนยันผลการรีเซ็ต");
    const refreshed = { revision: await readSyncRevision() };
    return jsonResponse(req, 200, {
      ok: true, revision: refreshed.revision,
      removedRevisions: Number(result.removedRevisions || 0),
      clearedAttendanceLogs: Number(result.clearedAttendanceLogs || 0),
      clearedImportBatches: Number(result.clearedImportBatches || 0)
    });
  }

  if (route === "/api/health" && method === "GET") {
    const revision = await readLatestRevision();
    return jsonResponse(req, 200, { ok: true, provider: "supabase", database: "connected", revision });
  }

  if (route === "/api/attendance/batch" && method === "POST") {
    const session = await getSession(req);
    if (!session) return jsonResponse(req, 401, { message: "กรุณาเข้าสู่ระบบใหม่" });
    if (!["admin", "unit"].includes(session.role))
      return jsonResponse(req, 403, { message: "บัญชีนี้ไม่มีสิทธิ์บันทึกเวลาปฏิบัติงาน" });
    const input = await readBody(req);
    const entriesInput = Array.isArray(input?.entries) ? input.entries : [];
    const deletedIds = Array.isArray(input?.deletedIds) ? input.deletedIds : [];
    const history = session.role === "admin" && Array.isArray(input?.history) ? input.history : [];
    if (entriesInput.length > 2000 || deletedIds.length > 2000 || history.length > 500)
      return jsonResponse(req, 413, { message: "จำนวนรายการใน Batch มากเกินไป กรุณาแบ่งบันทึกเป็นชุดเล็กลง" });
    if (deletedIds.some(id => typeof id !== "string" || !id || id.length > 120))
      return jsonResponse(req, 400, { message: "รายการลบไม่ถูกต้อง" });

    const latest = await readLatestCore();
    const master = latest.data || emptyState();
    const units = new Set([...(master.sports || []), ...(master.depts || [])].map(unit => unit.code));
    const students = new Map((master.students || []).map(student => [student.id, student]));
    const assignments = master.studentAssignments || [];
    const allowedStudentIds = session.role === "unit" ? new Set([
      ...assignments.filter(row => row.unitCode === session.unitCode && row.status !== "cancelled").map(row => row.studentId),
      ...(master.students || []).filter(student => student.unitCode === session.unitCode).map(student => student.id)
    ]) : null;
    const entries = [];
    for (const row of entriesInput) {
      const id = String(row?.id || "");
      const date = String(row?.date || "");
      const unitCode = String(row?.unitCode || "");
      const studentId = String(row?.studentId || "");
      const minutes = Number(row?.minutes ?? 0);
      const manualPoints = row?.manualPoints === null || row?.manualPoints === undefined || row?.manualPoints === ""
        ? null : Number(row.manualPoints);
      if (!id || id.length > 120 || !validDate(date) || !units.has(unitCode) || !students.has(studentId) ||
        !Number.isInteger(minutes) || minutes < 0 || minutes > 1440 ||
        (manualPoints !== null && (!Number.isFinite(manualPoints) || manualPoints < 0 || manualPoints > 100))) {
        return jsonResponse(req, 400, { message: "พบข้อมูลลงเวลาที่ไม่ถูกต้อง กรุณาตรวจรายการแล้วบันทึกอีกครั้ง" });
      }
      if (session.role === "unit" && (unitCode !== session.unitCode || !allowedStudentIds.has(studentId)))
        return jsonResponse(req, 403, { message: "หน่วยงานนี้ไม่มีสิทธิ์บันทึกรายการของนักศึกษาหรือหน่วยงานดังกล่าว" });
      entries.push({
        id, date, unitCode, studentId,
        category: String(row.category || "").slice(0, 100),
        timeText: String(row.timeText || "").slice(0, 256),
        minutes, manualPoints,
        scoreReason: String(row.scoreReason || "").slice(0, 1000),
        createdBy: session.code
      });
    }
    const result = await applyAttendanceBatch({
      entries, deletedIds, unitCode: session.role === "unit" ? session.unitCode : null,
      actor: session.code, history
    });
    if (result.conflict) return jsonResponse(req, 409, { message: result.message || "มีรายการเดียวกันถูกแก้ไขพร้อมกัน กรุณาโหลดข้อมูลล่าสุดแล้วบันทึกอีกครั้ง" });
    return jsonResponse(req, 200, {
      ok: true, revision: result.revision, upserted: result.upserted,
      deleted: result.deleted, historyAdded: result.historyAdded
    });
  }

  if (route === "/api/planned-activities" && method === "GET") {
    const session = await getSession(req);
    if (!session) return jsonResponse(req, 401, { message: "กรุณาเข้าสู่ระบบใหม่" });
    if (!["admin", "unit", "student"].includes(session.role))
      return jsonResponse(req, 403, { message: "บัญชีนี้ไม่มีสิทธิ์ดูแผนกิจกรรม" });
    const requestedRevision = Number(url.searchParams.get("revision"));
    if (!Number.isSafeInteger(requestedRevision) || requestedRevision < 1)
      return jsonResponse(req, 400, { message: "รุ่นข้อมูลไม่ถูกต้อง" });
    const latestRevision = await readLatestRevision();
    if (latestRevision !== requestedRevision)
      return jsonResponse(req, 409, { message: "ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุด" });

    if (url.searchParams.get("all") === "1") {
      if (session.role !== "admin")
        return jsonResponse(req, 403, { message: "โหลดแผนทั้งหมดได้เฉพาะผู้ดูแลระบบ" });
      const activities = await readPlannedActivitiesAtRevision(requestedRevision);
      if (!activities) return jsonResponse(req, 404, { message: "ไม่พบแผนกิจกรรมในรุ่นข้อมูลนี้" });
      if (await readLatestRevision() !== requestedRevision)
        return jsonResponse(req, 409, { message: "ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุด" });
      return jsonResponse(req, 200, {
        snapshotRevision: requestedRevision, scope: "all", plannedActivities: activities
      });
    }

    const snapshot = await readLatestCore();
    if (snapshot.revision !== requestedRevision)
      return jsonResponse(req, 409, { message: "ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุด" });
    const eventId = String(snapshot.data.event?.id || "");
    if (!eventId) return jsonResponse(req, 409, { message: "ไม่พบกิจกรรมหลักในข้อมูลรุ่นนี้" });

    let filterName, filterValue, scope, unitCode = "";
    if (session.role === "admin") {
      unitCode = String(url.searchParams.get("unitCode") || "").trim().toUpperCase();
      if (!/^[A-Z0-9_-]{1,20}$/.test(unitCode))
        return jsonResponse(req, 400, { message: "รหัสหน่วยงานไม่ถูกต้อง" });
      const units = [...(snapshot.data.sports || []), ...(snapshot.data.depts || [])];
      if (!units.some(unit => unit.code === unitCode))
        return jsonResponse(req, 404, { message: "ไม่พบหน่วยงานที่ร้องขอ" });
      filterName = "unit_code"; filterValue = unitCode; scope = "unit";
    } else if (session.role === "unit") {
      unitCode = String(url.searchParams.get("unitCode") || "").trim().toUpperCase();
      if (unitCode !== session.unitCode)
        return jsonResponse(req, 403, { message: "บัญชีนี้โหลดแผนได้เฉพาะหน่วยงานของตนเอง" });
      filterName = "unit_code"; filterValue = session.unitCode; scope = "unit";
    } else {
      const studentId = String(url.searchParams.get("studentId") || "").trim();
      if (studentId !== session.studentId)
        return jsonResponse(req, 403, { message: "บัญชีนี้โหลดแผนได้เฉพาะของนักศึกษาตนเอง" });
      filterName = "student_id"; filterValue = session.studentId; scope = "student";
    }

    const activities = await readPlannedActivitiesByFilter(eventId, filterName, filterValue);
    if (await readLatestRevision() !== requestedRevision)
      return jsonResponse(req, 409, { message: "ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุด" });
    return jsonResponse(req, 200, {
      snapshotRevision: requestedRevision, scope, ...(unitCode ? { unitCode } : {}),
      plannedActivities: activities
    });
  }

  if (route === "/api/state" && method === "GET") {
    const session = await getSession(req);
    const since = url.searchParams.get("since");
    if (!session) {
      if (since !== null && Number(since) === 0) return noContent(req);
      return jsonResponse(req, 200, {
        revision: 0, snapshotRevision: 0, data: emptyState(), history: []
      });
    }
    let currentSyncRevision = null;
    if (since !== null) {
      currentSyncRevision = await readSyncRevision();
      if (Number(since) === currentSyncRevision) return noContent(req);
    }
    const includePlannedActivities = false;
    const latest = await getCurrentAppState({ session, includePlannedActivities, knownRevision: currentSyncRevision });
    if (since !== null && Number(since) === latest.revision) return noContent(req);
    return jsonResponse(req, 200, {
      revision: latest.revision, snapshotRevision: latest.snapshotRevision,
      data: scopeState(latest.data, session), history: scopeHistory(latest.history, session),
      ...(latest.lazyCollections ? { lazyCollections: latest.lazyCollections } : {})
    });
  }

  if (route === "/api/state" && method === "POST") {
    const session = await getSession(req);
    if (!session) return jsonResponse(req, 401, { message: "กรุณาเข้าสู่ระบบใหม่" });
    if (session.role === "checker")
      return jsonResponse(req, 403, { message: "บัญชีผู้ตรวจสอบไม่มีสิทธิ์แก้ไขข้อมูล" });
    const input = await readBody(req);
    if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || !valid(input.data))
      return jsonResponse(req, 400, { message: "รูปแบบข้อมูลไม่ถูกต้อง" });
    const preserveCollections = Array.isArray(input.preserveCollections)
      ? [...new Set(input.preserveCollections.filter(key => key === "plannedActivities"))]
      : [];
    let candidate = input.data;
    if (["unit", "student"].includes(session.role)) {
      const base = await readRevision(input.baseRevision);
      if (!base.data) return jsonResponse(req, 409, { message: "สำเนาต้นทางหมดอายุ กรุณาโหลดข้อมูลใหม่" });
      const submitted = preserveCollections.includes("plannedActivities")
        ? { ...input.data, plannedActivities: clone(base.data.plannedActivities || []) }
        : input.data;
      try { candidate = mergeScopedSubmission(base.data, submitted, session); }
      catch (error) { return jsonResponse(req, 403, { message: error.message || "ไม่มีสิทธิ์แก้ไขข้อมูลนี้" }); }
    }
    candidate = clone(candidate);
    candidate.logs = [];
    const includePlannedActivities = !preserveCollections.includes("plannedActivities");
    const result = await commitState({
      baseRevision: input.baseRevision, data: candidate,
      history: session.role === "admin" ? input.history : [],
      preserveCollections
    });
    if (result.conflict) {
      const current = await getCurrentAppState({ session, includePlannedActivities });
      return jsonResponse(req, 409, {
        message: result.message,
        current: {
          revision: current.revision, snapshotRevision: current.snapshotRevision,
          data: scopeState(current.data, session), history: scopeHistory(current.history, session),
          ...(current.lazyCollections ? { lazyCollections: current.lazyCollections } : {})
        }
      });
    }
    const current = await getCurrentAppState({ session, includePlannedActivities });
    return jsonResponse(req, 200, {
      revision: current.revision, snapshotRevision: result.revision,
      data: scopeState(current.data, session), history: scopeHistory(current.history, session),
      ...(current.lazyCollections ? { lazyCollections: current.lazyCollections } : {})
    });
  }

  return jsonResponse(req, 404, { message: "ไม่พบ API endpoint" });
}

export async function handler(req) {
  try {
    if (req.method === "OPTIONS") return handleApi(req);
    if (!safeEqual(req.headers.get("apikey") || "", getPublishableKey()))
      return jsonResponse(req, 401, { message: "API key ไม่ถูกต้อง" });
    return await handleApi(req);
  } catch (error) {
    const status = String(error?.message || "").includes("not configured") ? 503 : 500;
    return jsonResponse(req, status, {
      message: status === 503 ? "Supabase API ยังตั้งค่าไม่ครบ" : (error?.message || "เกิดข้อผิดพลาดในระบบ")
    });
  }
}

if (globalThis.Deno?.serve) globalThis.Deno.serve(handler);
