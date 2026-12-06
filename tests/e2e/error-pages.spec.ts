import { expect, test } from "@playwright/test";
import { safeReturnPath } from "../../src/lib/auth/safe-return-path";

test("unknown routes show the branded not found page", async ({ page }) => {
  const response = await page.goto("/this-route-does-not-exist");

  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "We couldn’t find that page" })).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Explore events", exact: true })).toHaveAttribute("href", "/events");
});

test("forbidden page gives signed-in users a safe way back", async ({ page }) => {
  await page.goto("/forbidden");

  await expect(page.getByRole("heading", { name: "You don’t have access" })).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Explore events", exact: true })).toHaveAttribute("href", "/events");
});

test("signed-out ticket access keeps the original path in the sign-in redirect", async ({ page }) => {
  await page.goto("/tickets/example-ticket");

  await expect(page).toHaveURL(/\/sign-in\?/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/tickets/example-ticket");
});

test("API requests keep their JSON authentication response", async ({ request }) => {
  const response = await request.get("/api/events/example-event/register");

  expect(response.status()).toBe(401);
  expect(await response.json()).toEqual({ error: "Sign in to check registration availability." });
});

test("unauthenticated Stripe webhook POST stays a JSON response", async ({ request }) => {
  const response = await request.post("/api/stripe/webhook", { data: "{}" });

  expect(response.status()).toBe(503);
  expect(response.headers()["content-type"]).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Stripe webhook signing secret is not configured." });
});

test("unauthenticated check-in POST stays a JSON response", async ({ request }) => {
  const response = await request.post("/api/events/example-event/check-in", { data: {} });

  expect(response.status()).toBe(401);
  expect(response.headers()["content-type"]).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Sign in with an event admin account to check in tickets." });
});

test("sign-in return paths reject external, protocol-relative, and looping targets", () => {
  expect(safeReturnPath("/tickets/example")).toBe("/tickets/example");
  expect(safeReturnPath("//evil.com")).toBe("/");
  expect(safeReturnPath("https://evil.com")).toBe("/");
  expect(safeReturnPath("/\\evil.com")).toBe("/");
  expect(safeReturnPath("/%2F%2Fevil.com")).toBe("/");
  expect(safeReturnPath("/sign-in?next=/admin")).toBe("/");
  expect(safeReturnPath("/sign-in%2F?next=/admin")).toBe("/");
});
