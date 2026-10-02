import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '1m', target: 100 },
    { duration: '3m', target: 100 },
    { duration: '1m', target: 300 },
    { duration: '3m', target: 300 },
    { duration: '1m', target: 500 },
    { duration: '3m', target: 500 },
    { duration: '1m', target: 750 },
    { duration: '2m', target: 750 },
    { duration: '1m', target: 1000 },
    { duration: '2m', target: 1000 },
    { duration: '1m', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
  },
};

const BASE = __ENV.BASE_URL || 'https://staging-unifix.example.com';
const TOKEN = __ENV.AUTH_TOKEN || '';

const authHeaders = () => (TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {});

export default function () {
  const r1 = http.get(`${BASE}/health`);
  check(r1, { 'health 200': (r) => r.status === 200 });
  sleep(1);
  const r2 = http.get(`${BASE}/complaints/settings`);
  check(r2, { 'settings 200': (r) => r.status === 200 });
  sleep(1);
  const r3 = http.get(`${BASE}/master/all`);
  check(r3, { 'master 200': (r) => r.status === 200 });
  sleep(2);
  if (TOKEN) {
    const r4 = http.get(`${BASE}/auth/my-profile`, { headers: authHeaders() });
    check(r4, { 'profile 200/401': (r) => r.status === 200 || r.status === 401 });
    sleep(1);
    const r5 = http.get(`${BASE}/complaints/my-complaints?limit=20`, { headers: authHeaders() });
    check(r5, { 'my-complaints bounded': (r) => r.status === 200 || r.status === 401 });
    sleep(2);
    const r6 = http.get(`${BASE}/lost-found/feed?limit=10`, { headers: authHeaders() });
    check(r6, { 'feed 200': (r) => r.status === 200 || r.status === 401 });
    sleep(2);
  }
}
