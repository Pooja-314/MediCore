import { describe, expect, it } from "vitest";
import { api, auth } from "./helpers";

describe("operational endpoints", () => {
  it("metrics are admin-only and use route templates (no IDs) as labels", async () => {
    expect((await api().get("/api/v1/ops/metrics")).status).toBe(401);
    expect((await api().get("/api/v1/ops/metrics").set(await auth("doctor"))).status).toBe(403);
    await api().get("/api/v1/patients/00000000-0000-0000-0000-000000000000").set(await auth("admin"));
    const r = await api().get("/api/v1/ops/metrics").set(await auth("admin"));
    expect(r.status).toBe(200);
    expect(r.text).toContain("medicore_http_requests_total");
    expect(r.text).toContain('route="/api/v1/patients/:id"');
    expect(r.text).not.toContain("00000000-0000");
    expect(r.text).toMatch(/medicore_notifications_failed \d+/);
  });
  it("health and readiness report dependency state", async () => {
    expect((await api().get("/health")).body.status).toBe("ok");
    const ready = await api().get("/ready");
    expect(ready.status).toBe(200);
    expect(ready.body.database).toBe("up");
  });
});
