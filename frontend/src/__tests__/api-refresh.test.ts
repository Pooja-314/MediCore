import { afterEach, describe, expect, it, vi } from "vitest";
import { api, tokenStore } from "@/lib/api";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("api client session refresh", () => {
  it("refreshes once on TOKEN_EXPIRED and retries the request with the new token", async () => {
    tokenStore.setSession({ token: "old", refreshToken: "r1" });
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any, init: any) => {
      const auth = init?.headers?.authorization;
      calls.push(`${String(url).replace(/^.*\/api\/v1/, "")} ${auth ?? ""}`);
      if (String(url).endsWith("/auth/refresh")) return json(200, { success: true, data: { token: "new", refreshToken: "r2" } });
      if (auth === "Bearer old") return json(401, { success: false, error: { code: "TOKEN_EXPIRED", message: "expired" } });
      return json(200, { success: true, data: { ok: 1 } });
    });
    await expect(api("/dashboard")).resolves.toEqual({ ok: 1 });
    expect(calls).toEqual(["/dashboard Bearer old", "/auth/refresh ", "/dashboard Bearer new"]);
    expect(tokenStore.get()).toBe("new");
    expect(tokenStore.getRefresh()).toBe("r2");
  });

  it("signs out when refresh fails", async () => {
    tokenStore.setSession({ token: "old", refreshToken: "bad" });
    const onLogout = vi.fn();
    window.addEventListener("medicore:logout", onLogout);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any) =>
      String(url).endsWith("/auth/refresh") ? json(401, { success: false, error: { code: "REFRESH_REUSED" } }) : json(401, { success: false, error: { code: "TOKEN_EXPIRED", message: "expired" } }),
    );
    await expect(api("/dashboard")).rejects.toMatchObject({ status: 401 });
    expect(onLogout).toHaveBeenCalled();
    expect(tokenStore.get()).toBeNull();
  });
});
