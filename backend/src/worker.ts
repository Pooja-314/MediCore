import { writeFileSync } from "fs";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { processNotifications } from "./modules/notifications/notifications.service";

/** Standalone background worker: delivers queued notifications with bounded retries. */
let running = true;
export const HEARTBEAT = process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/medicore-worker-heartbeat";
async function loop() {
  while (running) {
    try {
      const r = await processNotifications();
      if (r.processed) logger.info(r, "notification batch processed");
      writeFileSync(HEARTBEAT, String(Date.now())); // container health check reads this
    } catch (e) {
      logger.error({ err: e }, "worker iteration failed");
    }
    await new Promise((res) => setTimeout(res, 10_000));
  }
  await prisma.$disconnect();
}
process.on("SIGTERM", () => (running = false));
process.on("SIGINT", () => (running = false));
logger.info("MediCore worker started");
loop();
