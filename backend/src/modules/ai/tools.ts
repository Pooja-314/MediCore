import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { RoleName } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import type { AuthUser } from "../../middleware/auth";
import { addDays, startOfDayUtc } from "../../utils/time";
import { apptScope, operationalStats } from "../dashboard/dashboard.service";

export interface Source {
  type: string;
  description: string;
  count?: number;
  link?: string;
}
export interface ToolResult {
  data: Record<string, unknown>;
  sources: Source[];
}
export interface Tool {
  name: string;
  description: string;
  mode: "read" | "write";
  roles: RoleName[];
  input: z.ZodTypeAny;
  run(user: AuthUser, input: any): Promise<ToolResult>;
}

const STAFF: RoleName[] = ["RECEPTIONIST", "DOCTOR", "NURSE", "ADMIN"];

/**
 * Explicit allow-list of tools. All are read-only and reuse the same role scoping as the REST API.
 * The only write capability (booking) is NOT a model tool: it is exposed via the approval-gated agent workflow.
 */
export const TOOLS: Tool[] = [
  {
    name: "get_operational_stats",
    description: "Counts of patients, doctors, today's/pending/completed appointments and lab backlog visible to the user.",
    mode: "read",
    roles: ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
    input: z.object({}).strict(),
    async run(user) {
      const s = await operationalStats(user);
      const { revenue, ...rest } = s;
      void revenue; // revenue is only exposed via the billing tool
      return { data: rest, sources: [{ type: "database", description: `Aggregate counts (${s.scope} scope)`, link: "/dashboard" }] };
    },
  },
  {
    name: "list_pending_appointments",
    description: "Next pending appointments (time, department, doctor, status). No patient identifiers are included.",
    mode: "read",
    roles: ["PATIENT", ...STAFF],
    input: z.object({ limit: z.number().int().min(1).max(10).default(5) }).strict(),
    async run(user, input) {
      const rows = await prisma.appointment.findMany({
        where: { AND: [apptScope(user), { status: { in: ["SCHEDULED", "CONFIRMED"] } }, { startTime: { gte: new Date() } }] },
        orderBy: { startTime: "asc" },
        take: input.limit,
        include: { doctor: { select: { lastName: true } }, department: { select: { name: true } } },
      });
      return {
        // Data minimisation: no patient names/initials/MRNs are sent to the model.
        data: { appointments: rows.map((a) => ({ start: a.startTime.toISOString(), department: a.department.name, doctor: `Dr. ${a.doctor.lastName}`, status: a.status })) },
        sources: [{ type: "appointments", description: "Pending appointments (status SCHEDULED/CONFIRMED)", count: rows.length, link: "/appointments?status=SCHEDULED" }],
      };
    },
  },
  {
    name: "get_lab_backlog",
    description: "Open laboratory orders grouped by status and priority.",
    mode: "read",
    roles: ["DOCTOR", "NURSE", "LAB_TECHNICIAN", "ADMIN"],
    input: z.object({}).strict(),
    async run(user) {
      const scope = user.role === "DOCTOR" ? { doctorId: user.doctorId } : {};
      const open = { status: { in: ["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"] as any } };
      const [byStatus, byPriority, oldest] = await Promise.all([
        prisma.labOrder.groupBy({ by: ["status"], where: { ...scope, ...open }, _count: true }),
        prisma.labOrder.groupBy({ by: ["priority"], where: { ...scope, ...open }, _count: true }),
        prisma.labOrder.findFirst({ where: { ...scope, ...open }, orderBy: { orderedAt: "asc" }, select: { orderedAt: true } }),
      ]);
      const total = byStatus.reduce((s, b) => s + b._count, 0);
      return {
        data: {
          total,
          byStatus: Object.fromEntries(byStatus.map((b) => [b.status, b._count])),
          byPriority: Object.fromEntries(byPriority.map((b) => [b.priority, b._count])),
          oldestOpenHours: oldest ? Math.round((Date.now() - oldest.orderedAt.getTime()) / 36e5) : 0,
        },
        sources: [{ type: "lab_orders", description: "Open lab orders (ORDERED, SAMPLE_COLLECTED, IN_PROGRESS)", count: total, link: "/laboratory" }],
      };
    },
  },
  {
    name: "get_utilization",
    description: "Appointment utilization, completion and cancellation rates for the last N days.",
    mode: "read",
    roles: STAFF,
    input: z.object({ days: z.number().int().min(1).max(90).default(30) }).strict(),
    async run(user, input) {
      // Prefer the analytics service; fall back to a direct aggregate if it is unavailable.
      try {
        const r = await fetch(`${env.AI_SERVICE_URL}/analytics/appointments?days=${input.days}`, { headers: { "x-service-token": env.AI_SERVICE_TOKEN }, signal: AbortSignal.timeout(3000) });
        if (r.ok && user.role !== "DOCTOR") {
          const data = await r.json();
          return { data, sources: [{ type: "analytics_service", description: `FastAPI /analytics/appointments (last ${input.days} days)`, link: "/analytics" }] };
        }
      } catch {
        /* fall through */
      }
      const since = addDays(startOfDayUtc(), -input.days);
      const rows = await prisma.appointment.groupBy({ by: ["status"], where: { AND: [apptScope(user), { startTime: { gte: since, lte: new Date() } }] }, _count: true });
      const total = rows.reduce((s, r) => s + r._count, 0);
      const c = (s: string) => rows.find((r) => r.status === s)?._count ?? 0;
      const pct = (n: number) => (total ? Math.round((n / total) * 1000) / 10 : 0);
      return {
        data: { periodDays: input.days, total, completionRate: pct(c("COMPLETED")), cancellationRate: pct(c("CANCELLED")), noShowRate: pct(c("NO_SHOW")) },
        sources: [{ type: "appointments", description: `Appointments in the last ${input.days} days (direct aggregate)`, count: total, link: "/analytics" }],
      };
    },
  },
  {
    name: "get_revenue_summary",
    description: "Billing totals: billed, collected and outstanding.",
    mode: "read",
    roles: ["BILLING_OFFICER", "ADMIN"],
    input: z.object({}).strict(),
    async run() {
      const agg = await prisma.invoice.aggregate({ where: { status: { not: "VOID" } }, _sum: { total: true, amountPaid: true }, _count: true });
      const billed = Number(agg._sum.total ?? 0);
      const collected = Number(agg._sum.amountPaid ?? 0);
      return {
        data: { invoices: agg._count, billed, collected, outstanding: Math.round((billed - collected) * 100) / 100 },
        sources: [{ type: "invoices", description: "Non-void invoices", count: agg._count, link: "/billing" }],
      };
    },
  },
];

export const toolByName = (n: string) => TOOLS.find((t) => t.name === n);

/** Executes a tool after enforcing the allow-list, role permission and argument schema. */
export async function runTool(user: AuthUser, name: string, args: unknown = {}): Promise<ToolResult> {
  const tool = toolByName(name);
  if (!tool) throw new Error(`Tool not allowed: ${name}`);
  if (!tool.roles.includes(user.role)) throw Object.assign(new Error("forbidden"), { code: "TOOL_FORBIDDEN" });
  const parsed = tool.input.parse(args);
  return tool.run(user, parsed);
}

/** JSON Schema (draft-07) generated from the same zod schema that validates the call — they cannot drift apart. */
export function toolInputSchema(s: z.ZodTypeAny): Record<string, unknown> {
  const schema = zodToJsonSchema(s, { target: "jsonSchema7", $refStrategy: "none" }) as Record<string, unknown>;
  delete schema.$schema;
  return { type: "object", properties: {}, ...schema };
}

export function describeTools(role?: RoleName) {
  return TOOLS.filter((t) => !role || t.roles.includes(role)).map((t) => ({ name: t.name, description: t.description, mode: t.mode, roles: t.roles, inputSchema: toolInputSchema(t.input) }));
}
