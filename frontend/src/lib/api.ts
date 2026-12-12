export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";
const TOKEN_KEY = "medicore.token";
const REFRESH_KEY = "medicore.refresh";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) {
    super(message);
  }
}

export interface Paged<T> {
  data: T[];
  meta?: { page: number; pageSize: number; total: number; totalPages: number; [k: string]: any };
}

export const tokenStore = {
  get: () => (typeof window === "undefined" ? null : window.localStorage.getItem(TOKEN_KEY)),
  set: (t: string) => window.localStorage.setItem(TOKEN_KEY, t),
  getRefresh: () => (typeof window === "undefined" ? null : window.localStorage.getItem(REFRESH_KEY)),
  setSession: (s: { token: string; refreshToken?: string }) => {
    window.localStorage.setItem(TOKEN_KEY, s.token);
    if (s.refreshToken) window.localStorage.setItem(REFRESH_KEY, s.refreshToken);
  },
  clear: () => {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(REFRESH_KEY);
  },
};

let refreshing: Promise<boolean> | null = null;
/** Exchanges the refresh token once (shared by concurrent 401s). Returns false if the user must sign in again. */
export function refreshSession(): Promise<boolean> {
  const rt = tokenStore.getRefresh();
  if (!rt) return Promise.resolve(false);
  refreshing ??= fetch(`${API_URL}/auth/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: rt }) })
    .then(async (r) => {
      if (!r.ok) return false;
      const b = await r.json();
      tokenStore.setSession(b.data);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

type Opts = { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal; raw?: boolean; retried?: boolean };

/** Thin fetch wrapper: attaches the JWT, unwraps the {success,data,meta} envelope and normalises errors. */
export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: opts.method ?? "GET",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...opts.headers },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (e: any) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK_ERROR", "Cannot reach the MediCore API. Check that the backend is running.");
  }
  const ct = res.headers.get("content-type") ?? "";
  const body = ct.includes("json") ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    if (res.status === 401 && body?.error?.code === "TOKEN_EXPIRED" && !opts.retried && typeof window !== "undefined" && (await refreshSession())) {
      return api<T>(path, { ...opts, retried: true });
    }
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/auth/login")) {
      tokenStore.clear();
      window.dispatchEvent(new Event("medicore:logout"));
    }
    throw new ApiError(res.status, body?.error?.code ?? "ERROR", body?.error?.message ?? `Request failed (${res.status})`, body?.error?.details);
  }
  if (opts.raw || body?.success === undefined) return body as T;
  return (body.meta ? { data: body.data, meta: body.meta } : body.data) as T;
}

export function qs(params: Record<string, unknown>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : "";
}

export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
