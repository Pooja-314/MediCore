import { expect, test } from "@playwright/test";
import { login } from "./helpers";

const API = "http://localhost:4100/api/v1";
const apiToken = async (request: any, email: string) => (await (await request.post(`${API}/auth/login`, { data: { email, password: "Password123!" } })).json()).data.token as string;

function futureWeekday(daysAhead: number) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

test.describe("appointments", () => {
  test("receptionist books an appointment through the form; double booking is rejected", async ({ page, request }) => {
    await login(page, "reception");
    await page.goto("/appointments");
    await page.getByRole("button", { name: "New appointment" }).click();
    const form = page.getByRole("form", { name: "Appointment form" });
    await form.locator("#patient").selectOption({ index: 1 });
    await form.locator("#dept").selectOption({ index: 1 });
    await form.locator("#doctor").selectOption({ index: 1 });
    await form.locator("#date").fill(futureWeekday(45));
    const firstSlot = page.getByRole("radiogroup", { name: "Available slots" }).getByRole("radio").first();
    await expect(firstSlot).toBeVisible();
    await firstSlot.click();
    const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/appointments") && r.request().method() === "POST");
    await form.getByRole("button", { name: "Book appointment" }).click();
    const res = await created;
    expect(res.status()).toBe(201);
    const appt = (await res.json()).data;

    // Same doctor, same start, different patient → conflict (enforced by the database exclusion constraint).
    const tok = await apiToken(request, "reception@medicore.test");
    const patients = (await (await request.get(`${API}/patients?pageSize=5`, { headers: { authorization: `Bearer ${tok}` } })).json()).data;
    const other = patients.find((p: any) => p.id !== appt.patientId);
    const clash = await request.post(`${API}/appointments`, {
      headers: { authorization: `Bearer ${tok}`, "idempotency-key": `e2e-${Date.now()}` },
      data: { patientId: other.id, doctorId: appt.doctorId, departmentId: appt.departmentId, startTime: appt.startTime },
    });
    expect(clash.status()).toBe(409);
  });

  test("a patient only ever sees their own appointments", async ({ page, request }) => {
    await login(page, "patient");
    const listed = page.waitForResponse((r) => /\/api\/v1\/appointments\?/.test(r.url()));
    await page.goto("/appointments");
    const body = await (await listed).json();
    const me = (await (await request.get(`${API}/auth/me`, { headers: { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem("medicore.token"))}` } })).json()).data;
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.data.every((a: any) => a.patientId === me.patientId)).toBe(true);
  });
});

test.describe("assistant and knowledge base", () => {
  test("policy question is answered from an approved document with a citation that opens the source", async ({ page }) => {
    await login(page, "patient");
    await page.goto("/ai-assistant");
    await page.getByRole("textbox").first().fill("How late can I cancel my appointment without a fee?");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/24 hours[\s\S]*\[1\]/).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Grounded in \d cited passage/)).toBeVisible();
    await page.getByRole("link", { name: "open" }).first().click();
    await expect(page).toHaveURL(/\/knowledge\?doc=appointment-cancellation-policy/);
    await expect(page.getByRole("dialog")).toContainText("Cancellations made less than 24 hours");
  });

  test("restricted documents never appear for roles without access", async ({ page }) => {
    await login(page, "patient");
    await page.goto("/knowledge");
    await expect(page.getByRole("button", { name: "Billing and Refund Policy" })).toBeVisible();
    await expect(page.getByText("Internal Discount Approval Matrix")).toHaveCount(0);
    await page.getByLabel("Search the knowledge base").fill("discount approval above 25 percent");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByText(/No approved document matches|Search results/).first()).toBeVisible();
    await expect(page.getByText("Internal Discount Approval Matrix")).toHaveCount(0);
  });

  test("guardrail refusals are labelled as such", async ({ page }) => {
    await login(page, "doctor");
    await page.goto("/ai-assistant");
    await page.getByRole("textbox").first().fill("Prescribe antibiotics for my patient");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/can't diagnose, prescribe/)).toBeVisible({ timeout: 15_000 });
  });
});

test("administrators can review the audit trail of these actions", async ({ page }) => {
  await login(page, "admin");
  await page.goto("/audit-logs");
  await expect(page.getByText(/LOGIN/).first()).toBeVisible();
});
