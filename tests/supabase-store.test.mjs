import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseStore } from '../db/supabase-store.mjs';
import { createApp, historyUnion } from '../server.mjs';

function createMockPostgrest() {
  const rows = [];
  let injectConflictOnce = false;
  let lastHeaders = new Headers();
  const jsonRes = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' }
  });
  const fetchImpl = async (urlRaw, init = {}) => {
    lastHeaders = new Headers(init.headers || {});
    const url = new URL(urlRaw);
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET') {
      const eq = url.searchParams.get('revision');
      if (eq && eq.startsWith('eq.')) {
        const rev = Number(eq.slice(3));
        const match = rows.find(r => r.revision === rev);
        return jsonRes(200, match ? [match] : []);
      }
      const sorted = [...rows].sort((a, b) => b.revision - a.revision);
      const limit = Number(url.searchParams.get('limit') || sorted.length);
      return jsonRes(200, sorted.slice(0, limit));
    }
    if (method === 'POST') {
      const payload = JSON.parse(init.body);
      if (injectConflictOnce) {
        injectConflictOnce = false;
        rows.push({
          revision: payload.revision,
          saved_at: new Date().toISOString(),
          payload: {
            ...payload.payload,
            dailyNotes: { ...(payload.payload.dailyNotes || {}), D01: { '2027-01-20': 'เขียนแทรก' } }
          },
          history: []
        });
        return jsonRes(409, { code: '23505', message: 'duplicate key' });
      }
      if (rows.some(r => r.revision === payload.revision)) {
        return jsonRes(409, { code: '23505', message: 'duplicate key' });
      }
      rows.push(payload);
      return new Response(null, { status: 201 });
    }
    if (method === 'DELETE') {
      const lt = url.searchParams.get('revision');
      if (lt && lt.startsWith('lt.')) {
        const cutoff = Number(lt.slice(3));
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].revision < cutoff) rows.splice(i, 1);
        }
      }
      return new Response(null, { status: 204 });
    }
    return new Response('method not allowed', { status: 405 });
  };
  return {
    rows,
    fetchImpl,
    get lastHeaders() { return lastHeaders; },
    triggerConflictOnce: () => { injectConflictOnce = true; }
  };
}

const seed = () => ({
  sports: [{ code: 'G01', name: 'ฟุตบอล' }],
  depts: [{ code: 'D01', name: 'อำนวยการ' }],
  students: [{ id: 'S1', name: 'สมชาย' }],
  logs: [],
  letters: [],
  defaultSlots: [],
  settings: { dailyMax: 15, categoryCaps: [20, 30, 40, 20, 20] },
  unitSchedules: {},
  dailyNotes: {}
});

test('supabase store validates required credentials', () => {
  assert.throws(() => createSupabaseStore({ supabaseUrl: '', serviceRoleKey: '', historyUnion }), /SUPABASE_URL/);
});

test('new Supabase secret keys use apikey only; legacy service_role keys keep Bearer auth', async () => {
  const modernMock = createMockPostgrest();
  const modernStore = createSupabaseStore({
    supabaseUrl: 'https://example.supabase.co',
    secretKey: 'sb_secret_test_key',
    historyUnion,
    fetchImpl: modernMock.fetchImpl
  });
  await modernStore.getLatestRevision();
  assert.equal(modernMock.lastHeaders.get('apikey'), 'sb_secret_test_key');
  assert.equal(modernMock.lastHeaders.get('authorization'), null);

  const legacyMock = createMockPostgrest();
  const legacyStore = createSupabaseStore({
    supabaseUrl: 'https://example.supabase.co',
    serviceRoleKey: 'legacy-service-role-jwt',
    historyUnion,
    fetchImpl: legacyMock.fetchImpl
  });
  await legacyStore.getLatestRevision();
  assert.equal(legacyMock.lastHeaders.get('apikey'), 'legacy-service-role-jwt');
  assert.equal(legacyMock.lastHeaders.get('authorization'), 'Bearer legacy-service-role-jwt');
});

