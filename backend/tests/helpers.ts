import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { zonedToUtc } from "../src/utils/time";

export const app = createApp();
export const api = () => request(app);
export const PASSWORD = "Password123!";
export const EMAIL = {
  admin: "admin@medicore.test",
  reception: "reception@medicore.test",
  doctor: "dr.sharma@medicore.test",
  doctor2: "dr.iyer@medicore.test",
  nurse: "nurse@medicore.test",
  lab: "lab@medicore.test",
  billing: "billing@medicore.test",
  patient: "patient@medicore.test",
  patient2: "patient2@medicore.test",
};

const cache = new Map<string, string>();
export async function token(who: keyof typeof EMAIL) {
  if (cache.has(who)) return cache.get(who)!;
  const r = await api().post("/api/v1/auth/login").send({ email: EMAIL[who], password: PASSWORD });
  if (r.status !== 200) throw new Error(`login failed for ${who}: ${r.status}`);
  cache.set(who, r.body.data.token);
  return r.body.data.token as string;
}
export const auth = async (who: keyof typeof EMAIL) => ({ Authorization: `Bearer ${await token(who)}` });

import { existsSync, readFileSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
const CURSOR_FILE = path.join(os.tmpdir(), `medicore-test-cursor-${process.env.TEST_RUN_ID ?? "x"}`);
// Shared across test files (they run sequentially) so each booking uses a fresh day.
function nextDay() {
  const n = existsSync(CURSOR_FILE) ? Number(readFileSync(CURSOR_FILE, "utf8")) : 60;
  writeFileSync(CURSOR_FILE, String(n + 1));
  return n;
}
/** A unique future weekday (Mon–Fri) in the doctor's local time zone, well beyond seeded data. */
export function futureSlot(localMinutes = 600, tz = "Asia/Kolkata") {
  for (;;) {
    const d = new Date(Date.now() + nextDay() * 86400000);
    const dateStr = d.toISOString().slice(0, 10);
    const noon = zonedToUtc(dateStr, 720, tz);
    const wd = new Date(noon.getTime() + 5.5 * 3600000).getUTCDay();
    if (wd >= 1 && wd <= 5) return { dateStr, start: zonedToUtc(dateStr, localMinutes, tz) };
  }
}

export async function ids() {
  const [sharma, iyer, patient, patient2, noConsent] = await Promise.all([
    prisma.doctor.findFirstOrThrow({ where: { user: { email: EMAIL.doctor } } }),
    prisma.doctor.findFirstOrThrow({ where: { user: { email: EMAIL.doctor2 } } }),
    prisma.patient.findFirstOrThrow({ where: { email: EMAIL.patient } }),
    prisma.patient.findFirstOrThrow({ where: { email: EMAIL.patient2 } }),
    prisma.patient.findFirstOrThrow({ where: { consents: { none: {} } } }),
  ]);
  return { sharma, iyer, patient, patient2, noConsent };
}
export { prisma };
