// บอทจำลองผู้ใช้ WU Attendance (อ่านอย่างเดียว ไม่บันทึก/ไม่แก้ข้อมูล)
// ใช้: node loadtest.mjs --users 10 --minutes 1 --student <รหัสนักศึกษาทดสอบ> [--prod]
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';

const { values: a } = parseArgs({ options: {
  users: { type: 'string', default: '10' },     // จำนวนบอท
  minutes: { type: 'string', default: '1' },    // เวลาที่ค้างไว้หลังบอทเข้าครบ
  ramp: { type: 'string', default: '20' },      // ทยอยเข้าภายในกี่วินาที
  refresh: { type: 'string', default: '30' },   // ทุกกี่วินาทีให้ถือว่ามีคนบันทึก แล้วทุกคนโหลดข้อมูลใหม่ (0 = ปิด)
  student: { type: 'string' },                  // รหัสนักศึกษาทดสอบ ใช้รหัสเดียวกับบอททุกตัวได้
  unit: { type: 'string' },                     // หรือใช้บัญชีหน่วยงาน เช่น D01 (โปรแกรมจะถามรหัสผ่านเอง)
  poll: { type: 'string', default: '5' },       // เช็กข้อมูลใหม่ทุกกี่วินาที (หน้าเว็บเดิม = 5, แบบแก้แล้ว = 15)
  port: { type: 'string', default: '8787' },    // พอร์ตของระบบจำลองในเครื่อง
  prod: { type: 'boolean', default: false },    // ต้องใส่เองจึงจะยิงระบบจริง
} });
const num = (name, min, max) => {
  const n = Number(a[name]);
  if (!Number.isFinite(n) || n < min || n > max) { console.error(`--${name} ต้องอยู่ระหว่าง ${min}-${max}`); process.exit(2); }
  return n;
};
const users = num('users', 1, 200), minutes = num('minutes', 0.1, 10), ramp = num('ramp', 0, 300), refresh = num('refresh', 0, 600), poll = num('poll', 1, 120), port = num('port', 1, 65535);
if (Boolean(a.student) === Boolean(a.unit)) { console.error('ต้องใส่อย่างใดอย่างหนึ่ง: --unit <รหัสหน่วยงาน> หรือ --student <รหัสนักศึกษาทดสอบ>'); process.exit(2); }
let credentials = { role: 'student', studentId: a.student };
if (a.unit) {
  let password = process.env.WU_PASSWORD;
  if (!password) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    password = (await rl.question(`พิมพ์รหัสผ่านของ ${a.unit} แล้วกด Enter: `)).trim(); rl.close();
  }
  credentials = { role: 'unit', username: a.unit, password };
}

const API = a.prod ? 'https://roizsgxnefvkmuskggav.supabase.co/functions/v1/wu-api/api' : `http://127.0.0.1:${port}/functions/v1/wu-api/api`;
const PAGE = a.prod ? 'https://kra3810.github.io/WU-Attendance/public/' : null;
const KEY = a.prod ? 'sb_publishable_CruJpHU1WbPq9lLuyspM6w_r0zaUemI' : 'local-test-key'; // คีย์สาธารณะตัวเดียวกับในหน้าเว็บ
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stats = new Map(), statuses = new Map();
let total = 0, failed = 0, bytes = 0, active = 0, stop = false, abortReason = '';
const recent = [];

async function call(name, url, init = {}) {
  const t = performance.now(); let status = 'timeout/เชื่อมต่อไม่ได้', body = null, ok = false;
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
    body = Buffer.from(await r.arrayBuffer()); status = r.status; ok = r.ok; bytes += body.length;
  } catch {}
  const s = stats.get(name) ?? { ms: [], fail: 0 }; stats.set(name, s);
  s.ms.push(performance.now() - t); total++;
  if (!ok) { s.fail++; failed++; statuses.set(status, (statuses.get(status) ?? 0) + 1); }
  recent.push(ok); if (recent.length > 100) recent.shift();
  // เบรกอัตโนมัติ: ถ้า 100 คำขอล่าสุดพังเกิน 20% ให้หยุดทันที
  if (!stop && recent.length === 100 && recent.filter(x => !x).length > 20) { stop = true; abortReason = 'error เกิน 20% จึงหยุดอัตโนมัติ'; }
  return { ok, body };
}
const headers = token => ({ apikey: KEY, ...(token ? { Authorization: 'Bearer ' + token } : {}) });

