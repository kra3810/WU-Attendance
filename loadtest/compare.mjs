// เทียบคำตอบของโค้ดเดิม (before/) กับโค้ดที่แก้แล้ว ต้องเหมือนกันทุกบัญชี
import assert from 'node:assert/strict';
import { createFakeDb, loadHandler } from './local-server.mjs';
const adminPw = String.fromCharCode(97, 100, 109, 105, 110, 49, 50, 51, 52); // ค่าที่ฝังในโค้ดเดิม ใช้กับฐานข้อมูลปลอมเท่านั้น
const logins = { admin: { role: 'admin', username: 'admin', password: adminPw }, checker: { role: 'checker', username: 'c', password: 'x' }, unit: { role: 'unit', username: 'U1', password: 'local-pass' }, student: { role: 'student', studentId: 'TEST0002' } };
for (const [round, coreColumn] of [['มีคอลัมน์ใหม่', true], ['ยังไม่ได้รัน SQL', false]]) {
  const db = createFakeDb({ coreColumn }); globalThis.fetch = db.fetch;
  const before = await loadHandler('before/index.ts', round), after = await loadHandler('../supabase/functions/wu-api/index.ts', round);
  const call = async (h, p, { token, body } = {}) => { const r = await h(new Request('http://x/functions/v1/wu-api/api' + p, { method: body ? 'POST' : 'GET', headers: { apikey: 'local-test-key', ...(token && { authorization: 'Bearer ' + token }) }, body: body && JSON.stringify(body) })); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null }; };
  const tokens = {}; for (const role in logins) { const r = await call(after, '/auth/login', { body: logins[role] }); assert.equal(r.status, 200, role); tokens[role] = r.body.token; }
  let checks = 0;
  const same = async (path, token, status) => { const a = await call(before, path, { token }), b = await call(after, path, { token }); assert.deepEqual(b, a, path); if (status) assert.equal(b.status, status, path); checks++; return b; };
  const all = async () => {
    for (const role in tokens) { const s = await same('/state', tokens[role], 200); await same('/state?since=' + s.body.revision, tokens[role], 204); await same('/state?since=1', tokens[role], 200); }
    const rev = (await call(after, '/state', { token: tokens.unit })).body.snapshotRevision, p = '/planned-activities?revision=' + rev;
    await same(p + '&unitCode=U1', tokens.unit, 200); await same(p + '&unitCode=U2', tokens.unit, 403); await same(p + '&studentId=TEST0002', tokens.student, 200);
    await same(p + '&unitCode=U3', tokens.admin, 200); await same(p + '&unitCode=NOPE', tokens.admin, 404); await same(p + '&all=1', tokens.admin, 200);
    await same('/planned-activities?revision=1&unitCode=U1', tokens.unit, 409); await same('/state', undefined, 200);
  };
  await all();
  // บันทึกเวลา แล้วทุกคนต้องเห็น
  const entry = { id: 'NEW1', date: '2026-12-30', unitCode: 'U1', studentId: 'TEST0002', category: 'x', timeText: '08:00-09:00', minutes: 60 };
  assert.equal((await call(after, '/attendance/batch', { token: tokens.unit, body: { entries: [entry] } })).status, 200);
  assert.equal((await call(after, '/attendance/batch', { token: tokens.unit, body: { entries: [{ ...entry, unitCode: 'U2' }] } })).status, 403);
  assert.ok((await call(after, '/state', { token: tokens.unit })).body.data.logs.some(l => l.id === 'NEW1')); await all();
  // แอดมินบันทึก (snapshot รุ่นใหม่) cache ต้องเปลี่ยนตาม และแผนกิจกรรมต้องไม่หาย
  const s = await call(after, '/state', { token: tokens.admin });
  const next = { ...s.body.data, logs: [], letters: [{ id: 'X1', studentId: 'TEST0002', unitCode: 'U1', message: 'hi' }] };
  const saved = await call(after, '/state', { token: tokens.admin, body: { baseRevision: s.body.snapshotRevision, data: next, history: [], preserveCollections: ['plannedActivities'] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body).slice(0, 200));
  assert.equal(db.tables.state_revisions.at(-1).payload.plannedActivities.length, 6357);
  assert.equal((await call(after, '/state', { token: tokens.unit })).body.data.letters.length, 1); await all();
  // เลขรุ่นซ้ำแต่เนื้อหาเปลี่ยน
  const last = db.tables.state_revisions.at(-1); db.tables.state_revisions = [{ ...last, saved_at: 'reset', payload: { ...last.payload, letters: [] } }]; await all();
  // ฐานข้อมูล timeout ชั่วคราว ต้องฟื้นเองและไม่จำค่าที่ผิด
  db.tables.state_revisions[0].saved_at = 'again'; db.failNext = 1;
  assert.equal((await call(after, '/state', { token: tokens.unit })).status, 500); await all();
  console.log('ผ่าน:', round, '| เทียบตรงกัน', checks, 'คำตอบ');
}
