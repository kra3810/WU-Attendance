// Server-side session integration used only when DATABASE_PROVIDER=supabase.
// Login remains the original two choices: staff/unit and student ID.
// Admin is an internal staff account; it is not a public login option.
let activeServerUser = null;

async function serverAuthConfig() {
  try {
    const response = await fetch('./api/config', { cache: 'no-store' });
    const config = response.ok ? await response.json() : {};
    window.WU_TRIAL_RESET_ENABLED = config.trialResetEnabled === true;
    window.WU_SERVER_AUTH_REQUIRED = config.authRequired === true;
    const resetPanel = document.getElementById('loginResetPanel');
    resetPanel?.classList.toggle('hidden', !(config.authRequired === true && config.trialResetEnabled === true));
    if (config.authRequired !== true) return;

    window.WU_SERVER_AUTH_REQUIRED = true;

    window.switchLoginMode = mode => {
      const student = mode === 'student';
      document.getElementById('staffLoginForm')?.classList.toggle('hidden', student);
      document.getElementById('studentLoginForm')?.classList.toggle('hidden', !student);
      const staffTab = document.getElementById('loginTabStaff');
      const studentTab = document.getElementById('loginTabStudent');
      if (staffTab) staffTab.className = 'rounded-xl py-2.5 text-xs sm:text-sm font-semibold transition ' +
        (!student ? 'bg-white text-purple-900 shadow-sm' : 'text-slate-600 hover:text-slate-900');
      if (studentTab) studentTab.className = 'rounded-xl py-2.5 text-xs sm:text-sm font-semibold transition ' +
        (student ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-600 hover:text-slate-900');
      document.getElementById('loginError')?.classList.add('hidden');
    };

    window.handleStaffLogin = async () => {
      const error = document.getElementById('loginError');
      const button = document.querySelector('#staffLoginForm button[type="submit"]');
      const username = document.getElementById('loginUsername').value.trim();
      const password = document.getElementById('loginPassword').value;
      const normalized = username.toLowerCase();
      const role = normalized === 'admin' ? 'admin' : normalized === 'checker' ? 'checker' : 'unit';
      error.classList.add('hidden');
      button.disabled = true;
      try {
        const response = await fetch('./api/auth/login', {
          method: 'POST', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role, username, password })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || 'เข้าสู่ระบบไม่สำเร็จ');
        if (!result.token) throw new Error('เซิร์ฟเวอร์ไม่ได้ส่ง session token กลับมา');
        sessionStorage.setItem('wu_api_session', result.token);
        location.reload();
      } catch (err) {
        error.textContent = err.message || 'เข้าสู่ระบบไม่สำเร็จ';
        error.classList.remove('hidden');
      } finally {
        button.disabled = false;
      }
    };

    window.handleStudentLogin = async () => {
      const error = document.getElementById('loginError');
      const button = document.querySelector('#studentLoginForm button[type="submit"]');
      const studentId = document.getElementById('loginStudentId').value.trim();
      error.classList.add('hidden');
      button.disabled = true;
      try {
        const response = await fetch('./api/auth/login', {
          method: 'POST', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'student', studentId })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || 'เข้าสู่ระบบไม่สำเร็จ');
        if (!result.token) throw new Error('เซิร์ฟเวอร์ไม่ได้ส่ง session token กลับมา');
        sessionStorage.setItem('wu_api_session', result.token);
        location.reload();
      } catch (err) {
        error.textContent = err.message || 'เข้าสู่ระบบไม่สำเร็จ';
        error.classList.remove('hidden');
      } finally {
        button.disabled = false;
      }
    };

    window.logout = async () => {
      try { await fetch('./api/auth/logout', { method: 'POST', cache: 'no-store' }); } catch {}
      try { sessionStorage.removeItem('wu_api_session'); } catch {}
      location.reload();
    };

    const originalApply = window.applyAuthenticatedUser;
    window.applyAuthenticatedUser = user => {
      activeServerUser = user;
      originalApply?.(user);
    };

    window.submitChangePassword = async () => {
      if (!activeServerUser || !['sport', 'dept'].includes(activeServerUser.role)) return;
      const currentPassword = document.getElementById('cpCurrentPass').value;
      const newPassword = document.getElementById('cpNewPass').value;
      const confirmPassword = document.getElementById('cpConfirmPass').value;
      const error = document.getElementById('cpError');
      error.classList.add('hidden');
      if (!currentPassword || !newPassword || !confirmPassword) {
        error.textContent = 'กรุณากรอกข้อมูลให้ครบทุกช่อง'; error.classList.remove('hidden'); return;
      }
      if (newPassword.length < 4) {
        error.textContent = 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร'; error.classList.remove('hidden'); return;
      }
      if (newPassword !== confirmPassword) {
        error.textContent = 'รหัสผ่านใหม่และยืนยันรหัสผ่านไม่ตรงกัน'; error.classList.remove('hidden'); return;
      }
      try {
        const response = await fetch('./api/auth/change-password', {
          method: 'POST', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword, newPassword })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
        window.closeChangePasswordModal?.();
        window.showToast?.('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว');
      } catch (err) {
        error.textContent = err.message || 'เปลี่ยนรหัสผ่านไม่สำเร็จ';
        error.classList.remove('hidden');
      }
    };

    window.switchLoginMode('staff');
  } catch {
    // Keep the original login screen usable if the config endpoint is unavailable.
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', serverAuthConfig, { once: true });
} else {
  serverAuthConfig();
}
