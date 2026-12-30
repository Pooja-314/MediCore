import type { Request } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { ApiError, parse } from "../../utils/http";
import { audit } from "../audit/audit.service";

const body = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,8}$/, "Code must be 2-8 letters"),
  description: z.string().max(500).optional(),
  location: z.string().max(100).optional(),
});

export async function listDepartments() {
  const items = await prisma.department.findMany({
    orderBy: { name: "asc" },
    include: { _count: { select: { doctors: true, staff: true, appointments: true } } },
  });
  return items;
}

export async function createDepartment(req: Request) {
  const d = await prisma.department.create({ data: parse(body, req.body) });
  await audit(req, { action: "DEPARTMENT_CREATED", entityType: "Department", entityId: d.id });
  return d;
}

export async function updateDepartment(req: Request, id: string) {
  if (!(await prisma.department.findUnique({ where: { id } }))) throw ApiError.notFound("Department");
  const d = await prisma.department.update({ where: { id }, data: parse(body.partial(), req.body) });
  await audit(req, { action: "DEPARTMENT_UPDATED", entityType: "Department", entityId: id });
  return d;
}
