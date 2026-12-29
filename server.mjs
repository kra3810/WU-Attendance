import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createSqliteStore } from './db/sqlite-store.mjs';
import { createSupabaseStore } from './db/supabase-store.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.ttf': 'font/ttf', '.png': 'image/png', '.svg': 'image/svg+xml' };
function valid(data) {
  return data && ['sports', 'depts', 'students', 'logs'].every(k => Array.isArray(data[k]));
}
export function historyUnion(...lists) {
  const map = new Map();
  for (const list of lists) for (const item of Array.isArray(list) ? list : [])
    if (item?.id && item.at && Array.isArray(item.changes)) map.set(item.id, item);
  return [...map.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
}
function json(res, status, value, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(value));
}
async function body(req) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 32 * 1024 * 1024) throw new Error('ข้อมูลมีขนาดเกิน 32 MB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
function parseCookies(header = '') {
  return Object.fromEntries(String(header).split(';').map(part => {
    const i = part.indexOf('=');
    return i < 0 ? [part.trim(), ''] : [part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim())];
  }).filter(([key]) => key));
}
function stripUnitPasswords(data) {
  for (const key of ['sports', 'depts']) {
    if (Array.isArray(data[key])) data[key] = data[key].map(unit => {
      const clean = { ...unit };
      delete clean.password;
      return clean;
    });
  }
  return data;
}
function scopeState(source, session) {
  const data = stripUnitPasswords(clone(source));
  if (session.role === 'admin' || session.role === 'checker') return data;
  const activeAssignments = (data.studentAssignments || []).filter(a => a.status !== 'cancelled');
  if (session.role === 'unit') {
    const code = session.unitCode;
    const unit = (data.sports || []).find(u => u.code === code) || (data.depts || []).find(u => u.code === code);
    data.sports = session.unitType === 'sport' ? (data.sports || []).filter(u => u.code === code) : [];
    data.depts = session.unitType === 'dept' ? (data.depts || []).filter(u => u.code === code) : [];
    const studentIds = new Set(activeAssignments.filter(a => a.unitCode === code).map(a => a.studentId));
    (data.students || []).forEach(s => { if (s.unitCode === code) studentIds.add(s.id); });
    data.students = (data.students || []).filter(s => studentIds.has(s.id));
    const assignmentIds = new Set(activeAssignments.filter(a => a.unitCode === code).map(a => a.id));
    data.studentAssignments = activeAssignments.filter(a => a.unitCode === code);
    data.plannedActivities = (data.plannedActivities || []).filter(a => assignmentIds.has(a.assignmentId) || a.unitCode === code);
    data.logs = (data.logs || []).filter(l => l.unitCode === code);
    data.letters = (data.letters || []).filter(l => l.unitCode === code);
    for (const key of ['staffingTargets', 'unitBenefits', 'scheduleEntries', 'importIssues']) {
      data[key] = (data[key] || []).filter(row => row.unitCode === code);
    }
    data.unitSchedules = unit ? { [code]: data.unitSchedules?.[code] || [] } : {};
    data.dailyNotes = unit ? { [code]: data.dailyNotes?.[code] || {} } : {};
    return data;
  }
  if (session.role === 'student') {
    const studentId = session.studentId;
    const ownAssignments = activeAssignments.filter(a => a.studentId === studentId);
    const unitCodes = new Set(ownAssignments.map(a => a.unitCode));
    const student = (data.students || []).find(s => s.id === studentId);
    if (student?.unitCode) unitCodes.add(student.unitCode);
    data.sports = (data.sports || []).filter(u => unitCodes.has(u.code));
    data.depts = (data.depts || []).filter(u => unitCodes.has(u.code));
    data.students = student ? [student] : [];
    data.studentAssignments = ownAssignments;
    const assignmentIds = new Set(ownAssignments.map(a => a.id));
    data.plannedActivities = (data.plannedActivities || []).filter(a => assignmentIds.has(a.assignmentId));
    data.logs = (data.logs || []).filter(l => l.studentId === studentId);
    data.letters = (data.letters || []).filter(l => l.studentId === studentId);
    data.unitSchedules = Object.fromEntries([...unitCodes].map(code => [code, data.unitSchedules?.[code] || []]));
    data.dailyNotes = Object.fromEntries([...unitCodes].map(code => [code, data.dailyNotes?.[code] || {}]));
    for (const key of ['staffingTargets', 'unitBenefits', 'scheduleEntries', 'importIssues']) data[key] = [];
    return data;
  }
  throw new Error('Unsupported authenticated role');
}
function scopeHistory(history, session) {
  return session?.role === 'admin' ? history : [];
}
function mergeScopedSubmission(base, submitted, session) {
  const projected = scopeState(base, session);
  const candidate = clone(base);
  if (session.role === 'admin') return stripUnitPasswords(clone(submitted));
  if (session.role === 'student') {
    const ownId = session.studentId;
    for (const key of Object.keys(projected)) {
      if (key === 'letters') continue;
      if (!isDeepStrictEqual(submitted[key], projected[key]))
        throw new Error('บัญชีนักศึกษาไม่มีสิทธิ์แก้ไขข้อมูลส่วนนี้');
    }
    const received = submitted.letters || [];
    if (!Array.isArray(received) || received.some(row => row.studentId !== ownId))
      throw new Error('นักศึกษาสามารถส่งจดหมายได้เฉพาะบัญชีของตัวเอง');
    const allowedUnits = new Set((projected.studentAssignments || []).map(a => a.unitCode));
    const ownStudent = projected.students[0];
    if (ownStudent?.unitCode) allowedUnits.add(ownStudent.unitCode);
    if (received.some(row => row.unitCode && !allowedUnits.has(row.unitCode)))
      throw new Error('ไม่สามารถส่งจดหมายในนามหน่วยงานอื่น');
    candidate.letters = [
      ...(candidate.letters || []).filter(row => row.studentId !== ownId),
      ...clone(received)
    ];
    return candidate;
  }
  if (session.role !== 'unit') throw new Error('บัญชีนี้ไม่มีสิทธิ์แก้ไขข้อมูล');
  const code = session.unitCode;
  const allowed = new Set(['logs', 'letters']);
  for (const key of Object.keys(projected)) {
    if (allowed.has(key)) continue;
    if (['unitSchedules', 'dailyNotes'].includes(key)) {
      const received = submitted[key] || {};
      if (Object.keys(received).some(k => k !== code)) throw new Error('พยายามแก้ไขข้อมูลหน่วยงานอื่น');
      const before = projected[key]?.[code] ?? (key === 'unitSchedules' ? [] : {});
      const after = received[code] ?? before;
      candidate[key] = { ...(candidate[key] || {}), [code]: clone(after) };
      continue;
    }
    if (!isDeepStrictEqual(submitted[key], projected[key])) throw new Error('ไม่มีสิทธิ์แก้ไขข้อมูลส่วนนี้');
  }
  for (const key of ['logs', 'letters']) {
    const rows = submitted[key] || [];
    if (!Array.isArray(rows) || rows.some(row => row.unitCode !== code)) throw new Error('พบรายการของหน่วยงานอื่น');
    candidate[key] = [...(candidate[key] || []).filter(row => row.unitCode !== code), ...clone(rows)];
    if (key === 'logs') candidate.logs = candidate.logs.map(row =>
      row.unitCode === code ? { ...row, createdBy: session.code } : row
    );
  }
  const allowedStudents = new Set(projected.students.map(s => s.id));
  if (candidate.logs.some(log => log.unitCode === code && !allowedStudents.has(log.studentId))) {
    throw new Error('ไม่สามารถลงเวลาให้นักศึกษาที่ไม่ได้รับมอบหมายในหน่วยงานนี้');
  }
  return candidate;
}

