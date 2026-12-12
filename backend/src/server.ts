import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { processNotifications } from "./modules/notifications/notifications.service";

const app = createApp();
const server = app.listen(env.PORT, () => logger.info(`MediCore API listening on :${env.PORT}`));

// Lightweight in-process job runner (a dedicated worker process is also available: dist/worker.js).
let timer: NodeJS.Timeout | undefined;
if (env.NOTIFICATION_WORKER_INLINE) {
  timer = setInterval(() => processNotifications().catch((e) => logger.error({ err: e }, "notification job failed")), 15_000);
}

function shutdown(signal: string) {
  logger.info({ signal }, "shutting down gracefully");
  if (timer) clearInterval(timer);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
