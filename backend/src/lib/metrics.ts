import type { RequestHandler } from "express";

/** Minimal in-process request metrics (per instance), exposed in Prometheus text format to administrators. */
const BUCKETS = [50, 100, 250, 500, 1000, 2500, 5000];
const state = {
  started: Date.now(),
  requests: new Map<string, number>(), // `${method} ${route} ${statusClass}`
  latency: new Array<number>(BUCKETS.length + 1).fill(0),
  latencySum: 0,
  latencyCount: 0,
};

const ID_SEGMENT = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+|[A-Z]{2,5}-?\d{3,})$/i;
export const normalizePath = (url: string) =>
  url
    .split("?")[0]
    .split("/")
    .map((seg) => (ID_SEGMENT.test(seg) ? ":id" : seg))
    .join("/")
    .slice(0, 120);

export const metricsMiddleware: RequestHandler = (req, res, next) => {
  const t0 = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    // Route templates only (never raw paths with IDs) to keep cardinality bounded and avoid leaking identifiers.
    const route = req.route ? normalizePath(req.originalUrl) : "unmatched";
    const key = `${req.method} ${route} ${Math.floor(res.statusCode / 100)}xx`;
    state.requests.set(key, (state.requests.get(key) ?? 0) + 1);
    const i = BUCKETS.findIndex((b) => ms <= b);
    state.latency[i === -1 ? BUCKETS.length : i]++;
    state.latencySum += ms;
    state.latencyCount++;
  });
  next();
};

export function renderMetrics(extra: Record<string, number> = {}): string {
  const lines = ["# TYPE medicore_http_requests_total counter"];
  for (const [k, v] of state.requests) {
    const [method, route, status] = k.split(" ");
    lines.push(`medicore_http_requests_total{method="${method}",route="${route}",status="${status}"} ${v}`);
  }
  lines.push("# TYPE medicore_http_request_duration_ms histogram");
  let cum = 0;
  BUCKETS.forEach((b, i) => {
    cum += state.latency[i];
    lines.push(`medicore_http_request_duration_ms_bucket{le="${b}"} ${cum}`);
  });
  lines.push(`medicore_http_request_duration_ms_bucket{le="+Inf"} ${state.latencyCount}`);
  lines.push(`medicore_http_request_duration_ms_sum ${Math.round(state.latencySum)}`, `medicore_http_request_duration_ms_count ${state.latencyCount}`);
  lines.push("# TYPE medicore_process_uptime_seconds gauge", `medicore_process_uptime_seconds ${Math.round((Date.now() - state.started) / 1000)}`);
  lines.push("# TYPE medicore_process_resident_memory_bytes gauge", `medicore_process_resident_memory_bytes ${process.memoryUsage().rss}`);
  for (const [k, v] of Object.entries(extra)) lines.push(`# TYPE ${k} gauge`, `${k} ${v}`);
  return lines.join("\n") + "\n";
}
