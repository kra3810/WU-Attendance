import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server.mjs';

function createStore() {
  let revision = 1;
  const history = [{ id: 'H-PRIVATE', at: '2026-12-29T00:00:00.000Z', actor: 'Admin', changes: [{ kind: 'students', target: 'PRIVATE STUDENT RECORD', action: 'แก้ไข', fields: [] }] }];
  let data = {
    event: { id: 'E1', name: 'Event' },
    sports: [{ code: 'G01', name: 'Football', password: 'plaintext-demo-secret' }],
    depts: [{ code: 'D01', name: 'Public Relations', password: 'plaintext-demo-secret' }],
    students: [
      { id: 'S1', name: 'Student One', unitCode: 'G01' },
      { id: 'S2', name: 'Student Two', unitCode: 'D01' }
    ],
    studentAssignments: [
      { id: 'A1', studentId: 'S1', unitCode: 'G01', status: 'active' },
      { id: 'A2', studentId: 'S2', unitCode: 'D01', status: 'active' }
    ],
    plannedActivities: [], staffingTargets: [], unitBenefits: [], scheduleEntries: [],
    eventCalendar: [], meritCategories: [], importIssues: [], logs: [], letters: [],
    defaultSlots: [], settings: {}, unitSchedules: { G01: [], D01: [] }, dailyNotes: { G01: {}, D01: {} }
  };
  return {
    provider: 'supabase',
    async getLatest() { return { revision, data: structuredClone(data), history: structuredClone(history) }; },
    async getRevision() { return { revision: 1, data: structuredClone(data), history: structuredClone(history) }; },
    async getLatestRevision() { return revision; },
    async commit({ baseRevision, data: next }) {
      if (baseRevision !== revision) return { conflict: true, message: 'revision conflict', current: await this.getLatest() };
      data = structuredClone(next); revision += 1;
      return { conflict: false, revision, data: structuredClone(data), history: [] };
    },
    close() {}
  };
}

async function withApp(store, callback) {
  const app = createApp(store);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  try { await callback(base); }
  finally { await new Promise(resolve => app.server.close(resolve)); app.close(); }
}

async function login(base, payload) {
  const response = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return { user: result.user, cookie: response.headers.get('set-cookie').split(';')[0] };
}

test('student sessions are read-only except for their own contact letters', async () => {
  const oldFetch = globalThis.fetch;
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/rpc/verify_student_login')) {
      return new Response(JSON.stringify([{ student_id: 'S1', must_change_password: false }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return oldFetch(url, options);
  };
  const store = createStore();
  try {
    await withApp(store, async base => {
      const auth = await login(base, { role: 'student', studentId: 'S1', password: 'private-password' });
      assert.equal(auth.user.role, 'student');
      const response = await fetch(base + '/api/state', { headers: { Cookie: auth.cookie } });
      const scoped = await response.json();
      assert.deepEqual(scoped.data.students.map(s => s.id), ['S1']);
      assert.deepEqual(scoped.data.depts, []);
      assert.deepEqual(scoped.history, []);

      const submitted = structuredClone(scoped.data);
      submitted.letters.push({
        id: 'LETTER-S1', studentId: 'S1', studentName: 'Student One',
        unitCode: 'G01', message: 'Please check my record', sentAt: '2026-12-29T00:00:00.000Z'
      });
      const saved = await fetch(base + '/api/state', {
        method: 'POST',
        headers: { Cookie: auth.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRevision: scoped.revision, data: submitted, history: [{ id: 'fake-history', at: new Date().toISOString(), changes: [] }] })
      });
      assert.equal(saved.status, 200);
      assert.equal((await store.getLatest()).data.letters.length, 1);

      const tampered = structuredClone(submitted);
      tampered.students[0].name = 'Changed by student';
      const denied = await fetch(base + '/api/state', {
        method: 'POST',
        headers: { Cookie: auth.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRevision: (await store.getLatest()).revision, data: tampered })
      });
      assert.equal(denied.status, 403);
    });
  } finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = oldKey;
  }
});

