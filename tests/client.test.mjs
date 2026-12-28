import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createApp } from '../server.mjs';
import * as merge from '../public/shared-merge.mjs';

const clientSource = fs.readFileSync(new URL('../public/shared-client.js', import.meta.url), 'utf8');
const seed = () => ({ sports: [], depts: [], students: [{ id: 'S1', name: 'เดิม' }],
  logs: [], letters: [], defaultSlots: [], settings: {}, unitSchedules: {}, dailyNotes: {} });
function client(url, initial) {
  const storage = new Map();
  const ctx = vm.createContext({
    fetch: (route, options) => fetch(new URL(route, url), options),
    setTimeout, clearTimeout, console, mergeModule: merge,
    state: structuredClone(initial.data), businessHistory: [], lastBusinessSnapshot: null,
    safeGetStorage: key => storage.get(key) ?? null,
    safeSetStorage: (key, value) => { storage.set(key, value); return true; },
    safeRemoveStorage: key => storage.delete(key),
    STORAGE_KEY: 'test', snapshotBusinessRecords: () => new Map(),
    mergeBusinessHistory: (...lists) => lists.flat().filter(Boolean),
    persistBusinessHistory: () => {}
  });
  vm.runInContext(clientSource, ctx);
  vm.runInContext('sharedMerge = mergeModule; sharedReady = true; sharedRevision = ' + initial.revision +
    '; sharedSnapshotRevision = ' + (initial.snapshotRevision ?? initial.revision) +
    '; setSharedBaseline(state, sharedSnapshotRevision, []); sharedStatus = () => {}; refreshSharedView = () => {}; refreshSharedWorkList = () => {};', ctx);
  return {
    edit: code => vm.runInContext(code + '; queueSharedSave(); clearTimeout(sharedTimer);', ctx),
    send: () => vm.runInContext('flushShared()', ctx),
    pending: () => storage.has('wu_attendance_shared_pending_v1')
  };
}
test('client save merges separate edits and retains a conflicting draft', async () => {
  const app = createApp(':memory:');
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port + '/';
  try {
    const init = await (await fetch(url + 'api/state', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: 0, data: seed(), history: [] })
    })).json();
    const a = client(url, init), b = client(url, init);
    a.edit("state.students[0].name = 'ชื่อใหม่'");
    b.edit("state.dailyNotes.G01 = { '2027-01-01': 'ข้อความ' }");
    assert.equal(await a.send(), true);
    assert.equal(await b.send(), true);
    assert.equal(a.pending(), false);
    const remote = await (await fetch(url + 'api/state')).json();
    assert.equal(remote.data.students[0].name, 'ชื่อใหม่');
    assert.equal(remote.data.dailyNotes.G01['2027-01-01'], 'ข้อความ');
    const c = client(url, remote), d = client(url, remote);
    c.edit("state.students[0].name = 'ชื่อ C'");
    d.edit("state.students[0].name = 'ชื่อ D'");
    assert.equal(await c.send(), true);
    assert.equal(await d.send(), false);
    assert.equal(d.pending(), true);
  } finally {
    await new Promise(resolve => { app.server.close(resolve); app.server.closeIdleConnections(); });
    app.close();
  }
});
