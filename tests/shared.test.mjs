import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { mergeState, MergeConflict } from '../public/shared-merge.mjs';

const clone = x => JSON.parse(JSON.stringify(x));
const seed = () => ({
  sports: [{ code: 'G01', name: 'ตัวอย่าง' }], depts: [],
  students: [{ id: 'S1', name: 'นักศึกษา 1' }], logs: [], letters: [],
  defaultSlots: [], settings: { dailyMax: 15, categoryCaps: [20, 30, 40, 20, 20] },
  unitSchedules: {}, dailyNotes: {}
});
async function start(file) {
  const app = createApp(file);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  return { ...app, url, stop: async () => {
    await new Promise(resolve => { app.server.close(resolve); app.server.closeIdleConnections(); });
    app.close();
  } };
}
async function post(url, baseRevision, data, history = []) {
  const res = await fetch(url + '/api/state', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseRevision, data, history })
  });
  return { status: res.status, ...(await res.json()) };
}
async function get(url) { return (await fetch(url + '/api/state')).json(); }

test('merge separates independent edits and detects same-field conflicts', () => {
  const base = seed(), a = clone(base), b = clone(base);
  a.students[0].name = 'ชื่อใหม่'; b.students[0].faculty = 'สำนักวิชา';
  a.dailyNotes.G01 = { '2027-01-01': 'หนึ่ง' };
  b.dailyNotes.G01 = { '2027-01-02': 'สอง' };
  const result = mergeState(base, a, b);
  assert.equal(result.students[0].name, 'ชื่อใหม่');
  assert.equal(result.students[0].faculty, 'สำนักวิชา');
  assert.equal(Object.keys(result.dailyNotes.G01).length, 2);
  b.students[0].name = 'อีกชื่อ';
  assert.throws(() => mergeState(base, a, b), MergeConflict);
});

test('event assignments, schedules, staffing and benefits merge by stable record ids', () => {
  const base = { ...seed(), event: { id: 'E1', name: 'Event', venue: 'Original' }, studentAssignments: [], staffingTargets: [], unitBenefits: [], scheduleEntries: [], plannedActivities: [], eventCalendar: [], importIssues: [], meritCategories: [{ code: 'GRATITUDE', name: 'Gratitude', cap: 20 }, { code: 'DISCIPLINE', name: 'Discipline', cap: 30 }] };
  const ours = clone(base), theirs = clone(base);
  ours.studentAssignments.push({ id: 'A1', studentId: 'S1', unitCode: 'G01' });
  ours.staffingTargets.push({ id: 'T1', unitCode: 'G01', requiredCount: 5 });
  theirs.studentAssignments.push({ id: 'A2', studentId: 'S1', unitCode: 'D01' });
  theirs.scheduleEntries.push({ id: 'SCH1', workDate: '2027-01-21' });
  theirs.unitBenefits.push({ id: 'B1', unitCode: 'G01', benefitType: 'meal_allowance' });
  ours.plannedActivities.push({ id: 'P1', assignmentId: 'A1', meritCategory: 'Volunteer' });
  theirs.plannedActivities.push({ id: 'P2', assignmentId: 'A2', meritCategory: 'Discipline' });
  ours.eventCalendar.push({ id: 'C1', date: '2027-01-21', title: 'Opening' });
  theirs.importIssues.push({ id: 'I1', code: 'NEEDS_REVIEW' });
  ours.event.name = 'Updated Event';
  theirs.event.venue = 'Updated Venue';
  ours.meritCategories[0].cap = 25;
  theirs.meritCategories[1].cap = 35;
  const merged = mergeState(base, ours, theirs);
  assert.deepEqual(merged.studentAssignments.map(x => x.id).sort(), ['A1', 'A2']);
  assert.equal(merged.staffingTargets[0].requiredCount, 5);
  assert.equal(merged.scheduleEntries[0].id, 'SCH1');
  assert.equal(merged.unitBenefits[0].benefitType, 'meal_allowance');
  assert.deepEqual(merged.plannedActivities.map(x => x.id).sort(), ['P1', 'P2']);
  assert.equal(merged.eventCalendar[0].title, 'Opening');
  assert.equal(merged.importIssues[0].code, 'NEEDS_REVIEW');
  assert.equal(merged.event.name, 'Updated Event');
  assert.equal(merged.event.venue, 'Updated Venue');
  assert.deepEqual(merged.meritCategories.map(x => x.cap), [25, 35]);
});

test('70 simultaneous independent submissions, conflict and restart persistence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-test-'));
  const file = path.join(dir, 'attendance.sqlite');
  let app = await start(file);
  try {
    assert.equal((await get(app.url)).revision, 0);
    const initial = await post(app.url, 0, seed());
    assert.equal(initial.status, 200);
    assert.equal((await fetch(app.url + '/api/state?since=' + initial.revision)).status, 204);
    const base = initial.data;
    const responses = await Promise.all(Array.from({ length: 70 }, (_, i) => {
      const data = clone(base);
      data.logs.push({ id: 'L' + i, studentId: 'S' + i, unitCode: 'G01',
        date: '2027-01-01', timeText: '07:00-12:00', minutes: 300 });
      return post(app.url, initial.revision, data);
    }));
    assert.ok(responses.every(r => r.status === 200));
    const after = await get(app.url);
    assert.equal(after.data.logs.length, 70);
    const a = clone(after.data), b = clone(after.data);
    a.students[0].name = 'ชื่อ A'; b.students[0].name = 'ชื่อ B';
    assert.equal((await post(app.url, after.revision, a)).status, 200);
    assert.equal((await post(app.url, after.revision, b)).status, 409);
    const x = clone((await get(app.url)).data), y = clone(x);
    const rev = (await get(app.url)).revision;
    x.logs.push({ id: 'X', studentId: 'S999', date: '2027-01-02', unitCode: 'G01', timeText: '07:00-12:00' });
    y.logs.push({ id: 'Y', studentId: 'S999', date: '2027-01-02', unitCode: 'G01', timeText: '10:00-14:00' });
    assert.equal((await post(app.url, rev, x)).status, 200);
    assert.equal((await post(app.url, rev, y)).status, 409);
    await app.stop(); app = await start(file);
    assert.equal((await get(app.url)).data.logs.length, 71);
    const page = await fetch(app.url + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /shared-client\.js/);
    for (const asset of ['/shared-client.js', '/shared-merge.mjs', '/assets/tailwind.css', '/assets/xlsx.full.min.js'])
      assert.equal((await fetch(app.url + asset)).status, 200);
  } finally { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