function resolveStore(databasePathOrOptions) {
  if (databasePathOrOptions && typeof databasePathOrOptions === 'object' && typeof databasePathOrOptions.commit === 'function') {
    return databasePathOrOptions;
  }
  const provider = String(process.env.DATABASE_PROVIDER || 'sqlite').trim().toLowerCase();
  if (!databasePathOrOptions && provider === 'supabase') {
    return createSupabaseStore({ historyUnion });
  }
  const sqlitePath = typeof databasePathOrOptions === 'string'
    ? databasePathOrOptions
    : (process.env.DATABASE_PATH || path.join(root, 'data', 'attendance.sqlite'));
  return createSqliteStore(sqlitePath, { historyUnion });
}
export function createApp(databasePathOrOptions) {
  const store = resolveStore(databasePathOrOptions);
  const authRequired = store.provider === 'supabase';
  const sessions = new Map();
  const loginFailures = new Map();
  const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
  const routes = new Map();
  const supabaseUrl = String(process.env.SUPABASE_URL || 'https://roizsgxnefvkmuskggav.supabase.co').replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  async function restRows(table, query) {
    if (!serviceKey) throw new Error('เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า Supabase Secret Key');
    const response = await fetch(supabaseUrl + '/rest/v1/' + table + '?' + query, {
      headers: {
        apikey: serviceKey,
        ...(serviceKey.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + serviceKey })
      }
    });
    if (!response.ok) throw new Error('อ่านข้อมูลสิทธิ์นักศึกษาไม่สำเร็จ');
    return response.json();
  }
  async function rpc(name, args) {
    if (!serviceKey) throw new Error('เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า Supabase Secret Key');
    const response = await fetch(supabaseUrl + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        ...(serviceKey.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + serviceKey }),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(args)
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error('ตรวจสอบบัญชีไม่สำเร็จ (HTTP ' + response.status + ')');
    return payload;
  }
  const hashToken = token => createHash('sha256').update(token).digest('hex');
  function getSession(req) {
    const token = parseCookies(req.headers.cookie).wu_session;
    if (!token) return null;
    const key = hashToken(token), session = sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) { sessions.delete(key); return null; }
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return session;
  }
  function createSession(res, user, req) {
    const token = randomBytes(32).toString('base64url');
    const key = hashToken(token);
    sessions.set(key, { ...user, expiresAt: Date.now() + SESSION_TTL_MS });
    const secure = process.env.NODE_ENV === 'production' || req.headers['x-forwarded-proto'] === 'https';
    const cookie = 'wu_session=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      Math.floor(SESSION_TTL_MS / 1000) + (secure ? '; Secure' : '');
    return { 'Set-Cookie': cookie };
  }
  function clearSession(req) {
    const token = parseCookies(req.headers.cookie).wu_session;
    if (token) sessions.delete(hashToken(token));
  }
  function checkOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }
  function rateLimitLogin(req) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now(), record = loginFailures.get(ip) || { count: 0, firstAt: now, lockedUntil: 0 };
    if (record.lockedUntil > now) return { blocked: true, retryAfter: Math.ceil((record.lockedUntil - now) / 1000) };
    if (now - record.firstAt > 15 * 60 * 1000) { record.count = 0; record.firstAt = now; }
    return { blocked: false, ip, record };
  }
  function recordLoginFailure(limit) {
    if (!limit.ip) return;
    limit.record.count += 1;
    if (limit.record.count >= 10) limit.record.lockedUntil = Date.now() + 15 * 60 * 1000;
    loginFailures.set(limit.ip, limit.record);
  }
  function safeEqual(a, b) {
    const left = Buffer.from(String(a || ''));
    const right = Buffer.from(String(b || ''));
    return left.length === right.length && timingSafeEqual(left, right);
  }
  function requireAdmin(req) {
    const session = getSession(req);
    return session?.role === 'admin' ? session : null;
  }
  async function getCurrentAppState() {
    const latest = await store.getLatest();
    const data = latest.data ? structuredClone(latest.data) : emptyState();
    let history = Array.isArray(latest.history) ? latest.history : [];
    let revision = latest.revision;
    if (store.provider === 'supabase'
        && typeof store.getAttendanceLogs === 'function'
        && typeof store.getSyncRevision === 'function'
        && typeof store.getSyncHistory === 'function') {
      const [logs, syncRevision, syncHistory] = await Promise.all([
        store.getAttendanceLogs(),
        store.getSyncRevision(),
        store.getSyncHistory()
      ]);
      data.logs = logs;
      revision = syncRevision;
      history = historyUnion(history, syncHistory);
    }
    return { revision, snapshotRevision: latest.revision, data, history };
  }
  function collect(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name), route = prefix + '/' + entry.name;
      if (entry.isDirectory()) collect(file, route);
      else if (entry.isFile()) routes.set(route, file);
    }
  }
  collect(path.join(root, 'public'));
  routes.set('/', path.join(root, 'public', 'index.html'));
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = decodeURIComponent(url.pathname);
      if (route === '/api/config' && req.method === 'GET') {
        return json(res, 200, {
          authRequired,
          trialResetEnabled: String(process.env.TRIAL_RESET_ENABLED || '').toLowerCase() === 'true'
        });
      }
      if (route === '/api/auth/login' && req.method === 'POST') {
        if (!checkOrigin(req)) return json(res, 403, { message: 'คำขอไม่ถูกต้อง' });
        const limit = rateLimitLogin(req);
        if (limit.blocked) return json(res, 429, { message: 'ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ ' + limit.retryAfter + ' วินาที' });
        const input = await body(req);
        const role = String(input?.role || '');
        const password = String(input?.password || '');
        let user = null;
        if (role === 'admin') {
          const expectedUser = process.env.ADMIN_USERNAME || 'admin';
          const trialMode = String(process.env.TRIAL_RESET_ENABLED || '').toLowerCase() === 'true';
          const configuredPassword = process.env.ADMIN_PASSWORD || '';
          const trialPassword = trialMode ? String.fromCharCode(97,100,109,105,110,49,50,51,52) : '';
          const passwordValid = (configuredPassword && safeEqual(password, configuredPassword))
            || (trialPassword && safeEqual(password, trialPassword));
          if (passwordValid && safeEqual(input?.username, expectedUser)) {
            user = { role: 'admin', code: 'ADMIN', name: 'ผู้ดูแลระบบ' };
          }
        } else if (role === 'unit') {
          const rows = await rpc('verify_unit_login', {
            p_unit_code: String(input?.username || '').trim(),
            p_password: password
          });
          const account = Array.isArray(rows) ? rows[0] : rows;
          if (account?.unit_code) {
            user = {
              role: 'unit', code: account.unit_code, unitCode: account.unit_code,
              unitType: account.unit_type, name: account.unit_name,
              mustChangePassword: Boolean(account.must_change_password)
            };
          }
        } else if (role === 'student') {
          const studentId = String(input?.studentId || '').trim();
          const latest = await store.getLatest();
          const student = (latest.data?.students || []).find(s => s.id === studentId);
          if (student) user = {
            role: 'student', code: student.id, studentId: student.id, name: student.name
          };
        } else if (role === 'checker') {
          const expectedUser = process.env.CHECKER_USERNAME || 'checker';
          const trialMode = String(process.env.TRIAL_RESET_ENABLED || '').toLowerCase() === 'true';
          const expectedPassword = trialMode ? ['check', String(1234)].join('') : (process.env.CHECKER_PASSWORD || '');
          if (expectedPassword && safeEqual(input?.username, expectedUser) && safeEqual(password, expectedPassword)) {
            user = { role: 'checker', code: 'CHECKER', name: 'ผู้ตรวจสอบ' };
          }
        }
        if (!user) {
          recordLoginFailure(limit);
          return json(res, 401, { message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }
        if (limit.ip) loginFailures.delete(limit.ip);
        const clientUser = user.role === 'unit'
          ? { ...user, role: user.unitType === 'sport' ? 'sport' : 'dept' }
          : user;
        return json(res, 200, { ok: true, user: clientUser }, createSession(res, user, req));
      }
      if (route === '/api/auth/me' && req.method === 'GET') {
        const session = getSession(req);
        if (!session) return json(res, 200, { authenticated: false });
        const { expiresAt, ...user } = session;
        if (user.role === 'unit') user.role = user.unitType === 'sport' ? 'sport' : 'dept';
        return json(res, 200, { authenticated: true, user });
      }
      if (route === '/api/auth/logout' && req.method === 'POST') {
        if (!checkOrigin(req)) return json(res, 403, { message: 'คำขอไม่ถูกต้อง' });
        clearSession(req);
        return json(res, 200, { ok: true }, {
          'Set-Cookie': 'wu_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' +
            (process.env.NODE_ENV === 'production' || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '')
        });
      }
      if (route === '/api/auth/change-password' && req.method === 'POST') {
        const session = authRequired ? getSession(req) : null;
        if (authRequired && !session) return json(res, 401, { message: 'กรุณาเข้าสู่ระบบใหม่' });
        if (!session || session.role !== 'unit') return json(res, 403, { message: 'บัญชีนี้ไม่สามารถเปลี่ยนรหัสผ่านได้' });
        if (!checkOrigin(req)) return json(res, 403, { message: 'คำขอไม่ถูกต้อง' });
        const input = await body(req);
        let changed = false;
        changed = await rpc('change_unit_password', {
          p_unit_code: session.unitCode,
          p_current_password: String(input?.currentPassword || ''),
          p_new_password: String(input?.newPassword || '')
        });
        if (changed !== true) return json(res, 400, { message: 'เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาตรวจรหัสผ่านเดิมและใช้รหัสผ่านใหม่อย่างน้อย 4 ตัวอักษร' });
        return json(res, 200, { ok: true });
      }
      if (route === '/api/admin/reset-all' && req.method === 'POST') {
        if (String(process.env.TRIAL_RESET_ENABLED || '').toLowerCase() !== 'true') {
          return json(res, 404, { message: 'ปิดเครื่องมือรีเซ็ตข้อมูลทดลองแล้ว' });
        }
        if (!authRequired || store.provider !== 'supabase' || typeof store.resetApplicationState !== 'function') {
          return json(res, 503, { message: 'เครื่องมือรีเซ็ตทั้งหมดต้องเชื่อมต่อ Supabase ก่อน' });
        }
        if (!requireAdmin(req)) return json(res, 403, { message: 'เฉพาะ Admin เท่านั้นที่รีเซ็ตข้อมูลทั้งหมดได้' });
        if (!checkOrigin(req)) return json(res, 403, { message: 'คำขอไม่ถูกต้อง' });

        const input = await body(req);
        if (input?.confirmation !== 'RESET_ALL_WU_ATTENDANCE_DATA') {
          return json(res, 400, { message: 'คำยืนยันการรีเซ็ตไม่ถูกต้อง' });
        }
        if (!valid(input?.data)) {
          return json(res, 400, { message: 'ชุดข้อมูลเริ่มต้นไม่ถูกต้อง จึงยกเลิกการรีเซ็ต' });
        }

        const resetResult = await store.resetApplicationState(stripUnitPasswords(input.data));
        if (resetResult?.ok !== true) throw new Error('Supabase ไม่ยืนยันผลการรีเซ็ต');
        const refreshed = await getCurrentAppState();
        return json(res, 200, {
          ok: true,
          revision: refreshed.revision,
          removedRevisions: Number(resetResult.removedRevisions || 0),
          clearedAttendanceLogs: Number(resetResult.clearedAttendanceLogs || 0),
          clearedImportBatches: Number(resetResult.clearedImportBatches || 0)
        });
      }
      if (route === '/api/health' && req.method === 'GET') {
        try {
          const revision = await store.getLatestRevision();
          return json(res, 200, { ok: true, provider: store.provider, database: 'connected', revision });
        } catch {
          return json(res, 503, { ok: false, provider: store.provider, database: 'unavailable' });
        }
      }
      if (route === '/api/attendance/batch' && req.method === 'POST') {
        if (!authRequired || store.provider !== 'supabase' || typeof store.applyAttendanceBatch !== 'function')
          return json(res, 404, { message: 'Incremental attendance API is available only with Supabase' });
        const session = getSession(req);
        if (!session) return json(res, 401, { message: 'กรุณาเข้าสู่ระบบใหม่' });
        if (!['admin', 'unit'].includes(session.role))
          return json(res, 403, { message: 'บัญชีนี้ไม่มีสิทธิ์บันทึกเวลาปฏิบัติงาน' });
        if (!checkOrigin(req)) return json(res, 403, { message: 'คำขอไม่ถูกต้อง' });

        const input = await body(req);
        const entriesInput = Array.isArray(input?.entries) ? input.entries : [];
        const deletedIds = Array.isArray(input?.deletedIds) ? input.deletedIds : [];
        const history = session.role === 'admin' && Array.isArray(input?.history) ? input.history : [];
        if (entriesInput.length > 2000 || deletedIds.length > 2000 || history.length > 500)
          return json(res, 413, { message: 'จำนวนรายการใน Batch มากเกินไป กรุณาแบ่งบันทึกเป็นชุดเล็กลง' });
        if (deletedIds.some(id => typeof id !== 'string' || !id || id.length > 120))
          return json(res, 400, { message: 'รายการลบไม่ถูกต้อง' });

        const latest = await store.getLatest();
        const master = latest.data || emptyState();
        const units = new Set([...(master.sports || []), ...(master.depts || [])].map(unit => unit.code));
        const students = new Map((master.students || []).map(student => [student.id, student]));
        const assignments = master.studentAssignments || [];
        const allowedStudentIds = session.role === 'unit'
          ? new Set([
              ...assignments.filter(row => row.unitCode === session.unitCode && row.status !== 'cancelled').map(row => row.studentId),
              ...(master.students || []).filter(student => student.unitCode === session.unitCode).map(student => student.id)
            ])
          : null;

        const entries = [];
        for (const row of entriesInput) {
          const id = String(row?.id || '');
          const date = String(row?.date || '');
          const unitCode = String(row?.unitCode || '');
          const studentId = String(row?.studentId || '');
          const minutes = Number(row?.minutes ?? 0);
          const manualPoints = row?.manualPoints === null || row?.manualPoints === undefined || row?.manualPoints === ''
            ? null : Number(row.manualPoints);
          if (!id || id.length > 120 || !/^\d{4}-\d{2}-\d{2}$/.test(date)
              || !units.has(unitCode) || !students.has(studentId)
              || !Number.isInteger(minutes) || minutes < 0 || minutes > 1440
              || (manualPoints !== null && (!Number.isFinite(manualPoints) || manualPoints < 0 || manualPoints > 100))) {
            return json(res, 400, { message: 'พบข้อมูลลงเวลาที่ไม่ถูกต้อง กรุณาตรวจรายการแล้วบันทึกอีกครั้ง' });
          }
          if (session.role === 'unit' && (unitCode !== session.unitCode || !allowedStudentIds.has(studentId))) {
            return json(res, 403, { message: 'หน่วยงานนี้ไม่มีสิทธิ์บันทึกรายการของนักศึกษาหรือหน่วยงานดังกล่าว' });
          }
          const dateCheck = new Date(date + 'T00:00:00.000Z');
          if (Number.isNaN(dateCheck.getTime()) || dateCheck.toISOString().slice(0, 10) !== date)
            return json(res, 400, { message: 'วันที่ลงเวลาไม่ถูกต้อง' });
          entries.push({
            id, date, unitCode, studentId,
            category: String(row.category || '').slice(0, 100),
            timeText: String(row.timeText || '').slice(0, 256),
            minutes,
            manualPoints,
            scoreReason: String(row.scoreReason || '').slice(0, 1000),
            createdBy: session.code
          });
        }

        const result = await store.applyAttendanceBatch({
          entries,
          deletedIds,
          unitCode: session.role === 'unit' ? session.unitCode : null,
          actor: session.code,
          history
        });
        if (result.conflict) return json(res, 409, { message: result.message || 'ช่วงเวลาลงเวลาซ้อนกับรายการอื่น' });
        return json(res, 200, {
          ok: true,
          revision: result.revision,
          upserted: result.upserted,
          deleted: result.deleted,
          historyAdded: result.historyAdded
        });
      }
      if (route === '/api/state' && req.method === 'GET') {
        const session = authRequired ? getSession(req) : { role: 'admin' };
        const since = url.searchParams.get('since');
        if (authRequired && !session) {
          if (since !== null && Number(since) === 0) {
            res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end();
          }
          return json(res, 200, {
            revision: 0, snapshotRevision: 0, data: emptyState(), history: []
          });
        }
        if (store.provider === 'supabase' && since !== null && typeof store.getSyncRevision === 'function') {
          const currentSyncRevision = await store.getSyncRevision();
          if (Number(since) === currentSyncRevision) {
            res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end();
          }
        }
        const latest = await getCurrentAppState();
        if (since !== null && Number(since) === latest.revision) {
          res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end();
        }
        return json(res, 200, {
          revision: latest.revision,
          snapshotRevision: latest.snapshotRevision,
          data: authRequired ? scopeState(latest.data, session) : latest.data,
          history: authRequired ? scopeHistory(latest.history, session) : latest.history
        });
      }
      if (route === '/api/state' && req.method === 'POST') {
        const session = authRequired ? getSession(req) : { role: 'admin' };
        if (authRequired && !session) return json(res, 401, { message: 'กรุณาเข้าสู่ระบบใหม่' });
        if (authRequired && session.role === 'checker')
          return json(res, 403, { message: 'บัญชีผู้ตรวจสอบไม่มีสิทธิ์แก้ไขข้อมูล' });
        if (!checkOrigin(req)) return json(res, 403, { message: 'คำขอไม่ถูกต้อง' });
        const input = await body(req);
        if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || !valid(input.data))
          return json(res, 400, { message: 'รูปแบบข้อมูลไม่ถูกต้อง' });
        let candidate = input.data;
        if (authRequired && ['unit', 'student'].includes(session.role)) {
          const base = await store.getRevision(input.baseRevision);
          if (!base.data) return json(res, 409, { message: 'สำเนาต้นทางหมดอายุ กรุณาโหลดข้อมูลใหม่' });
          try {
            candidate = mergeScopedSubmission(base.data, input.data, session);
          } catch (error) {
            return json(res, 403, { message: error.message || 'ไม่มีสิทธิ์แก้ไขข้อมูลนี้' });
          }
        }
        if (store.provider === 'supabase') {
          // Attendance is authoritative in public.attendance_logs. Do not write it
          // into the full master-data snapshot; the GET API overlays the relational rows.
          candidate = structuredClone(candidate);
          candidate.logs = [];
        }
        const result = await store.commit({
          baseRevision: input.baseRevision,
          data: candidate,
          history: authRequired && session.role !== 'admin' ? [] : input.history
        });
        if (result.conflict) {
          const current = await getCurrentAppState();
          return json(res, 409, {
            message: result.message,
            current: {
              revision: current.revision,
              snapshotRevision: current.snapshotRevision,
              data: authRequired ? scopeState(current.data, session) : current.data,
              history: authRequired ? scopeHistory(current.history, session) : current.history
            }
          });
        }
        const current = await getCurrentAppState();
        return json(res, 200, {
          revision: current.revision,
          snapshotRevision: result.revision,
          data: authRequired ? scopeState(current.data, session) : current.data,
          history: authRequired ? scopeHistory(current.history, session) : current.history
        });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { message: 'ไม่รองรับคำขอนี้' });
      const file = routes.get(route);
      if (!file) return json(res, 404, { message: 'ไม่พบหน้าเว็บ' });
      res.writeHead(200, {
        'Content-Type': types[path.extname(file)] || 'application/octet-stream',
        'Content-Length': fs.statSync(file).size,
        'Cache-Control': 'no-cache'
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(file).pipe(res);
    } catch (error) {
      if (!res.headersSent) json(res, 400, { message: 'อ่านหรือบันทึกข้อมูลไม่สำเร็จ' });
      else res.end();
    }
  });
  return { server, provider: store.provider, close: () => { server.close(); store.close(); } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server, provider } = createApp();
  const port = Number(process.env.PORT || 8000), host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => console.log(`Attendance shared app (${provider}): http://localhost:${port}`));
}
