import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const failures = new Rate('request_failures');
const baseUrl = 'https://roizsgxnefvkmuskggav.supabase.co/functions/v1/wu-api';
const apiKey = 'sb_publishable_CruJpHU1WbPq9lLuyspM6w_r0zaUemI';

export const options = {
  scenarios: {
    health_read_load: {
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
    http_req_duration: ['p(95)<2000'],
  },
};

export default function () {
  const response = http.get(`${baseUrl}/api/health`, {
    headers: { apikey: apiKey },
    timeout: '15s',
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
}
