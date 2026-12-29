import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('GitHub Pages API proxy adds the publishable key and bearer session token', async () => {
  const source = fs.readFileSync(new URL('../public/supabase-config.js', import.meta.url), 'utf8');
  const calls = [];
  const fakeWindow = {
    location: { href: 'https://kra3810.github.io/WU-Attendance/', origin: 'https://kra3810.github.io' },
    sessionStorage: { getItem: key => key === 'wu_api_session' ? 'signed-session-token' : null },
    fetch: async (input, init) => {
      calls.push({ input, init });
      return { ok: true };
    }
  };
  vm.runInNewContext(source, {
    window: fakeWindow,
    URL,
    Headers,
    Request
  });

  await fakeWindow.fetch('./api/auth/me', { cache: 'no-store' });
  assert.equal(
    calls[0].input,
    'https://roizsgxnefvkmuskggav.supabase.co/functions/v1/wu-api/api/auth/me'
  );
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get('apikey'), 'sb_publishable_CruJpHU1WbPq9lLuyspM6w_r0zaUemI');
  assert.equal(headers.get('authorization'), 'Bearer signed-session-token');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.mode, 'cors');
});

test('GitHub Pages API proxy does not intercept local static assets', async () => {
  const source = fs.readFileSync(new URL('../public/supabase-config.js', import.meta.url), 'utf8');
  const calls = [];
  const fakeWindow = {
    location: { href: 'https://kra3810.github.io/WU-Attendance/', origin: 'https://kra3810.github.io' },
    sessionStorage: { getItem: () => null },
    fetch: async (input, init) => {
      calls.push({ input, init });
      return { ok: true };
    }
  };
  vm.runInNewContext(source, { window: fakeWindow, URL, Headers, Request });
  await fakeWindow.fetch('./assets/tailwind.css');
  assert.equal(calls[0].input, './assets/tailwind.css');
  assert.equal(Object.keys(calls[0].init).length, 0);
});