async function bot(i, endAt, startAt) {
  await sleep(ramp * 1000 * i / users);
  if (stop) return;
  active++;
  try {
    if (PAGE) await call('เปิดหน้าเว็บ', PAGE);
    await call('config', API + '/config', { headers: headers() });
    const login = await call('ล็อกอิน', API + '/auth/login', { method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });
    if (!login.ok) return;
    const token = JSON.parse(login.body).token;
    let rev = 0, epoch = 0;
    const load = async () => {
      const r = await call('โหลดข้อมูลทั้งหมด', API + '/state', { headers: headers(token) });
      if (r.ok) rev = JSON.parse(r.body).revision;
      epoch = refresh ? Math.floor((Date.now() - startAt) / (refresh * 1000)) : 0;
    };
    await load();
    while (!stop && Date.now() < endAt) {
      await sleep(poll === 5 ? 5000 : poll * 1000 * (0.8 + Math.random() * 0.4));
      if (stop || Date.now() >= endAt) break;
      const now = refresh ? Math.floor((Date.now() - startAt) / (refresh * 1000)) : 0;
      if (now > epoch) await load();
      else {
        const r = await call('เช็กข้อมูลใหม่', `${API}/state?since=${rev}`, { headers: headers(token) });
        if (r.ok && r.body.length) rev = JSON.parse(r.body).revision;
      }
    }
  } finally { active--; }
}

const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
// เช็กรหัสทดสอบ 1 ครั้งก่อนปล่อยบอท: ล็อกอินผิดครบ 10 ครั้ง ระบบจะล็อก IP 15 นาที
{
  let status = 0, message = '';
  try {
    const r = await fetch(API + '/auth/login', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });
    status = r.status; message = (await r.json().catch(() => ({}))).message ?? '';
  } catch (e) { message = e.message; }
  if (status !== 200) {
    console.error(`ยังไม่ได้ปล่อยบอท: ล็อกอินทดลองไม่ผ่าน (${status || 'เชื่อมต่อไม่ได้'}) ${message}`);
    if (status === 401) console.error(a.unit ? 'รหัสหน่วยงานหรือรหัสผ่านไม่ถูกต้อง' : 'ไม่พบรหัสนักศึกษานี้ในระบบ ตรวจค่าหลัง --student');
    process.exit(2);
  }
  console.log('ล็อกอินทดลองผ่าน เริ่มปล่อยบอท');
}
const startAt = Date.now(), endAt = startAt + (ramp + minutes * 60) * 1000;
console.log(`${a.prod ? 'ระบบจริง' : 'ในเครื่อง'} | บอท ${users} ตัว | ทยอยเข้า ${ramp} วิ | ค้าง ${minutes} นาที | กด Ctrl+C เพื่อหยุด`);
process.on('SIGINT', () => { stop = true; abortReason = 'หยุดเอง'; });
const ticker = setInterval(() => console.log(`${Math.round((Date.now() - startAt) / 1000)} วิ | ออนไลน์ ${active} | คำขอ ${total} | พัง ${failed}`), 10000);
await Promise.all(Array.from({ length: users }, (_, i) => bot(i, endAt, startAt)));
clearInterval(ticker);

const secs = (Date.now() - startAt) / 1000;
console.log('\nรายการ | จำนวน | พัง | กลาง (ms) | p95 (ms) | ช้าสุด (ms)');
let slow = false;
for (const [name, s] of stats) {
  s.ms.sort((x, y) => x - y); const p95 = pct(s.ms, .95); if (p95 > 2000) slow = true;
  console.log([name, s.ms.length, s.fail, ...[pct(s.ms, .5), p95, s.ms.at(-1)].map(Math.round)].join(' | '));
}
console.log(`\nรวม ${total} คำขอ (${(total / secs).toFixed(1)}/วิ) | พัง ${(failed / total * 100).toFixed(2)}% | รับข้อมูล ${(bytes / 1048576).toFixed(1)} MB (หลังคลายบีบอัด)`);
if (statuses.size) console.log('ชนิด error:', [...statuses].map(([k, v]) => `${k} x${v}`).join(', '));
const pass = !abortReason && failed / total < .01 && !slow;
console.log(abortReason ? 'ผล: ไม่จบการทดสอบ - ' + abortReason : pass ? 'ผล: ผ่าน (พัง < 1% และ p95 < 2 วิ)' : 'ผล: ไม่ผ่าน (พัง >= 1% หรือ p95 > 2 วิ)');
process.exitCode = pass ? 0 : 1;
