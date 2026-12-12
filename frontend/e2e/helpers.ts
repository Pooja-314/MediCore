import { expect, type Page } from "@playwright/test";

export const USERS = {
  admin: "admin@medicore.test",
  reception: "reception@medicore.test",
  doctor: "dr.sharma@medicore.test",
  nurse: "nurse@medicore.test",
  lab: "lab@medicore.test",
  billing: "billing@medicore.test",
  patient: "patient@medicore.test",
  patient2: "patient2@medicore.test",
} as const;

export async function login(page: Page, who: keyof typeof USERS) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(USERS[who]);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
}

export const nav = (page: Page) => page.getByRole("navigation");
