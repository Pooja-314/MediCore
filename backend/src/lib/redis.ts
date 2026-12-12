import Redis from "ioredis";
import { env, isTest } from "../config/env";
import { logger } from "./logger";

let client: Redis | null = null;
let healthy = false;

/** Redis is optional: used as a short-lived cache. Failures degrade to no-cache. */
export function getRedis(): Redis | null {
  if (!env.REDIS_URL || isTest) return null;
  if (!client) {
    client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: false, enableOfflineQueue: true });
    client.on("ready", () => (healthy = true));
    client.on("error", (e) => {
      if (healthy) logger.warn({ err: e.message }, "redis unavailable, cache disabled");
      healthy = false;
    });
  }
  return healthy ? client : null;
}

export async function cached<T>(key: string, ttlSec: number, fn: () => Promise<T>): Promise<T> {
  const r = getRedis();
  if (r) {
    try {
      const hit = await r.get(key);
      if (hit) return JSON.parse(hit) as T;
    } catch {
      /* ignore cache errors */
    }
  }
  const value = await fn();
  if (r) r.set(key, JSON.stringify(value), "EX", ttlSec).catch(() => undefined);
  return value;
}

/** Readiness probe: pings Redis (bounded wait) instead of reporting a stale flag right after start-up. */
export async function redisStatus(): Promise<"up" | "down" | "disabled"> {
  if (!env.REDIS_URL || isTest) return "disabled";
  getRedis();
  if (!client) return "down";
  try {
    await Promise.race([client.ping(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 1000))]);
    healthy = true;
    return "up";
  } catch {
    return "down";
  }
}