test('unauthenticated clients receive no real attendance data and cannot write', async () => {
  const store = createStore();
  await withApp(store, async base => {
    const stateResponse = await fetch(base + '/api/state');
    const payload = await stateResponse.json();
    assert.equal(payload.data.students.length, 0);
    assert.equal(payload.data.sports.length, 0);
    const write = await fetch(base + '/api/state', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: 1, data: payload.data })
    });
    assert.equal(write.status, 401);
  });
});

test('unit sessions only receive and can modify their own unit scope', async () => {
  const oldFetch = globalThis.fetch;
  const oldUrl = process.env.SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/rpc/verify_unit_login')) {
      return new Response(JSON.stringify([{ unit_code: 'G01', unit_type: 'sport', unit_name: 'Football', must_change_password: false }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return oldFetch(url, options);
  };
  const store = createStore();
  try {
    await withApp(store, async base => {
      const auth = await login(base, { role: 'unit', username: 'G01', password: '1234' });
      assert.equal(auth.user.role, 'sport');
      assert.equal(auth.user.mustChangePassword, false);

      const response = await fetch(base + '/api/state', { headers: { Cookie: auth.cookie } });
      const scoped = await response.json();
      assert.deepEqual(scoped.data.sports.map(x => x.code), ['G01']);
      assert.equal(scoped.data.depts.length, 0);
      assert.deepEqual(scoped.data.students.map(x => x.id), ['S1']);
      assert.equal('password' in scoped.data.sports[0], false);
      assert.deepEqual(scoped.history, []);

      const writeWithoutPasswordRotation = await fetch(base + '/api/state', {
        method: 'POST', headers: { Cookie: auth.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRevision: scoped.revision, data: scoped.data })
      });
      assert.equal(writeWithoutPasswordRotation.status, 200);

      const logout = await fetch(base + '/api/auth/logout', {
        method: 'POST', headers: { Cookie: auth.cookie }
      });
      assert.equal(logout.status, 200);
    });
  } finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = oldKey;
  }
});

test('trial Admin quick login uses the demo credential when no production secret is set', async () => {
  const oldTrial = process.env.TRIAL_RESET_ENABLED;
  const oldUser = process.env.ADMIN_USERNAME;
  const oldPassword = process.env.ADMIN_PASSWORD;
  process.env.TRIAL_RESET_ENABLED = 'true';
  process.env.ADMIN_USERNAME = 'admin';
  delete process.env.ADMIN_PASSWORD;
  try {
    await withApp(createStore(), async base => {
      const auth = await login(base, {
        role: 'admin',
        username: 'admin',
        password: String.fromCharCode(97, 100, 109, 105, 110, 49, 50, 51, 52)
      });
      assert.equal(auth.user.role, 'admin');
    });
  } finally {
    for (const [key, oldValue] of [
      ['TRIAL_RESET_ENABLED', oldTrial], ['ADMIN_USERNAME', oldUser], ['ADMIN_PASSWORD', oldPassword]
    ]) {
      if (oldValue === undefined) delete process.env[key];
      else process.env[key] = oldValue;
    }
  }
});

test('Admin credentials are checked server-side and admin state has no password fields', async () => {
  const oldUsername = process.env.ADMIN_USERNAME;
  const oldPassword = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_USERNAME = 'root-test';
  process.env.ADMIN_PASSWORD = 'a-long-random-test-password';
  try {
    await withApp(createStore(), async base => {
      const auth = await login(base, { role: 'admin', username: 'root-test', password: 'a-long-random-test-password' });
      assert.equal(auth.user.role, 'admin');
      const response = await fetch(base + '/api/state', { headers: { Cookie: auth.cookie } });
      const payload = await response.json();
      assert.equal(payload.data.sports.length, 1);
      assert.equal(payload.data.depts.length, 1);
      assert.equal('password' in payload.data.sports[0], false);
    });
  } finally {
    if (oldUsername === undefined) delete process.env.ADMIN_USERNAME; else process.env.ADMIN_USERNAME = oldUsername;
    if (oldPassword === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = oldPassword;
  }
});
