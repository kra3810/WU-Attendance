// Shared persistence for the existing attendance interface.
const SHARED_PENDING_KEY = 'wu_attendance_shared_pending_v1';
let sharedRevision = 0, sharedIncomingHistory = [], sharedReady = false;
let sharedPending = false, sharedConflict = false, sharedBusy = null, sharedTimer = null;
let sharedEditing = false, sharedPolling = false, sharedMerge = null;
let sharedConfirmedLogIds = new Set();
let sharedSnapshotRevision = 0;
let sharedSyncFailures = 0;
const SHARED_POLL_MS = 15000, SHARED_RETRY_MS = 5000, SHARED_MAX_WAIT_MS = 120000;
let sharedConfirmedState = null;
let sharedConfirmedHistoryIds = new Set();
let sharedLazyCollections = new Set();
let sharedPlannedActivitiesScope = "all";
let sharedPlannedActivitiesLoading = null;
function setSharedConfirmedLogs(data) {
  sharedConfirmedLogIds = new Set((data?.logs || []).map(log => log.id));
}
function isSharedWorkLogConfirmed(id) {
  return sharedConfirmedLogIds.has(id);
}
function refreshSharedWorkList() {
  const panel = document.getElementById('tab-work');
  if (currentUser && panel && !panel.classList.contains('hidden') && !sharedEditing)
    renderWorkStudents();
}
const sharedClone = value => JSON.parse(JSON.stringify(value));

function setSharedBaseline(data, snapshotRevision, history = []) {
  sharedConfirmedState = sharedClone(data || {});
  if (Number.isSafeInteger(Number(snapshotRevision))) sharedSnapshotRevision = Number(snapshotRevision);
  setSharedConfirmedLogs(sharedConfirmedState);
  sharedConfirmedHistoryIds = new Set((history || []).map(item => item?.id).filter(Boolean));
}

function stripLogsForComparison(data) {
  const copy = sharedClone(data || {});
  copy.logs = [];
  if (sharedLazyCollections.has('plannedActivities')) copy.plannedActivities = [];
  return copy;
}

function getAttendanceDelta(current) {
  const previous = new Map((sharedConfirmedState?.logs || []).map(log => [log.id, log]));
  const latest = new Map((current?.logs || []).map(log => [log.id, log]));
  const entries = [];
  for (const [id, log] of latest) {
    if (JSON.stringify(previous.get(id)) !== JSON.stringify(log)) entries.push(log);
  }
  const deletedIds = [...previous.keys()].filter(id => !latest.has(id));
  const history = (businessHistory || []).filter(item => item?.id && !sharedConfirmedHistoryIds.has(item.id));
  return { entries, deletedIds, history };
}

async function postAttendanceBatch({ entries, deletedIds, history }) {
  const response = await fetch('./api/attendance/batch', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries, deletedIds, history })
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 409) return { conflict: true, ...result };
  if (!response.ok) throw new Error(result.message || 'บันทึกรายการลงเวลาไม่สำเร็จ');
  return result;
}

