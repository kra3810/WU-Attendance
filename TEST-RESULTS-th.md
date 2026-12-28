# ผลตรวจระบบ WU Attendance

- ตรวจไวยากรณ์ server, Supabase store และ server-auth ด้วย Node.js 24 แล้วผ่าน
- Automated tests ผ่าน 17/17 รวมการทดสอบ session/ขอบเขตสิทธิ์, การ merge ข้อมูล, การบันทึกพร้อมกัน 70 รายการผ่าน SQLite test store, การบันทึกพร้อมกัน 60 รายการใน Supabase adapter จำลอง และ API full reset ที่บังคับให้เป็น Admin
- ทดสอบ Supabase adapter โดยใช้ mock PostgREST เพื่อยืนยันรูปแบบ RPC และการส่งข้อมูล ไม่ใช่ load test บนบริการ Supabase จริง
- ตรวจ Supabase project WU Attendance จริง พบ schema และข้อมูลเดิมอยู่ในฐานข้อมูล: นักศึกษา 869 คน, หน่วยงาน 61 หน่วยงาน, บัญชีหน่วยงาน 61 บัญชี; attendance_logs ยังมี 0 รายการในเวลาที่ตรวจ
- migrations สำหรับ full reset ถูกติดตั้งใน Supabase แล้ว โดยยังไม่ได้เรียก reset RPC และไม่ได้ล้างข้อมูลเดิมระหว่างการตั้งค่า
- ปุ่ม full reset อยู่ในแท็บฐานข้อมูลและการตั้งค่า แสดงเฉพาะ Admin และต้องยืนยันสองชั้นก่อนส่งไปยัง server

## ข้อจำกัดที่ยังเหลือ

- เครื่อง local ยังใช้ DATABASE_PROVIDER=sqlite เพราะยังไม่มี SUPABASE_SECRET_KEY ใน .env; จึงยังไม่ได้ทดสอบ Node server จริงกับ Supabase project นี้
- ต้องใส่ Secret API key ของโปรเจกต์ใน environment ของ backend เท่านั้น แล้วตั้ง DATABASE_PROVIDER=supabase จึงจะเชื่อมต่อจาก Node server ได้ ห้ามใส่ Secret key ใน browser หรือ GitHub
- ยังไม่ได้ทดสอบทุกหน้าจอด้วย browser automation, load test บน Supabase จริง หรือ deploy เว็บไปยัง Render
- ไฟล์ data/ ซึ่งมีข้อมูลส่วนบุคคลและฐานข้อมูลในเครื่องไม่ถูกนำขึ้น repository

