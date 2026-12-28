// Public client configuration for database integration.
// IMPORTANT: Never put SUPABASE_SERVICE_ROLE_KEY in this file or anywhere inside public/.
window.WU_DB_CONFIG = Object.assign({
  // 'server-api' uses server.mjs (/api/state), which can back onto SQLite or Supabase Postgres.
  provider: 'server-api',
  apiBase: './api/state',
  // Safe for future direct browser Auth / Realtime use only after RLS policies are configured:
  supabaseUrl: '',
  supabaseAnonKey: ''
}, window.WU_DB_CONFIG || {});
