import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const page = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const start = page.indexOf('    function workStudentKey(');
const end = page.indexOf('    function validManualScore(', start);
assert.ok(start >= 0 && end > start);
const helpers = page.slice(start, end);

test('saved names go last for the selected day and unit, pending stays first', () => {
  const ctx = vm.createContext({
    activeWorkDate: '2027-01-19',
    state: { logs: [
      { id: 'L1', date: '2027-01-19', unitCode: 'G01', studentId: 'A' },
      { id: 'L2', date: '2027-01-19', unitCode: 'G01', studentId: 'B' },
      { id: 'L3', date: '2027-01-20', unitCode: 'G01', studentId: 'C' },
      { id: 'L4', date: '2027-01-19', unitCode: 'D01', studentId: 'D' }
    ] },
    isSharedWorkLogConfirmed: id => id !== 'L2'
  });
  vm.runInContext(helpers, ctx);
  const result = vm.runInContext(
    "const students = ['A','B','C','D'].map(id => ({ id, unitCode: 'G01' }));" +
    "JSON.stringify(orderWorkStudents(students, getSavedWorkStudentKeys()).map(s => s.id));", ctx);
  assert.deepEqual(JSON.parse(result), ['B', 'C', 'D', 'A']);
  const next = vm.runInContext(
    "activeWorkDate = '2027-01-20';" +
    "JSON.stringify(orderWorkStudents(students, getSavedWorkStudentKeys()).map(s => s.id));", ctx);
  assert.deepEqual(JSON.parse(next), ['A', 'B', 'D', 'C']);
});
