// รันโค้ด wu-api กับฐานข้อมูลปลอมในหน่วยความจำ ไม่ต่ออินเทอร์เน็ต
// node local-server.mjs <index.ts> <port> <จำนวน log> <จำนวน isolate> <core|nocore>
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
// ขนาดข้อมูลตาม SUPABASE-SETUP-th.md: 61 หน่วย, 869 คน, 888 มอบหมาย, 6,357 แผน, 656 ตาราง
export function createFakeDb({ logCount = 3000, coreColumn = true } = {}) {
  const students = many(869, i => ({ id: 'TEST' + String(i + 1).padStart(4, '0'), name: 'ทดสอบ ' + (i + 1), unitCode: 'U' + (i % 61) }));
  const assignments = many(888, i => ({ id: 'A' + i, studentId: students[i % 869].id, unitCode: 'U' + (i % 61), status: 'active' }));
  const plans = many(6357, i => ({ id: 'P' + i, eventId: 'E1', assignmentId: 'A' + (i % 888), studentId: students[i % 869].id, unitCode: 'U' + (i % 61), workDate: '2027-01-20', activityType: 'work', meritCategory: 'หมวด', plannedPoints: 5, rawValue: 'x', sourceWorkbook: 'sports-rosters.xlsx', sourceSheet: 'Sheet1', sourceRow: i, status: 'planned' }));
  const payload = { event: { id: 'E1' }, sports: many(61, i => ({ code: 'U' + i, name: 'หน่วย ' + i, password: 'x' })), depts: [], students, logs: [], letters: [], studentAssignments: assignments, plannedActivities: plans, scheduleEntries: many(656, i => ({ id: 'S' + i, unitCode: 'U' + (i % 61), date: '2027-01-20', text: 'กำหนดการ' })) };
  const logs = many(logCount, i => ({ id: 'L' + String(i).padStart(6, '0'), work_date: '2026-12-29', unit_code: 'U' + (i % 61), student_id: students[i % 869].id, category: 'x', time_text: '08:00-12:00', minutes: 240, manual_points: null, score_reason: '', created_by: '' }));
  const hist = (p, n) => many(n, i => ({ id: p + i, at: '2026-12-29T00:00:00Z', actor: 'U1', changes: [{ kind: 'logs', target: 'TEST', action: 'แก้ไข' }] }));
  const planRows = plans.map(p => ({ id: p.id, event_id: 'E1', assignment_id: p.assignmentId, student_id: p.studentId, unit_code: p.unitCode, work_date: p.workDate, activity_type: p.activityType, merit_category: p.meritCategory, merit_category_code: null, planned_points: 5, expected_hours: null, raw_value: 'x', source_workbook: p.sourceWorkbook, source_sheet: 'Sheet1', source_row: p.sourceRow, source_column: '', status: 'planned' }));
  // unpacks/unpackedMb = จำนวนครั้งและปริมาณที่ Postgres ต้องคลาย payload ก้อนใหญ่
  const db = { queries: 0, unpacks: 0, unpacked: 0, sent: 0, failNext: 0, tables: { state_revisions: [{ revision: 24, saved_at: 'a', payload, history: hist('R', 100) }], app_sync_state: [{ revision: 30 }], app_sync_history: hist('H', 500).map(p => ({ payload: p })), attendance_logs: logs, assignment_activity_selections: planRows, students: students.map(s => ({ id: s.id, name: s.name })) } };
  const sizes = new WeakMap(), size = v => { if (v === null || typeof v !== 'object') return 8; if (!sizes.has(v)) sizes.set(v, Buffer.byteLength(JSON.stringify(v))); return sizes.get(v); };
  const cores = new WeakMap(), coreOf = p => { if (!cores.has(p)) { const { plannedActivities, ...rest } = p; cores.set(p, rest); } return cores.get(p); };
  const reply = (v, status = 200) => { const s = JSON.stringify(v); db.queries++; db.sent += Buffer.byteLength(s); return new Response(s, { status }); };
  const open = v => { db.unpacks++; db.unpacked += size(v); return v; };
  db.fetch = async (url, init = {}) => {
    const u = new URL(url); if (u.host !== 'fake.test') throw new Error('blocked: ' + u.host);
    await new Promise(r => setTimeout(r, 15));
    const name = u.pathname.split('/').pop();
    if (name === 'verify_unit_login') { const q = JSON.parse(init.body); return reply(q.p_unit_code === 'U1' && q.p_password === 'local-pass' ? [{ unit_code: 'U1', unit_type: 'sport', unit_name: 'หน่วย 1', must_change_password: true }] : []); }
    if (name === 'verify_app_staff_login') return reply(true);
    if (name === 'apply_attendance_batch') { const q = JSON.parse(init.body); for (const e of q.p_entries) db.tables.attendance_logs.push({ id: e.id, work_date: e.date, unit_code: e.unitCode, student_id: e.studentId, category: e.category, time_text: e.timeText, minutes: e.minutes, manual_points: e.manualPoints, score_reason: e.scoreReason, created_by: e.createdBy }); return reply([{ revision: ++db.tables.app_sync_state[0].revision, upserted: q.p_entries.length, deleted: 0, history_added: 0 }]); }
    const table = db.tables[name]; if (!table) return new Response('{}', { status: 404 });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (init.method === 'POST') { table.push(JSON.parse(init.body)); db.tables.app_sync_state[0].revision++; return new Response(null, { status: 201 }); }
    const cols = u.searchParams.get('select').split(',').map(c => { const [alias, expr] = c.includes(':') ? c.split(':') : [c, c]; return { alias, expr }; });
    if (!coreColumn && cols.some(c => c.expr === 'payload_core')) return reply({ code: '42703', message: 'column state_revisions.payload_core does not exist' }, 400);
    if (name === 'state_revisions' && cols.some(c => c.expr.startsWith('payload')) && db.failNext > 0) { db.failNext--; return reply({ code: '57014', message: 'canceling statement due to statement timeout' }, 500); }
    let rows = table;
    for (const [k, v] of u.searchParams) if (v.startsWith('eq.') && k !== 'sync_key') rows = rows.filter(r => String(r[k]) === v.slice(3));
    if (u.searchParams.get('order') === 'revision.desc') rows = [...rows].sort((a, b) => b.revision - a.revision);
    const off = +(u.searchParams.get('offset') || 0); if (u.searchParams.get('limit')) rows = rows.slice(off, off + +u.searchParams.get('limit'));
    const m = /^(\d+)-(\d+)$/.exec(new Headers(init.headers).get('range') ?? ''); if (m) rows = rows.slice(+m[1], +m[2] + 1);
    const read = (r, e) => name !== 'state_revisions' ? r[e] : e === 'payload_core' ? open(coreOf(r.payload)) : e === 'payload' ? open(r.payload) : e.startsWith('payload->') ? open(r.payload)[e.slice(9)] ?? null : r[e];
    return reply(rows.map(r => Object.fromEntries(cols.map(c => [c.alias, read(r, c.expr)]))));
  };
  return db;
}
export const env = { SUPABASE_URL: 'http://fake.test', SUPABASE_SECRET_KEY: 'local-secret', SUPABASE_PUBLISHABLE_KEY: 'local-test-key', TRIAL_RESET_ENABLED: 'false' };
globalThis.Deno = { env: { get: k => env[k] } };
export const loadHandler = async (file, i = 0) => (await import(pathToFileURL(path.resolve(file)) + '?i=' + i)).handler;
if (import.meta.main) {
  const [src = '../supabase/functions/wu-api/index.ts', port = '8787', logs = '3000', isolates = '10', core = 'core'] = process.argv.slice(2);
  const db = createFakeDb({ logCount: +logs, coreColumn: core === 'core' }); globalThis.fetch = db.fetch;
  const handlers = await Promise.all(many(+isolates, i => loadHandler(src, i))); let n = 0;
  http.createServer(async (req, res) => {
    if (req.url === '/__stats') return res.end(JSON.stringify({ queries: db.queries, unpacks: db.unpacks, unpackedMb: Math.round(db.unpacked / 1048576), sentMb: +(db.sent / 1048576).toFixed(1) }));
    if (req.url === '/__quit') { res.end(); process.exit(); }
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await handlers[n++ % handlers.length](new Request(`http://127.0.0.1:${port}` + req.url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  }).listen(+port, '127.0.0.1', () => console.log('พร้อมที่ http://127.0.0.1:' + port));
}
