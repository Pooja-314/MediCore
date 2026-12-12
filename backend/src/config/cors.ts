import type { CorsOptions } from "cors";

/** Escapes a pattern like "https://*.vercel.app" into an anchored RegExp (wildcard matches one DNS label segment chain). */
function toMatcher(pattern: string): (origin: string) => boolean {
  const p = pattern.trim().replace(/\/+$/, "");
  if (!p.includes("*")) return (o) => o === p;
  const re = new RegExp("^" + p.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9-]+(?:\\.[a-z0-9-]+)*") + "$", "i");
  return (o) => re.test(o);
}

export function buildOriginChecker(list: string) {
  const matchers = list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(toMatcher);
  return (origin: string | undefined) => !origin || matchers.some((m) => m(origin.replace(/\/+$/, "")));
}

/**
 * CORS: allow listed origins only. Requests without an Origin header (server-to-server, curl, health checks)
 * are not subject to CORS. Disallowed origins get no CORS headers (the browser blocks them) — never a 500.
 */
export function corsOptions(list: string): CorsOptions {
  const allowed = buildOriginChecker(list);
  return {
    origin: (origin, cb) => cb(null, allowed(origin)),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-Request-Id"],
    exposedHeaders: ["x-request-id", "Idempotent-Replayed", "RateLimit-Remaining", "Retry-After"],
    maxAge: 600,
  };
}