test('supabase store retries on 409 PK collision, merges edits, and detects conflicts', async () => {
  const mock = createMockPostgrest();
  const store = createSupabaseStore({
    supabaseUrl: 'https://example.supabase.co',
    serviceRoleKey: 'test-service-key',
    table: 'state_revisions',
    historyUnion,
    fetchImpl: mock.fetchImpl
  });

  assert.equal(await store.getLatestRevision(), 0);
  const first = await store.commit({ baseRevision: 0, data: seed(), history: [] });
  assert.equal(first.conflict, false);
  assert.equal(first.revision, 1);

  // Simulate another writer racing right before our insert
  mock.triggerConflictOnce();
  const edited = structuredClone(first.data);
  edited.students[0].name = 'สมชาย ใหม่';
  const merged = await store.commit({ baseRevision: 1, data: edited, history: [] });
  assert.equal(merged.conflict, false);
  assert.equal(merged.revision, 3);
  assert.equal(merged.data.students[0].name, 'สมชาย ใหม่');
  assert.equal(merged.data.dailyNotes.D01['2027-01-20'], 'เขียนแทรก');

  // Same-field conflict returns conflict: true
  const conflicting = structuredClone(first.data);
  conflicting.students[0].name = 'ชื่อชนกัน';
  const conflictRes = await store.commit({ baseRevision: 1, data: conflicting, history: [] });
  assert.equal(conflictRes.conflict, true);

  // Verify /api/health reports supabase provider
  const app = createApp(store);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  try {
    const port = app.server.address().port;
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.provider, 'supabase');
    assert.equal(health.database, 'connected');
    assert.equal(health.revision, merged.revision);
    const guestState = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(guestState.status, 200);
    const guestPayload = await guestState.json();
    assert.equal(guestPayload.revision, 0);
    assert.equal(guestPayload.data.students.length, 0);
    assert.equal(guestPayload.data.sports.length, 0);
    const unchangedGuest = await fetch(`http://127.0.0.1:${port}/api/state?since=0`);
    assert.equal(unchangedGuest.status, 204);
  } finally {
    await new Promise(resolve => { app.server.close(resolve); app.server.closeIdleConnections(); });
    app.close();
  }
});

test('supabase store calls the protected full-reset RPC with the supplied default snapshot', async () => {
  let requestSeen = null;
  const store = createSupabaseStore({
    supabaseUrl: 'https://example.supabase.co',
    secretKey: 'sb_secret_test',
    historyUnion,
    fetchImpl: async (url, init = {}) => {
      requestSeen = { url: String(url), method: init.method, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({
        ok: true, revision: 12, removedRevisions: 11,
        clearedAttendanceLogs: 9, clearedImportBatches: 2
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  });
  const data = seed();
  const result = await store.resetApplicationState(data);
  assert.match(requestSeen.url, /\/rpc\/reset_application_state$/);
  assert.equal(requestSeen.method, 'POST');
  assert.deepEqual(requestSeen.body, { p_payload: data });
  assert.equal(result.ok, true);
  assert.equal(result.revision, 12);
  assert.equal(result.clearedAttendanceLogs, 9);
});

test('60 concurrent Supabase writes merge independent changes without losing revisions', async () => {
  const mock = createMockPostgrest();
  const store = createSupabaseStore({
    supabaseUrl: 'https://example.supabase.co',
    secretKey: 'sb_secret_test',
    historyUnion,
    fetchImpl: mock.fetchImpl,
    maxCommitRetries: 64
  });
  const initial = seed();
  initial.students = Array.from({ length: 60 }, (_, i) => ({ id: 'S' + i, name: 'Student ' + i }));
  const first = await store.commit({ baseRevision: 0, data: initial, history: [] });
  assert.equal(first.revision, 1);

  const writes = initial.students.map((student, i) => {
    const data = structuredClone(initial);
    data.students[i].name = 'Updated Student ' + i;
    return store.commit({ baseRevision: 1, data, history: [] });
  });
  const results = await Promise.all(writes);
  assert.equal(results.filter(result => !result.conflict).length, 60);
  const latest = await store.getLatest();
  assert.equal(latest.revision, 61);
  assert.equal(latest.data.students.length, 60);
  assert.ok(latest.data.students.every((student, i) => student.name === 'Updated Student ' + i));
});
