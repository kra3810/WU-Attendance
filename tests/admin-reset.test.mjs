import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server.mjs';

function createSupabaseMemoryStore(initialData) {
  let revision = 7;
  let data = structuredClone(initialData);
  let receivedReset = null;
  return {
    provider: 'supabase',
    async getLatestRevision() { return revision; },
    async getLatest() { return { revision, data: structuredClone(data), history: [] }; },
    async commit() { return { conflict: false, revision, data: structuredClone(data), history: [] }; },
    async resetApplicationState(nextData) {
      receivedReset = structuredClone(nextData);
      revision += 1;
      data = structuredClone(nextData);
      return { ok: true, revision, removedRevisions: 6, clearedAttendanceLogs: 2, clearedImportBatches: 1 };
    },
    get receivedReset() { return receivedReset; },
    close() {}
  };
}

async function withServer(store, callback) {
  const app = createApp(store);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  try {
    await callback('http://127.0.0.1:' + address.port);
  } finally {
    await new Promise(resolve => app.server.close(resolve));
    store.close();
  }
}

const sampleData = () => ({
  sports: [{ code: 'G01', name: 'ฟุตบอล', password: 'demo' }],
  depts: [{ code: 'D01', name: 'อำนวยการ', password: '1234' }],
  students: [{ id: '68100001', name: 'ตัวอย่าง' }],
  studentAssignments: [{ id: 'A1', studentId: '68100001', unitCode: 'G01' }],
  logs: [{ id: 'L1', studentId: '68100001', unitCode: 'G01', date: '2027-01-19' }],
  defaultSlots: [],
  settings: { dailyMax: 15, categoryCaps: [20, 30, 40, 20, 20] }
});

test('admin full reset stays disabled unless the trial flag is enabled', async () => {
  const previous = process.env.TRIAL_RESET_ENABLED;
  delete process.env.TRIAL_RESET_ENABLED;
  const store = createSupabaseMemoryStore(sampleData());
  try {
    await withServer(store, async baseUrl => {
      const response = await fetch(baseUrl + '/api/admin/reset-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: 'RESET_ALL_WU_ATTENDANCE_DATA', data: sampleData() })
      });
      assert.equal(response.status, 404);
      assert.equal(store.receivedReset, null);
    });
  } finally {
    if (previous === undefined) delete process.env.TRIAL_RESET_ENABLED;
    else process.env.TRIAL_RESET_ENABLED = previous;
  }
});

test('full reset endpoint requires Admin session and restores the complete default state', async () => {
  const previous = process.env.TRIAL_RESET_ENABLED;
  process.env.TRIAL_RESET_ENABLED = 'true';
  const store = createSupabaseMemoryStore(sampleData());
  try {
    await withServer(store, async baseUrl => {
      const payload = sampleData();
      payload.logs = [];
      payload.sports = [{ code: 'G01', name: 'คืนค่าเริ่มต้น', password: '1234' }];

      const unauthorized = await fetch(baseUrl + '/api/admin/reset-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: 'RESET_ALL_WU_ATTENDANCE_DATA', data: payload })
      });
      assert.equal(unauthorized.status, 403);
      assert.equal(store.receivedReset, null);

      const login = await fetch(baseUrl + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'admin', username: 'admin', password: 'admin1234' })
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie').split(';')[0];

      const response = await fetch(baseUrl + '/api/admin/reset-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie
        },
        body: JSON.stringify({ confirmation: 'RESET_ALL_WU_ATTENDANCE_DATA', data: payload })
      });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.ok, true);
      assert.equal(result.revision, 8);
      assert.equal(result.removedRevisions, 6);
      assert.equal(result.clearedAttendanceLogs, 2);
      assert.equal(result.clearedImportBatches, 1);
      assert.equal(store.receivedReset.logs.length, 0);
      assert.equal(store.receivedReset.students.length, 1);
      assert.equal(store.receivedReset.studentAssignments.length, 1);
      assert.equal(Object.hasOwn(store.receivedReset.sports[0], 'password'), false);
    });
  } finally {
    if (previous === undefined) delete process.env.TRIAL_RESET_ENABLED;
    else process.env.TRIAL_RESET_ENABLED = previous;
  }
});
