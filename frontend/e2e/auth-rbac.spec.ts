import { expect, test } from "@playwright/test";
import { login, nav } from "./helpers";

test.describe("authentication and role-based navigation", () => {
  test("rejects a wrong password without revealing which field was wrong", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("admin@medicore.test");
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Invalid email or password")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  const MATRIX = [
    { who: "admin", sees: ["Audit Logs", "Patients", "Knowledge Base"], hidden: ["Encounters"] },
    { who: "doctor", sees: ["Encounters", "Prescriptions", "Laboratory"], hidden: ["Audit Logs", "Billing"] },
    { who: "billing", sees: ["Billing"], hidden: ["Encounters", "Audit Logs", "Laboratory"] },
    { who: "patient", sees: ["Appointments", "Billing", "Knowledge Base"], hidden: ["Patients", "Audit Logs", "Analytics"] },
  ] as const;
  for (const row of MATRIX) {
    test(`${row.who} sees only permitted sections`, async ({ page }) => {
      await login(page, row.who);
      for (const s of row.sees) await expect(nav(page).getByRole("link", { name: s })).toBeVisible();
      for (const s of row.hidden) await expect(nav(page).getByRole("link", { name: s })).toHaveCount(0);
    });
  }

  test("a patient opening an admin URL directly is refused by the API", async ({ page }) => {
    await login(page, "patient");
    await page.goto("/audit-logs");
    await expect(page.getByText(/permission|forbidden|not allowed/i).first()).toBeVisible();
  });

  test("sign-out revokes the session server-side", async ({ page }) => {
    await login(page, "nurse");
    const token = await page.evaluate(() => localStorage.getItem("medicore.token"));
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect.poll(async () => (await page.request.get("http://localhost:4100/api/v1/auth/me", { headers: { authorization: `Bearer ${token}` } })).status()).toBe(401);
  });
});
