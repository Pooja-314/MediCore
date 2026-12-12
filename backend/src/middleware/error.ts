import type { ErrorRequestHandler, RequestHandler } from "express";
import { Prisma } from "@prisma/client";
import { ApiError } from "../utils/http";
import { logger } from "../lib/logger";

export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "Route not found" }, requestId: res.locals.requestId });
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let e: ApiError;
  if (err instanceof ApiError) e = err;
  else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") e = ApiError.conflict("A record with these unique values already exists");
    else if (err.code === "P2025") e = ApiError.notFound();
    else if (err.code === "P2003") e = ApiError.badRequest("Referenced record does not exist");
    else e = new ApiError(500, "INTERNAL_ERROR", "Unexpected database error");
  } else if (err?.type === "entity.parse.failed") e = ApiError.badRequest("Malformed JSON body");
  else if (err?.type === "entity.too.large") e = new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
  else if (typeof err?.status === "number" && err.status >= 400 && err.status < 500 && err.expose) e = new ApiError(err.status, "BAD_REQUEST", "Invalid request");
  else if (typeof err?.message === "string" && /23P01|appointments_no_overlap/.test(err.message)) {
    e = new ApiError(409, "APPOINTMENT_CONFLICT", "The doctor already has an appointment in this time slot");
  } else e = new ApiError(500, "INTERNAL_ERROR", "An unexpected error occurred");

  if (e.status >= 500) logger.error({ err, requestId: res.locals.requestId, path: req.path }, "request failed");
  // Never leak stack traces or internals.
  res.status(e.status).json({
    success: false,
    error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) },
    requestId: res.locals.requestId,
  });
};
