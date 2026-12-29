// Static GitHub Pages frontend -> Supabase Edge Function API.
// The publishable key is intentionally public. Never add a secret/service-role key here.
(() => {
  const SUPABASE_URL = 'https://roizsgxnefvkmuskggav.supabase.co';
  const PUBLISHABLE_KEY = 'sb_publishable_CruJpHU1WbPq9lLuyspM6w_r0zaUemI';
  const EDGE_API = SUPABASE_URL + '/functions/v1/wu-api';
  const SESSION_KEY = 'wu_api_session';

  window.WU_DB_CONFIG = Object.assign({
    provider: 'server-api',
    apiBase: './api/state',
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: PUBLISHABLE_KEY
  }, window.WU_DB_CONFIG || {});

  // Keep the existing app API paths unchanged while routing them to Supabase.
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const sourceUrl = typeof input === 'string'
      ? input
      : (input instanceof URL ? input.href : input?.url);
    if (!sourceUrl) return originalFetch(input, init);

    let parsed;
    try { parsed = new URL(sourceUrl, window.location.href); }
    catch { return originalFetch(input, init); }
    if (parsed.origin !== window.location.origin) return originalFetch(input, init);

    const match = parsed.pathname.match(/\/api\/(.+)$/);
    if (!match) return originalFetch(input, init);

    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers || {}).forEach((value, key) => headers.set(key, value));
    headers.set('apikey', PUBLISHABLE_KEY);
    try {
      const token = window.sessionStorage.getItem(SESSION_KEY);
      if (token) headers.set('Authorization', 'Bearer ' + token);
      else headers.delete('Authorization');
    } catch {
      headers.delete('Authorization');
    }

    const target = EDGE_API + '/api/' + match[1] + parsed.search + parsed.hash;
    return originalFetch(target, {
      ...init,
      headers,
      credentials: 'omit',
      mode: 'cors'
    });
  };
})();