function syncSharedBarHeight(bar) {
  if (!bar || typeof document === 'undefined' || !document.documentElement) return;
  const height = Math.ceil(bar.getBoundingClientRect?.().height || bar.offsetHeight || 0);
  document.documentElement.style.setProperty('--wu-shared-bar-h', height + 'px');
}
function sharedBar() {
  let bar = document.getElementById('sharedStatusBar');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.id = 'sharedStatusBar';
  bar.className = 'wu-shared-bar no-print';
  bar.style.cssText = 'position:sticky;top:0;z-index:10000;background:#fff7df;color:#573a00;padding:max(8px,env(safe-area-inset-top,0px)) max(12px,env(safe-area-inset-right,0px)) 8px max(12px,env(safe-area-inset-left,0px));border-bottom:1px solid #e4bd63;font-size:13px;line-height:1.45;display:flex;gap:6px 8px;flex-wrap:wrap;align-items:center';
  bar.innerHTML = '<strong>โหมดทดลองข้อมูลกลาง · ใช้ข้อมูลสมมติเท่านั้น</strong><span id="sharedStatusText" role="status">กำลังเชื่อมต่อ…</span>' +
    '<button type="button" id="sharedRetry" hidden>ลองส่งอีกครั้ง</button>' +
    '<button type="button" id="sharedExport" hidden>ดาวน์โหลดสำเนาเครื่องนี้</button>' +
    '<button type="button" id="sharedDiscard" hidden>ใช้ข้อมูลกลางแทน</button>' +
    '<button type="button" id="sharedReload" hidden>อัปเดตข้อมูลกลาง</button>';
  document.body.prepend(bar);
  for (const button of bar.querySelectorAll('button'))
    button.style.cssText = 'border:1px solid #a47b28;border-radius:8px;padding:4px 10px;min-height:32px;background:white;color:#573a00;cursor:pointer;font-size:12px;font-weight:600';
  bar.querySelector('#sharedRetry').onclick = () => { sharedConflict = false; flushShared(); };
  bar.querySelector('#sharedExport').onclick = () => downloadFullBackup();
  bar.querySelector('#sharedDiscard').onclick = useSharedCopy;
  bar.querySelector('#sharedReload').onclick = useSharedCopy;
  syncSharedBarHeight(bar);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => syncSharedBarHeight(bar)).observe(bar);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => syncSharedBarHeight(bar));
  }
  return bar;
}
function sharedStatus(message, mode = 'ok') {
  const bar = sharedBar();
  bar.querySelector('#sharedStatusText').textContent = message;
  bar.querySelector('#sharedRetry').hidden = mode !== 'offline';
  bar.querySelector('#sharedExport').hidden = !['offline', 'conflict'].includes(mode);
  bar.querySelector('#sharedDiscard').hidden = mode !== 'conflict';
  bar.querySelector('#sharedReload').hidden = mode !== 'editing';
  syncSharedBarHeight(bar);
}
async function sharedRequest(method = 'GET', payload = null, since = null) {
  const apiBase = (typeof globalThis !== 'undefined' && globalThis.WU_DB_CONFIG?.apiBase) || './api/state';
  const url = apiBase + (since === null ? '' : '?since=' + encodeURIComponent(since));
  const response = await fetch(url, {
    method, cache: 'no-store',
    ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {})
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (response.status === 409) return { conflict: true, ...result };
  if (!response.ok) throw new Error(result.message || 'เชื่อมต่อข้อมูลกลางไม่สำเร็จ');
  return result;
}
function updateSharedLazyCollections(remote) {
  sharedLazyCollections = new Set(Array.isArray(remote?.lazyCollections) ? remote.lazyCollections : []);
  sharedPlannedActivitiesScope = sharedLazyCollections.has('plannedActivities') ? 'none' : 'all';
}
async function fetchPlannedActivities(params) {
  const query = new URLSearchParams(params).toString();
  const response = await fetch('./api/planned-activities?' + query, { cache: 'no-store' });
  const result = await response.json().catch(() => ({}));
  if (response.status === 409) throw new Error(result.message || 'ข้อมูลเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่');
  if (!response.ok) throw new Error(result.message || 'โหลดแผนกิจกรรมไม่สำเร็จ');
  if (!Array.isArray(result.plannedActivities)) throw new Error('รูปแบบข้อมูลแผนกิจกรรมไม่ถูกต้อง');
  return result;
}
async function ensureSharedPlannedActivities(scope = 'all', unitCode = '') {
  if (!globalThis.WU_SERVER_AUTH_REQUIRED ||
      !['admin', 'sport', 'dept', 'student'].includes(currentUser?.role)) return true;
  if (!sharedLazyCollections.has('plannedActivities')) return true;
  const normalizedUnit = String(unitCode || currentUser?.code || '').trim().toUpperCase();
  const studentId = String(currentUser?.studentId || currentUser?.code || '').trim();
  const requestedScope = scope === 'student' ? 'student:' + studentId
    : scope === 'unit' ? 'unit:' + normalizedUnit : 'all';
  if (scope === 'all' && currentUser.role !== 'admin')
    throw new Error('บัญชีนี้โหลดแผนทั้งหมดไม่ได้');
  if (requestedScope === sharedPlannedActivitiesScope) return true;

  if (sharedPending && !sharedConflict) {
    const saved = await flushShared();
    if (!saved || sharedConflict) throw new Error('มีข้อมูลที่ยังบันทึกไม่สำเร็จ กรุณาตรวจสอบก่อนโหลดแผน');
    if (!sharedLazyCollections.has('plannedActivities')) return true;
    if (requestedScope === sharedPlannedActivitiesScope) return true;
  }
  if (sharedConflict) throw new Error('มีรายการแก้ไขชนกัน กรุณาจัดการรายการที่ชนก่อน');

  if (sharedPlannedActivitiesLoading) {
    await sharedPlannedActivitiesLoading;
    return ensureSharedPlannedActivities(scope, unitCode);
  }

  const revision = sharedSnapshotRevision;
  const task = (async () => {
    const params = scope === 'unit'
      ? { revision: String(revision), unitCode: normalizedUnit }
      : scope === 'student'
        ? { revision: String(revision), studentId }
        : { revision: String(revision), all: '1' };
    const result = await fetchPlannedActivities(params);
    if (Number(result.snapshotRevision) !== sharedSnapshotRevision) {
      throw new Error('รุ่นข้อมูลแผนกิจกรรมไม่ตรงกับข้อมูลหลัก กรุณาโหลดหน้าใหม่');
    }
    state.plannedActivities = result.plannedActivities;
    if (sharedConfirmedState) sharedConfirmedState.plannedActivities = sharedClone(result.plannedActivities);
    if (scope === 'unit') {
      sharedPlannedActivitiesScope = 'unit:' + normalizedUnit;
    } else {
      sharedLazyCollections.delete('plannedActivities');
      sharedPlannedActivitiesScope = 'all';
    }
    cacheSharedData(state);
    return true;
  })();
  sharedPlannedActivitiesLoading = task;
  try {
    return await task;
  } finally {
    if (sharedPlannedActivitiesLoading === task) sharedPlannedActivitiesLoading = null;
  }
}
async function ensureSharedPlannedActivitiesForWorkScope(unitCodes) {
  const codes = [...new Set((unitCodes || []).filter(Boolean))];
  if (currentUser?.role === 'student') return ensureSharedPlannedActivities('student');
  if (currentUser && ['sport', 'dept'].includes(currentUser.role))
    return ensureSharedPlannedActivities('unit', currentUser.code);
  if (codes.length === 1) return ensureSharedPlannedActivities('unit', codes[0]);
  return ensureSharedPlannedActivities('all');
}
function readSharedPending() {
  try { return JSON.parse(safeGetStorage(SHARED_PENDING_KEY) || 'null'); } catch { return null; }
}
function persistSharedPending() {
  const ok = safeSetStorage(SHARED_PENDING_KEY, JSON.stringify({
    baseRevision: sharedSnapshotRevision, revision: sharedRevision,
    role: typeof currentUser !== 'undefined' ? (currentUser?.role || '') : '',
    userCode: typeof currentUser !== 'undefined' ? (currentUser?.code || '') : '', 
    data: state, history: businessHistory
  }));
  return ok;
}
function cacheSharedData(data) {
  safeSetStorage(STORAGE_KEY, JSON.stringify(data));
}
async function startSharedApp() {
  sharedBar();
  try {
    sharedMerge = await import('./shared-merge.mjs');
    const configResponse = await fetch('./api/config', { cache: 'no-store' });
    const config = configResponse.ok ? await configResponse.json() : {};
    globalThis.WU_SERVER_AUTH_REQUIRED = config.authRequired === true;
    if (globalThis.WU_SERVER_AUTH_REQUIRED) {
      // Do not replay cached demo/offline data into the protected live database.
      safeRemoveStorage(SHARED_PENDING_KEY);
      sharedPending = false; sharedConflict = false;
    }
    let remote = await sharedRequest();
    if (!remote.data) {
      if (globalThis.WU_SERVER_AUTH_REQUIRED) throw new Error('เซิร์ฟเวอร์ยังไม่พร้อมให้เข้าสู่ระบบ');
      const initial = await sharedRequest('POST', { baseRevision: 0, data: buildDefaultState(), history: [] });
      remote = initial.conflict ? initial.current : initial;
    }
    updateSharedLazyCollections(remote);
    setSharedBaseline(remote.data, remote.snapshotRevision ?? remote.revision, remote.history || []);
    const pending = globalThis.WU_SERVER_AUTH_REQUIRED ? null : readSharedPending();
    if (pending && validBackupData(pending.data)) {
      try {
        const sent = await sharedRequest('POST', pending);
        if (sent.conflict) {
          sharedRevision = pending.baseRevision; sharedConflict = true; sharedPending = true;
          remote = { data: pending.data, history: pending.history || [] };
        } else { remote = sent; setSharedConfirmedLogs(sent.data); safeRemoveStorage(SHARED_PENDING_KEY); }
      } catch {
        sharedRevision = pending.baseRevision; sharedPending = true;
        remote = { data: pending.data, history: pending.history || [] };
      }
    }
    if (!sharedPending) sharedRevision = remote.revision;
    sharedSnapshotRevision = Number(remote.snapshotRevision ?? remote.revision ?? 0);
    sharedIncomingHistory = remote.history || [];
    cacheSharedData(remote.data);
    sharedReady = true;
    await init();
    setSharedBaseline(state, sharedSnapshotRevision, businessHistory);
    if (globalThis.WU_SERVER_AUTH_REQUIRED) {
      try {
        const authResponse = await fetch('./api/auth/me', { cache: 'no-store' });
        const auth = authResponse.ok ? await authResponse.json() : null;
        if (auth?.authenticated && auth.user && typeof globalThis.applyAuthenticatedUser === 'function') {
          globalThis.applyAuthenticatedUser(auth.user);
          if (auth.user.role === 'student') {
            try {
              await ensureSharedPlannedActivities('student');
              refreshSharedView();
            } catch {
              sharedStatus('โหลดแผนของนักศึกษาไม่สำเร็จ กรุณาโหลดหน้าใหม่', 'offline');
            }
          }
          sharedStatus('เข้าสู่ระบบแล้ว · จำกัดสิทธิ์ตามบัญชี');
        } else {
          sharedStatus('กรุณาเข้าสู่ระบบเพื่อดูข้อมูลที่ได้รับอนุญาต');
        }
      } catch {
        sharedStatus('ตรวจสอบสถานะการเข้าสู่ระบบไม่สำเร็จ กรุณาโหลดหน้าใหม่', 'offline');
      }
    }
    sharedStatus(sharedConflict ? 'มีรายการแก้ไขชนกัน กรุณาเก็บสำเนาก่อนเลือกข้อมูลกลาง'
      : sharedPending ? 'ยังส่งข้อมูลไม่สำเร็จ กรุณาลองอีกครั้ง' : 'เชื่อมต่อแล้ว · รุ่นข้อมูล ' + sharedRevision,
      sharedConflict ? 'conflict' : sharedPending ? 'offline' : 'ok');
    document.addEventListener('input', markSharedEditing, true);
    document.addEventListener('change', markSharedEditing, true);
    scheduleSharedSync();
  } catch (error) {
    sharedStatus('เริ่มระบบไม่ได้ กรุณาตรวจว่าตัวรันและฐานข้อมูลกำลังทำงาน แล้วโหลดหน้าใหม่');
    const login = document.getElementById('loginView');
    if (login) { login.inert = true; login.style.opacity = '0.5'; }
    document.getElementById('startupStatus')?.remove();
    const retry = document.createElement('button');
    retry.textContent = 'โหลดใหม่'; retry.onclick = () => location.reload();
    sharedBar().appendChild(retry);
  }
}
// Random spread stops every open tab reloading at the same moment after a save;
// growing waits after failures give an overloaded database time to recover.
function scheduleSharedSync() {
  const base = sharedPending ? SHARED_RETRY_MS : SHARED_POLL_MS;
  const wait = Math.min(base * 2 ** Math.min(sharedSyncFailures, 4), SHARED_MAX_WAIT_MS);
  setTimeout(async () => {
    try {
      if (sharedPending && !sharedConflict) {
        await flushShared();
        sharedSyncFailures = sharedPending ? sharedSyncFailures + 1 : 0;
      } else await pollShared();
    } catch { sharedSyncFailures++; }
    finally { scheduleSharedSync(); }
  }, wait * (0.8 + Math.random() * 0.4));
}
function markSharedEditing(event) {
  if (currentUser && event.target?.matches('input,textarea,select')) {
    if (!sharedEditing && !sharedPending && !sharedConflict)
      sharedStatus('กำลังกรอกข้อมูล การอัปเดตหน้าจอจะพักไว้ชั่วคราว', 'editing');
    sharedEditing = true;
  }
}
function finishSharedEditing() {
  const wasEditing = sharedEditing;
  sharedEditing = false;
  if (wasEditing && !sharedPending && !sharedConflict && !sharedBusy)
    sharedStatus('เชื่อมต่อแล้ว · รุ่นข้อมูล ' + sharedRevision);
}
function queueSharedSave() {
  if (!sharedReady) return;
  sharedEditing = false; sharedPending = true;
  const stored = persistSharedPending();
  if (sharedConflict) { sharedStatus('ยังมีรายการชนกัน กรุณาดาวน์โหลดสำเนา', 'conflict'); return; }
  sharedStatus(stored ? 'กำลังส่งการเปลี่ยนแปลง…' : 'พื้นที่สำรองในเครื่องไม่พอ กำลังส่งข้อมูล…');
  clearTimeout(sharedTimer);
  sharedTimer = setTimeout(flushShared, 180);
}
async function flushShared() {
  if (sharedBusy) { await sharedBusy; return sharedPending ? flushShared() : !sharedConflict; }
  if (!sharedPending || sharedConflict) return !sharedPending;

  const sent = sharedClone(state);
  const history = sharedClone(businessHistory);
  sharedPending = false;
  sharedBusy = (async () => {
    try {
      if (globalThis.WU_SERVER_AUTH_REQUIRED) {
        if (!sharedConfirmedState) throw new Error('ยังไม่มีฐานข้อมูลต้นทางสำหรับเปรียบเทียบการเปลี่ยนแปลง');

        const delta = getAttendanceDelta(sent);
        const masterChanged = JSON.stringify(stripLogsForComparison(sharedConfirmedState)) !==
          JSON.stringify(stripLogsForComparison(sent));

        if (delta.entries.length || delta.deletedIds.length || delta.history.length) {
          const batch = await postAttendanceBatch(delta);
          if (batch.conflict) {
            sharedConflict = true; sharedPending = true; persistSharedPending();
            sharedStatus(batch.message || 'รายการลงเวลาชนกับการบันทึกจากเครื่องอื่น กรุณาโหลดข้อมูลกลางเพื่อตรวจสอบ', 'conflict');
            return false;
          }
          sharedRevision = Number(batch.revision || sharedRevision);
          sharedConfirmedState.logs = sharedClone(sent.logs || []);
          setSharedConfirmedLogs(sharedConfirmedState);
          for (const item of delta.history) sharedConfirmedHistoryIds.add(item.id);
        }

        if (masterChanged) {
          const preserveCollections = sharedLazyCollections.has('plannedActivities')
            ? ['plannedActivities'] : [];
          const result = await sharedRequest('POST', {
            baseRevision: sharedSnapshotRevision,
            data: sent,
            history,
            preserveCollections
          });
          if (result.conflict) {
            sharedConflict = true; sharedPending = true; persistSharedPending();
            sharedStatus('ข้อมูลหลักมีการแก้ไขชนกัน ข้อมูลเครื่องนี้ยังอยู่ กรุณาดาวน์โหลดสำเนา', 'conflict');
            return false;
          }
          updateSharedLazyCollections(result);
          let merged;
          try {
            merged = sharedMerge.mergeState(sent, state, result.data);
          } catch {
            sharedConflict = true; sharedPending = true; persistSharedPending();
            sharedStatus('มีการแก้ไขชนกันระหว่างส่ง กรุณาดาวน์โหลดสำเนา', 'conflict');
            return false;
          }
          const changed = JSON.stringify(state) !== JSON.stringify(merged);
          state = merged;
          sharedRevision = Number(result.revision || sharedRevision);
          sharedSnapshotRevision = Number(result.snapshotRevision ?? sharedSnapshotRevision);
          setSharedBaseline(result.data, sharedSnapshotRevision, result.history || []);
          businessHistory = mergeBusinessHistory(businessHistory, result.history);
          if (changed && !sharedEditing) refreshSharedView();
        } else if (JSON.stringify(state) !== JSON.stringify(sent)) {
          // Another local edit happened while the small batch was in flight.
          sharedPending = true;
        }
      } else {
        const preserveCollections = sharedLazyCollections.has('plannedActivities')
          ? ['plannedActivities'] : [];
        const result = await sharedRequest('POST', {
          baseRevision: sharedSnapshotRevision,
          data: sent,
          history,
          preserveCollections
        });
        if (result.conflict) {
          sharedConflict = true; sharedPending = true; persistSharedPending();
          sharedStatus('มีรายการแก้ไขชนกัน ข้อมูลเครื่องนี้ยังอยู่ กรุณาดาวน์โหลดสำเนา', 'conflict');
          return false;
        }
        setSharedConfirmedLogs(result.data);
        let merged;
        try {
          merged = sharedMerge.mergeState(sent, state, result.data);
        } catch {
          sharedConflict = true; sharedPending = true; persistSharedPending();
          sharedStatus('มีการแก้ไขชนกันระหว่างส่ง กรุณาดาวน์โหลดสำเนา', 'conflict');
          return false;
        }
        updateSharedLazyCollections(result);
        const changed = JSON.stringify(state) !== JSON.stringify(merged);
        state = merged;
        sharedRevision = Number(result.revision || sharedRevision);
        sharedSnapshotRevision = Number(result.snapshotRevision ?? result.revision ?? sharedSnapshotRevision);
        setSharedBaseline(result.data, sharedSnapshotRevision, result.history || []);
        businessHistory = mergeBusinessHistory(businessHistory, result.history);
        if (changed && !sharedEditing) refreshSharedView();
      }

      persistBusinessHistory();
      cacheSharedData(state);
      lastBusinessSnapshot = snapshotBusinessRecords();
      if (sharedPending) persistSharedPending(); else safeRemoveStorage(SHARED_PENDING_KEY);
      if (!sharedEditing) refreshSharedWorkList();
      sharedStatus(sharedPending ? 'กำลังส่งการเปลี่ยนแปลงถัดไป…'
        : 'บันทึกกลางแล้ว · รุ่นข้อมูล ' + sharedRevision);
      return true;
    } catch (error) {
      sharedPending = true; persistSharedPending();
      sharedStatus('ส่งข้อมูลกลางไม่สำเร็จ สำเนายังอยู่ในเครื่องนี้', 'offline');
      return false;
    }
  })();

  let ok;
  try { ok = await sharedBusy; } finally { sharedBusy = null; }
  if (ok && sharedPending && !sharedConflict) return flushShared();
  return ok;
}
function refreshSharedView() {
  if (!currentUser) return;
  if (isStudent()) {
    const student = state.students.find(s => s.id === currentUser.code);
    if (!student) return logout();
    currentUser.student = student; currentUser.name = student.name;
    showStudentPortal(); return;
  }
  if (isUnitUser()) {
    const unit = findUnit(currentUser.code);
    if (!unit) return logout();
    currentUser.name = unit.name;
  }
  const panel = document.querySelector('.main-panel:not(.hidden)');
  if (panel?.id?.startsWith('tab-')) switchTab(panel.id.slice(4));
}
async function pollShared() {
  if (!sharedReady || sharedPending || sharedConflict || sharedBusy || sharedPolling || document.hidden) return;
  if (sharedEditing || document.activeElement?.matches('input,textarea,select') ||
      document.querySelector('dialog[open], [id$="Modal"]:not(.hidden)')) return;
  sharedPolling = true;
  try {
    const remote = await sharedRequest('GET', null, sharedRevision);
    sharedSyncFailures = 0;
    if (!remote || sharedPending || sharedBusy || sharedEditing || remote.revision <= sharedRevision) return;
    state = remote.data;
    updateSharedLazyCollections(remote);
    sharedRevision = Number(remote.revision || sharedRevision);
    sharedSnapshotRevision = Number(remote.snapshotRevision ?? sharedRevision);
    businessHistory = mergeBusinessHistory(businessHistory, remote.history);
    setSharedBaseline(remote.data, sharedSnapshotRevision, businessHistory);
    persistBusinessHistory(); cacheSharedData(state); lastBusinessSnapshot = snapshotBusinessRecords();
    if (currentUser?.role === 'student') await ensureSharedPlannedActivities('student');
    else if (currentUser?.role === 'admin' &&
      document.querySelector('.main-panel:not(.hidden)')?.id === 'tab-database')
      await ensureSharedPlannedActivities('all');
    else if (currentUser && ['admin', 'sport', 'dept'].includes(currentUser.role))
      await ensureSharedPlannedActivitiesForWorkScope(getWorkScopeUnits());
    refreshSharedView(); sharedStatus('อัปเดตข้อมูลกลางแล้ว · รุ่นข้อมูล ' + sharedRevision);
  } catch { sharedSyncFailures++; sharedStatus('ติดต่อข้อมูลกลางไม่ได้ จะลองใหม่อัตโนมัติ'); }
  finally { sharedPolling = false; }
}
async function useSharedCopy(confirmBeforeLoad = true) {
  if (confirmBeforeLoad && !confirm('โหลดข้อมูลกลางแทนข้อมูลที่ยังไม่ได้ส่งหรือไม่? ควรดาวน์โหลดสำเนาเครื่องนี้ก่อน')) return false;
  try {
    const remote = await sharedRequest();
    if (!remote.data) throw new Error('ยังไม่มีข้อมูลกลาง');
    state = remote.data;
    updateSharedLazyCollections(remote);
    sharedRevision = Number(remote.revision || 0);
    sharedSnapshotRevision = Number(remote.snapshotRevision ?? sharedRevision);
    sharedPending = false;
    sharedConflict = false; sharedEditing = false;
    businessHistory = mergeBusinessHistory(remote.history);
    setSharedBaseline(state, sharedSnapshotRevision, businessHistory);
    persistBusinessHistory(); cacheSharedData(state); safeRemoveStorage(SHARED_PENDING_KEY);
    lastBusinessSnapshot = snapshotBusinessRecords(); refreshSharedView();
    sharedStatus('โหลดข้อมูลกลางแล้ว · รุ่นข้อมูล ' + sharedRevision);
    return true;
  } catch { sharedStatus('โหลดข้อมูลกลางไม่สำเร็จ', 'conflict'); return false; }
}
