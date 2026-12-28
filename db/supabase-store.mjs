import { mergeState, checkConcurrentAttendance, MergeConflict } from '../public/shared-merge.mjs';

const EMPTY = { revision: 0, data: null, history: [] };

function normalizeBaseUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function validateTableName(name) {
  const table = String(name || 'state_revisions').trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) {
    throw new Error('ชื่อตาราง SUPABASE_TABLE_REVISIONS ไม่ถูกต้อง');
  }
  return table;
}

export function createSupabaseStore(options = {}) {
  const supabaseUrl = normalizeBaseUrl(options.supabaseUrl ?? process.env.SUPABASE_URL);
  const secretKey = String(options.secretKey || process.env.SUPABASE_SECRET_KEY || options.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const table = validateTableName(options.table ?? process.env.SUPABASE_TABLE_REVISIONS ?? 'state_revisions');
  const maxRevisions = Number(options.maxRevisions ?? process.env.SUPABASE_MAX_REVISIONS ?? 200);
  // Concurrent clients may all read the same latest revision before inserting.
  // Retry with jitter so a burst does not exhaust the old 10-attempt limit.
  const maxCommitRetries = Math.max(10, Math.min(100, Number(options.maxCommitRetries ?? 64)));
  const historyUnion = options.historyUnion;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (!supabaseUrl || !secretKey) {
    throw new Error('เมื่อใช้ DATABASE_PROVIDER=supabase ต้องตั้งค่า SUPABASE_URL และ SUPABASE_SECRET_KEY (หรือ legacy SUPABASE_SERVICE_ROLE_KEY)');
  }

  const endpoint = `${supabaseUrl}/rest/v1/${table}`;
  const baseHeaders = {
    apikey: secretKey,
    'Content-Type': 'application/json',
    // New sb_secret_* keys are not JWTs: send them only as apikey.
    // Legacy service_role keys are JWTs and still need Authorization.
    ...(!secretKey.startsWith('sb_secret_') ? { Authorization: `Bearer ${secretKey}` } : {})
  };

  const unpack = row => row
    ? {
        revision: Number(row.revision),
        data: row.payload ?? null,
        history: Array.isArray(row.history) ? row.history : []
      }
    : { ...EMPTY };

  async function request(query, init = {}) {
    const response = await fetchImpl(`${endpoint}${query}`, {
      ...init,
      headers: { ...baseHeaders, ...(init.headers || {}) }
    });
    return response;
  }

  async function requestResource(resource, query = '', init = {}) {
    if (!/^(?:rpc\/)?[a-zA-Z_][a-zA-Z0-9_]*$/.test(resource)) throw new Error('Invalid Supabase resource name');
    return fetchImpl(`${supabaseUrl}/rest/v1/${resource}${query}`, {
      ...init,
      headers: { ...baseHeaders, ...(init.headers || {}) }
    });
  }

  async function readAttendanceLogs() {
    const all = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const res = await requestResource(
        'attendance_logs',
        '?select=id,work_date,unit_code,student_id,category,time_text,minutes,manual_points,score_reason,created_by&order=work_date.asc,id.asc',
        { method: 'GET', headers: { Range: `${offset}-${offset + pageSize - 1}`, 'Range-Unit': 'items' } }
      );
      if (!res.ok) throw new Error(`อ่านรายการลงเวลาจาก Supabase ไม่สำเร็จ (HTTP ${res.status})`);
      const rows = await res.json();
      for (const row of rows) {
        all.push({
          id: row.id,
          date: row.work_date,
          unitCode: row.unit_code,
          studentId: row.student_id,
          category: row.category,
          timeText: row.time_text,
          minutes: Number(row.minutes || 0),
          ...(row.manual_points === null ? {} : { manualPoints: Number(row.manual_points) }),
          scoreReason: row.score_reason || '',
          createdBy: row.created_by || ''
        });
      }
      if (rows.length < pageSize) break;
    }
    return all;
  }

  async function readSyncRevision() {
    const res = await requestResource('app_sync_state', '?select=revision&sync_key=eq.global&limit=1', { method: 'GET' });
    if (!res.ok) throw new Error(`อ่าน revision ของข้อมูลกลางไม่สำเร็จ (HTTP ${res.status})`);
    const rows = await res.json();
    return rows.length ? Number(rows[0].revision) : readLatestRevision();
  }

  async function readSyncHistory() {
    const res = await requestResource('app_sync_history', '?select=payload&order=event_at.desc&limit=500', { method: 'GET' });
    if (!res.ok) throw new Error(`อ่านประวัติข้อมูลกลางไม่สำเร็จ (HTTP ${res.status})`);
    const rows = await res.json();
    return rows.map(row => row.payload).filter(Boolean);
  }

  async function writeAttendanceBatch({ entries = [], deletedIds = [], unitCode = null, actor = '', history = [] }) {
    const res = await requestResource('rpc/apply_attendance_batch', '', {
      method: 'POST',
      body: JSON.stringify({
        p_entries: entries,
        p_deleted_ids: deletedIds,
        p_unit_code: unitCode,
        p_actor: actor,
        p_history: history
      })
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      if (payload?.code === '23P01') return { conflict: true, message: payload.message || 'ช่วงเวลาลงเวลาซ้อนทับกับรายการอื่น' };
      throw new Error(`บันทึกรายการลงเวลาไม่สำเร็จ (HTTP ${res.status}) ${payload?.message || ''}`.trim());
    }
    const row = Array.isArray(payload) ? payload[0] : payload;
    return {
      conflict: false,
      revision: Number(row?.revision || 0),
      upserted: Number(row?.upserted || 0),
      deleted: Number(row?.deleted || 0),
      historyAdded: Number(row?.history_added || 0)
    };
  }

  async function readLatestRevision() {
    const res = await request('?select=revision&order=revision.desc&limit=1', { method: 'GET' });
    if (!res.ok) throw new Error(`อ่าน revision จาก Supabase ไม่สำเร็จ (HTTP ${res.status})`);
    const rows = await res.json();
    return rows.length ? Number(rows[0].revision) : 0;
  }

  async function readLatest() {
    const res = await request('?select=revision,payload,history&order=revision.desc&limit=1', { method: 'GET' });
    if (!res.ok) throw new Error(`อ่านข้อมูลล่าสุดจาก Supabase ไม่สำเร็จ (HTTP ${res.status})`);
    const rows = await res.json();
    return unpack(rows[0]);
  }

  async function readRevision(revision) {
    const res = await request(`?select=revision,payload,history&revision=eq.${encodeURIComponent(revision)}&limit=1`, { method: 'GET' });
    if (!res.ok) throw new Error(`อ่าน revision ${revision} จาก Supabase ไม่สำเร็จ (HTTP ${res.status})`);
    const rows = await res.json();
    return unpack(rows[0]);
  }

  async function pruneOld(latestRev) {
    const cutoff = Math.max(1, latestRev - (maxRevisions - 1));
    if (cutoff <= 1) return;
    try {
      await request(`?revision=lt.${cutoff}`, { method: 'DELETE' });
    } catch {
      // Pruning is best-effort and must not fail a committed write.
    }
  }

  return {
    provider: 'supabase',
    async getLatestRevision() {
      return readLatestRevision();
    },
    async getSyncRevision() {
      return readSyncRevision();
    },
    async getAttendanceLogs() {
      return readAttendanceLogs();
    },
    async getSyncHistory() {
      return readSyncHistory();
    },
    async applyAttendanceBatch(batch) {
      return writeAttendanceBatch(batch);
    },
    async resetApplicationState(data) {
      const res = await requestResource('rpc/reset_application_state', '', {
        method: 'POST',
        body: JSON.stringify({ p_payload: data })
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error('รีเซ็ตข้อมูลใน Supabase ไม่สำเร็จ (HTTP ' + res.status + ') ' + (payload?.message || '').trim());
      }
      const result = Array.isArray(payload) ? payload[0] : payload;
      return result || { ok: true };
    },
    async getLatest() {
      return readLatest();
    },
    async getRevision(revision) {
      return readRevision(revision);
    },
    async commit({ baseRevision, data: inputData, history: inputHistory }) {
      let cachedBase = null;
      for (let attempt = 0; attempt < maxCommitRetries; attempt++) {
        const current = await readLatest();
        if (baseRevision === 0 && current.revision > 0) {
          return { conflict: true, message: 'มีข้อมูลกลางแล้ว', current };
        }
        let data = inputData;
        if (baseRevision !== current.revision) {
          if (!cachedBase) cachedBase = await readRevision(baseRevision);
          if (!cachedBase.data) {
            return { conflict: true, message: 'สำเนาต้นทางหมดอายุ', current };
          }
          try {
            checkConcurrentAttendance(cachedBase.data, data, current.data);
            data = mergeState(cachedBase.data, data, current.data);
          } catch (error) {
            if (error instanceof MergeConflict) {
              return { conflict: true, message: error.message, current };
            }
            throw error;
          }
        }
        const history = historyUnion(current.history, inputHistory);
        const revision = current.revision + 1;
        const insertRes = await request('', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            revision,
            saved_at: new Date().toISOString(),
            payload: data,
            history
          })
        });
        if (insertRes.status === 409) {
          // Another writer inserted this revision first. Back off with jitter,
          // then re-read and merge against the latest state.
          const delay = Math.min(80, 10 + attempt * 2) + Math.floor(Math.random() * 15);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        if (!insertRes.ok) {
          const text = await insertRes.text().catch(() => '');
          throw new Error(`บันทึกข้อมูลลง Supabase ไม่สำเร็จ (HTTP ${insertRes.status}) ${text}`.trim());
        }
        await pruneOld(revision);
        return { conflict: false, revision, data, history };
      }
      return {
        conflict: true,
        message: 'มีการบันทึกพร้อมกันจำนวนมาก กรุณาลองส่งอีกครั้ง',
        current: await readLatest()
      };
    },
    close() {
      // Stateless HTTP client; nothing to close.
    }
  };
}
