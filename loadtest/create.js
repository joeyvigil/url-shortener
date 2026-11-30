// Link-creation load test (writes). Smaller than the redirect test.
// Once rate limiting exists (milestone 7), run the stack with it relaxed:
//   RATE_LIMIT_CREATE_PER_MIN=1000000 docker compose up -d
import { check } from "k6";
import http from "k6/http";

const BASE = __ENV.BASE_URL || "http://caddy";

export const options = {
  scenarios: {
    create: {
      executor: "constant-vus",
      vus: 10,
      duration: "45s",
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<200"],
    http_req_failed: ["rate<0.01"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const res = http.post(
    `${BASE}/api/links`,
    JSON.stringify({ url: `https://example.com/${__VU}/${__ITER}` }),
    { headers: { "Content-Type": "application/json" }, tags: { name: "POST /api/links" } },
  );
  check(res, { "201 created": (r) => r.status === 201 });
}
