import "dotenv/config";
import { z } from "zod";

const bool = (def: "true" | "false") =>
  z
    .string()
    .default(def)
    .transform((v) => v !== "false");

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().default(4000),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
    JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, "JWT_EXPIRES_IN must look like 15m, 8h or 1d").default("8h"),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    /** Comma-separated exact origins and/or wildcard patterns, e.g. "https://app.example.com,https://*.vercel.app". */
    CORS_ORIGINS: z.string().default("http://localhost:3000,http://127.0.0.1:3000"),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
    REDIS_URL: z.string().optional(),
    AI_SERVICE_URL: z.string().url().default("http://localhost:8000"),
    AI_SERVICE_TOKEN: z.string().min(8).default("dev-internal-token"),
    AI_ENABLED: bool("true"),
    AI_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(30000), // must exceed the AI service LLM deadline (25 s)
    FHIR_SERVER_URL: z.string().optional(),
    NOTIFICATION_WORKER_INLINE: bool("true"),
    RATE_LIMIT_MAX: z.coerce.number().default(300),
    LOGIN_RATE_LIMIT_MAX: z.coerce.number().default(20),
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV !== "production") return;
    const weak = /change-?me|local-dev|test-secret|^secret$|password/i;
    if (e.JWT_SECRET.length < 32 || weak.test(e.JWT_SECRET)) ctx.addIssue({ code: "custom", path: ["JWT_SECRET"], message: "must be ≥32 random characters (not a placeholder) in production" });
    if (e.AI_SERVICE_TOKEN === "dev-internal-token" || weak.test(e.AI_SERVICE_TOKEN) || e.AI_SERVICE_TOKEN.length < 24)
      ctx.addIssue({ code: "custom", path: ["AI_SERVICE_TOKEN"], message: "must be a strong secret (≥24 chars, not a placeholder) in production" });
    if (e.CORS_ORIGINS.split(",").some((o) => o.trim() === "*")) ctx.addIssue({ code: "custom", path: ["CORS_ORIGINS"], message: "must not be '*' in production" });
  });

export type Env = z.infer<typeof schema>;

/** Validates configuration. Returns only field names and messages — never values. */
export function validateEnv(source: NodeJS.ProcessEnv): { ok: true; env: Env } | { ok: false; errors: Record<string, string[] | undefined> } {
  const parsed = schema.safeParse(source);
  return parsed.success ? { ok: true, env: parsed.data } : { ok: false, errors: parsed.error.flatten().fieldErrors };
}

const result = validateEnv(process.env);
if (!result.ok) {
  // Fail fast on misconfiguration but never print secret values.
  console.error("Invalid environment configuration:", result.errors);
  process.exit(1);
}
export const env = result.env;
export const isTest = env.NODE_ENV === "test";
