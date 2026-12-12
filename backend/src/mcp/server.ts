/**
 * MediCore MCP server (stdio). A thin adapter over the MediCore REST API:
 * - authenticates as a real MediCore user (MEDICORE_TOKEN = that user's JWT), so every call goes through the
 *   same RBAC, record scoping, rate limits and audit log as the web app — the MCP client gets no extra power;
 * - exposes only allow-listed tools whose JSON Schemas are generated from the backend's zod validators;
 * - the single write-like tool only PROPOSES appointment slots; booking requires a human approval in the
 *   MediCore UI (the agent workflow's confirm step is deliberately not exposed);
 * - every call has a timeout, and outputs are size-capped and returned as JSON text.
 *
 *   MEDICORE_API_URL=http://localhost:4000/api/v1 MEDICORE_TOKEN=<jwt> npx tsx src/mcp/server.ts
 */
import { randomUUID } from "crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

export interface McpConfig {
  apiUrl: string;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const MAX_OUTPUT = 20_000;
const searchInput = z.object({ query: z.string().trim().min(2).max(300), k: z.number().int().min(1).max(8).default(4) }).strict();
const proposeInput = z
  .object({
    patientId: z.string().uuid(),
    doctorId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string().trim().min(3).max(300),
  })
  .strict()
  .refine((v) => v.doctorId || v.departmentId, "doctorId or departmentId is required");

const schemaOf = (s: z.ZodTypeAny) => {
  const schema = zodToJsonSchema(s, { target: "jsonSchema7", $refStrategy: "none" }) as Record<string, unknown>;
  delete schema.$schema;
  return { type: "object", properties: {}, ...schema };
};

class ApiCallError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function createMcpServer(cfg: McpConfig) {
  const f = cfg.fetchImpl ?? fetch;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await f(`${cfg.apiUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", "x-client": "mcp", "idempotency-key": randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.timeoutMs ?? 15_000),
    });
    const json = (await r.json().catch(() => null)) as any;
    if (!r.ok) throw new ApiCallError(r.status, json?.error?.message ?? `MediCore API returned ${r.status}`);
    return json?.data;
  };

  const server = new Server({ name: "medicore", version: "1.0.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    // Only tools this user's role may call are advertised (fetched from the backend's allow-list).
    const backendTools = (await call("GET", "/ai/tools")) as { name: string; description: string; inputSchema: Record<string, unknown> }[];
    return {
      tools: [
        ...backendTools.map((t) => ({ name: t.name, description: `${t.description} (read-only)`, inputSchema: t.inputSchema as any, annotations: { readOnlyHint: true } })),
        { name: "search_knowledge", description: "Search approved MediCore policies/SOPs visible to your role. Returns passages with titles and scores to cite.", inputSchema: schemaOf(searchInput) as any, annotations: { readOnlyHint: true } },
        {
          name: "propose_appointment",
          description: "Proposes available appointment slots for a patient. Does NOT book: a person must approve a slot in the MediCore booking assistant.",
          inputSchema: schemaOf(proposeInput) as any,
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        },
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params;
    try {
      let data: unknown;
      if (name === "search_knowledge") {
        const a = searchInput.parse(args);
        data = await call("GET", `/knowledge/search?q=${encodeURIComponent(a.query)}&k=${a.k}`);
      } else if (name === "propose_appointment") {
        const a = proposeInput.parse(args);
        const wf = await call("POST", "/agent/appointment-workflows", a);
        data = { workflowId: wf.id, status: wf.status, proposedSlots: wf.proposedSlots ?? [], error: wf.error ?? undefined, approvalRequired: true, note: "Nothing has been booked. Ask a person to approve a slot in the MediCore booking assistant." };
      } else {
        data = await call("POST", `/ai/tools/${encodeURIComponent(name)}/invoke`, { arguments: args });
      }
      const text = JSON.stringify(data);
      return { content: [{ type: "text", text: text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}…[truncated]` : text }] };
    } catch (e: any) {
      const msg = e instanceof z.ZodError ? `Invalid arguments: ${e.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}` : e?.name === "TimeoutError" ? "MediCore API timed out" : e instanceof ApiCallError ? `${e.status}: ${e.message}` : "MediCore API unavailable";
      return { isError: true, content: [{ type: "text", text: msg }] };
    }
  });
  return server;
}

if (require.main === module) {
  const apiUrl = process.env.MEDICORE_API_URL ?? "http://localhost:4000/api/v1";
  const token = process.env.MEDICORE_TOKEN;
  if (!token) {
    console.error("MEDICORE_TOKEN (a MediCore user's access token) is required");
    process.exit(1);
  }
  createMcpServer({ apiUrl, token })
    .connect(new StdioServerTransport())
    .catch((e) => {
      console.error("MCP server failed:", e?.message ?? e);
      process.exit(1);
    });
}
