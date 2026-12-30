import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const failures = new Rate('request_failures');
const baseUrl = 'https://roizsgxnefvkmuskggav.supabase.co/functions/v1/wu-api';
const apiKey = 'sb_publishable_CruJpHU1WbPq9lLuyspM6w_r0zaUemI';

export const options = {
  scenarios: {
    staged_health_diagnostic: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '15s', target: 1 },
        { duration: '15s', target: 1 },
        { duration: '10s', target: 5 },
        { duration: '15s', target: 5 },
        { duration: '10s', target: 10 },
        { duration: '15s', target: 10 },
        { duration: '10s', target: 25 },
        { duration: '20s', target: 25 },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    request_failures: ['rate<0.01'],
    http_req_duration: ['p(95)<5000'],
  },
};

export default function () {
  const response = http.get(`${baseUrl}/api/health`, {
    headers: { apikey: apiKey },
    timeout: '10s',
    tags: { endpoint: 'GET /api/health' },
  });
  const ok = check(response, {
    'HTTP 200': (r) => r.status === 200,
    'health payload ok': (r) => {
      try {
        const body = r.json();
        return body && body.ok === true && body.database === 'connected';
      } catch (_) {
        return false;
      }
    },
  });
  failures.add(!ok);
  sleep(1);
}
