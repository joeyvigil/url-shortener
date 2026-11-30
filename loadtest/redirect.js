// Redirect load test: the hot path.
// Run with `npm run loadtest` (k6 runs in Docker on the Compose network).
import { check } from "k6";
import http from "k6/http";

const BASE = __ENV.BASE_URL || "http://caddy";
const LINKS = Number(__ENV.LINKS || 1000);
const HOT_LINKS = 20; // the "viral" links that get most of the traffic

export const options = {
  // Never follow the 302 — we're measuring our server, not example.com.
  maxRedirects: 0,
  // Closed model: each VU sends requests back-to-back (no sleep), so throughput is
  // limited only by how fast the system answers. Good for finding the ceiling.
  scenarios: {
    redirects: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "20s", target: 25 },
        { duration: "40s", target: 25 },
        { duration: "20s", target: 50 },
        { duration: "60s", target: 50 },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  },
  thresholds: {
    // Informational targets; a run that misses them still completes.
    http_req_duration: ["p(95)<100", "p(99)<250"],
    http_req_failed: ["rate<0.01"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

// 404 for unknown codes is a correct answer, not a failure.
http.setResponseCallback(http.expectedStatuses(201, 302, 404));

export function setup() {
  const codes = [];
  for (let i = 0; i < LINKS; i += 100) {
    const reqs = [];
    for (let j = i; j < Math.min(i + 100, LINKS); j++) {
      reqs.push({
        method: "POST",
        url: `${BASE}/api/links`,
        body: JSON.stringify({ url: `https://example.com/page/${j}` }),
        params: { headers: { "Content-Type": "application/json" }, tags: { name: "setup" } },
      });
    }
    for (const res of http.batch(reqs)) {
      if (res.status !== 201) throw new Error(`setup create failed: ${res.status} ${res.body}`);
      codes.push(res.json("code"));
    }
  }
  return { codes };
}

export default function ({ codes }) {
  const r = Math.random();
  let code;
  let expected;
  if (r < 0.8) {
    code = codes[Math.floor(Math.random() * HOT_LINKS)]; // 80%: popular links
    expected = 302;
  } else if (r < 0.95) {
    code = codes[Math.floor(Math.random() * codes.length)]; // 15%: long tail
    expected = 302;
  } else {
    code = `zz${Math.random().toString(36).slice(2, 9)}`; // 5%: unknown codes
    expected = 404;
  }
  // `name` groups all URLs into one metric instead of 1000 separate ones.
  const res = http.get(`${BASE}/${code}`, { tags: { name: "GET /:code" } });
  check(res, { "expected status": (res) => res.status === expected });
}
