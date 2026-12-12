import type { Request, Response, NextFunction, RequestHandler } from "express";
import { z } from "zod";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
  static badRequest(msg: string, details?: unknown) {
    return new ApiError(400, "BAD_REQUEST", msg, details);
  }
  static unauthorized(msg = "Authentication required") {
    return new ApiError(401, "UNAUTHORIZED", msg);
  }
  static forbidden(msg = "You do not have permission to perform this action") {
    return new ApiError(403, "FORBIDDEN", msg);
  }
  static notFound(entity = "Resource") {
    return new ApiError(404, "NOT_FOUND", `${entity} not found`);
  }
  static conflict(msg: string, details?: unknown) {
    return new ApiError(409, "CONFLICT", msg, details);
  }
}

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    fn(req, res, next).catch(next);

export function ok(res: Response, data: unknown, status = 200, meta?: Record<string, unknown>) {
  return res.status(status).json({ success: true, data, ...(meta ? { meta } : {}), requestId: res.locals.requestId });
}

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export function pageArgs(q: { page: number; pageSize: number }) {
  return { skip: (q.page - 1) * q.pageSize, take: q.pageSize };
}

export function pageMeta(q: { page: number; pageSize: number }, total: number) {
  return { page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) };
}

export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ApiError(400, "VALIDATION_ERROR", "Invalid request data", r.error.flatten());
  return r.data;
}

export const uuid = z.string().uuid();
export function idParam(req: Request, name = "id"): string {
  const r = uuid.safeParse(req.params[name]);
  if (!r.success) throw new ApiError(400, "VALIDATION_ERROR", `Invalid ${name}`);
  return r.data;
}

export function money(n: unknown): number {
  return Math.round(Number(n) * 100) / 100;
}
