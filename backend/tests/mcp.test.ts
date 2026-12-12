import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma";
import { createMcpServer } from "../src/mcp/server";
import { describeTools } from "../src/modules/ai/tools";
import { app, api, auth, futureSlot, ids, token } from "./helpers";

let http: HttpServer;
let base: string;
beforeAll(async () => {
  http = app.listen(0);
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/v1`;
});
afterAll(() => http.close());

async function connect(who: Parameters<typeof token>[0]) {
  const server = createMcpServer({ apiUrl: base, token: await token(who), timeoutMs: 10_000 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const text = (r: any) => r.content[0].text as string;

describe("tool JSON schemas", () => {
  it("are generated from the validators (types, bounds, defaults, no extra properties)", () => {
    const pending = describeTools().find((t) => t.name === "list_pending_appointments")!.inputSchema as any;
    expect(pending).toMatchObject({ type: "object", additionalProperties: false, properties: { limit: { type: "integer", minimum: 1, maximum: 10, default: 5 } } });
    const stats = describeTools().find((t) => t.name === "get_operational_stats")!.inputSchema as any;
    expect(stats).toMatchObject({ type: "object", properties: {}, additionalProperties: false });
  });
  it("/ai/tools lists only the caller's tools; invoke validates, scopes and audits", async () => {
    const r = await api().get("/api/v1/ai/tools").set(await auth("reception"));
    expect(r.body.data.map((t: any) => t.name)).not.toContain("get_revenue_summary");
    expect((await api().post("/api/v1/ai/tools/get_revenue_summary/invoke").set(await auth("reception")).send({})).status).toBe(403);
    expect((await api().post("/api/v1/ai/tools/list_pending_appointments/invoke").set(await auth("reception")).send({ arguments: { limit: 99 } })).status).toBe(400);
    expect((await api().post("/api/v1/ai/tools/drop_tables/invoke").set(await auth("admin")).send({})).status).toBe(404);
    const ok = await api().post("/api/v1/ai/tools/get_lab_backlog/invoke").set(await auth("nurse")).set("x-client", "mcp").send({});
    expect(ok.status).toBe(200);
    const log = await prisma.auditLog.findFirst({ where: { action: "AI_TOOL_INVOKED", entityId: "get_lab_backlog" }, orderBy: { createdAt: "desc" } });
    expect((log?.metadata as any)?.origin).toBe("mcp");
  });
});

describe("MCP server", () => {
  it("advertises role-filtered tools with valid JSON schemas", async () => {
    const c = await connect("billing");
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_revenue_summary", "search_knowledge", "propose_appointment"]));
    expect(names).not.toContain("list_pending_appointments");
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
    await c.close();
  });
  it("calls tools through the API with the user's own permissions", async () => {
    const c = await connect("nurse");
    const lab = await c.callTool({ name: "get_lab_backlog", arguments: {} });
    expect(lab.isError).toBeFalsy();
    expect(JSON.parse(text(lab)).data.total).toBeTypeOf("number");
    const denied = await c.callTool({ name: "get_revenue_summary", arguments: {} });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toMatch(/^403/);
    const kb = await c.callTool({ name: "search_knowledge", arguments: { query: "who do I call about a critical result" } });
    expect(JSON.parse(text(kb)).passages[0].slug).toBe("lab-critical-result-escalation");
    const bad = await c.callTool({ name: "search_knowledge", arguments: { query: "x", extra: 1 } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/Invalid arguments/);
    await c.close();
  });
  it("propose_appointment only proposes — nothing is booked without human approval", async () => {
    const { patient, sharma } = await ids();
    const before = await prisma.appointment.count({ where: { patientId: patient.id } });
    const c = await connect("reception");
    const r = await c.callTool({ name: "propose_appointment", arguments: { patientId: patient.id, doctorId: sharma.id, preferredDate: futureSlot().dateStr, reason: "Follow-up visit" } });
    const body = JSON.parse(text(r));
    expect(body.approvalRequired).toBe(true);
    expect(body.proposedSlots.length).toBeGreaterThan(0);
    expect(await prisma.appointment.count({ where: { patientId: patient.id } })).toBe(before);
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain("confirm_appointment");
    await c.close();
  });
  it("reports API outages as tool errors instead of crashing", async () => {
    const server = createMcpServer({ apiUrl: "http://127.0.0.1:9/api/v1", token: "x", timeoutMs: 500 });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), c.connect(b)]);
    const r = await c.callTool({ name: "get_lab_backlog", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/unavailable|timed out/);
    await c.close();
  });
});
