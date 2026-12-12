import express, { Router } from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import pinoHttp from "pino-http";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { corsOptions } from "./config/cors";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { redisStatus } from "./lib/redis";
import { requestId } from "./middleware/requestId";
import { metricsMiddleware, renderMetrics } from "./lib/metrics";
import { authenticate, authorize } from "./middleware/auth";
import { errorHandler, notFound } from "./middleware/error";
import { openapi } from "./docs/openapi";
import { authRouter } from "./modules/auth/auth.routes";
import { patientsRouter } from "./modules/patients/patients.routes";
import { doctorsRouter } from "./modules/doctors/doctors.routes";
import { departmentsRouter } from "./modules/departments/departments.routes";
import { staffRouter } from "./modules/staff/staff.routes";
import { appointmentsRouter, waitlistRouter } from "./modules/appointments/appointments.routes";
import { encountersRouter } from "./modules/encounters/encounters.routes";
import { prescriptionsRouter, medicationsRouter } from "./modules/prescriptions/prescriptions.routes";
import { labOrdersRouter, labResultsRouter } from "./modules/laboratory/laboratory.routes";
import { invoicesRouter, paymentsRouter } from "./modules/billing/billing.routes";
import { consentRouter } from "./modules/consent/consent.routes";
import { auditRouter } from "./modules/audit/audit.routes";
import { fhirRouter } from "./modules/fhir/fhir.routes";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes";
import { analyticsRouter } from "./modules/analytics/analytics.routes";
import { notificationsRouter } from "./modules/notifications/notifications.routes";
import { aiRouter } from "./modules/ai/ai.routes";
import { agentRouter } from "./modules/agent/agent.routes";
import { knowledgeRouter } from "./modules/knowledge/knowledge.routes";

export function createApp() {
  const app = express();
  app.set("trust proxy", env.TRUST_PROXY); // number of reverse-proxy hops (rate limiting uses the real client IP)
  app.disable("x-powered-by");
  app.use(requestId);
  app.use(metricsMiddleware);
  app.use(helmet());
  app.use(cors(corsOptions(env.CORS_ORIGINS)));
  app.use(express.json({ limit: "200kb" }));
  if (env.NODE_ENV !== "test") app.use(pinoHttp({ logger, customProps: (_req, res) => ({ requestId: res.locals.requestId }) }));
  app.use(
    "/api",
    rateLimit({
      windowMs: 60_000,
      limit: env.RATE_LIMIT_MAX,
      standardHeaders: true,
      legacyHeaders: false,
      skip: () => env.NODE_ENV === "test",
      handler: (_req, res) => res.status(429).json({ success: false, error: { code: "RATE_LIMITED", message: "Too many requests" }, requestId: res.locals.requestId }),
    }),
  );

  app.get("/health", (_req, res) => res.json({ status: "ok", service: "medicore-backend", time: new Date().toISOString() }));
  app.get("/ready", async (_req, res) => {
    const redis = await redisStatus();
    try {
      await prisma.$queryRaw`SELECT 1`;
      // Redis is an optional cache: its absence degrades performance, not readiness.
      res.json({ status: "ready", database: "up", redis });
    } catch {
      res.status(503).json({ status: "not_ready", database: "down", redis });
    }
  });
  // Operational metrics (Prometheus text). Admin-only: route names and volumes are operational information.
  app.get("/api/v1/ops/metrics", authenticate, authorize("audit:read"), async (_req, res, next) => {
    try {
      const [pendingNotifications, failedNotifications] = await Promise.all([
        prisma.notification.count({ where: { status: "PENDING" } }),
        prisma.notification.count({ where: { status: "FAILED" } }),
      ]);
      res.type("text/plain; version=0.0.4").send(renderMetrics({ medicore_notifications_pending: pendingNotifications, medicore_notifications_failed: failedNotifications }));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/openapi.json", (_req, res) => res.json(openapi));
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openapi));

  const api = Router();
  api.use("/auth", authRouter);
  api.use("/knowledge", knowledgeRouter);
  api.use("/patients", patientsRouter);
  api.use("/doctors", doctorsRouter);
  api.use("/departments", departmentsRouter);
  api.use("/staff", staffRouter);
  api.use("/appointments", appointmentsRouter);
  api.use("/waitlist", waitlistRouter);
  api.use("/encounters", encountersRouter);
  api.use("/prescriptions", prescriptionsRouter);
  api.use("/medications", medicationsRouter);
  api.use("/lab-orders", labOrdersRouter);
  api.use("/lab-results", labResultsRouter);
  api.use("/invoices", invoicesRouter);
  api.use("/payments", paymentsRouter);
  api.use("/consents", consentRouter);
  api.use("/audit-logs", auditRouter);
  api.use("/fhir", fhirRouter);
  api.use("/dashboard", dashboardRouter);
  api.use("/analytics", analyticsRouter);
  api.use("/notifications", notificationsRouter);
  api.use("/ai", aiRouter);
  api.use("/agent", agentRouter);

  // /api/v1 is the versioned base path; /api is kept as an alias for the assessment's documented endpoints.
  app.use("/api/v1", api);
  app.use("/api", api);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
