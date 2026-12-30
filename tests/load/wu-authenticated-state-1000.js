import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const failures = new Rate('request_failures');
const baseUrl = 'https://roizsgxnefvkmuskggav.supabase.co/functions/v1/wu-api';
const apiKey = 'sb_publishable_CruJpHU1WbPq9lLuyspM6w_r0zaUemI';
let sessionToken;

export const options = {
  scenarios: {
    authenticated_state_load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '60s', target: 1000 },
        { duration: '30s', target: 1000 },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    request_failures: ['rate<0.01'],
    http_req_duration: ['p(95)<10000'],
  },
};

export default function () {
  if (!sessionToken) {
    const login = http.post(
      `${baseUrl}/api/auth/login`,
      JSON.stringify({ role: 'admin', username: 'admin', password: __ENV.WU_LOADTEST_ADMIN_PASSWORD }),
      {
        headers: { apikey: apiKey, 'Content-Type': 'application/json' },
        timeout: '20s',
        tags: { endpoint: 'POST /api/auth/login' },
      },
    );
    const loginOk = check(login, {
      'login HTTP 200': (r) => r.status === 200,
      'login returned session token': (r) => {
        try { return Boolean(r.json('token')); } catch (_) { return false; }
      },
    });
    failures.add(!loginOk);
    if (!loginOk) return;
    sessionToken = login.json('token');
  }

  const response = http.get(`${baseUrl}/api/state`, {
    headers: { apikey: apiKey, Authorization: `Bearer ${sessionToken}` },
    timeout: '20s',
    tags: { endpoint: 'GET /api/state (authenticated)' },
  });
  const stateOk = check(response, {
    'state HTTP 200': (r) => r.status === 200,
    'state payload contains revision and data': (r) => {
      try {
        const body = r.json();
        return body && Number.isFinite(body.revision) && body.data && Array.isArray(body.data.students);
      } catch (_) { return false; }
    },
  });
  failures.add(!stateOk);
  sleep(1);
}

export function handleSummary(data) {
  return {
    'summary.json': JSON.stringify(data, null, 2),
    stdout: JSON.stringify({
      vus_max: data.metrics.vus_max?.values?.max,
      requests: data.metrics.http_reqs?.values?.count,
      failures: data.metrics.http_req_failed?.values?.rate,
      p95_ms: data.metrics.http_req_duration?.values?.['p(95)'],
      avg_ms: data.metrics.http_req_duration?.values?.avg,
    }, null, 2),
  };
}
