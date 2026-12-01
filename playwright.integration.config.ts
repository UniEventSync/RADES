import { config as loadEnv } from "dotenv";
import { defineConfig, devices } from "@playwright/test";

loadEnv({ path: ".env.local" });
process.env.RADES_E2E_INTEGRATION = "1";

const required = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SECRET_KEY",
  "EMAIL_TEST_RECIPIENT",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  throw new Error(`Integration tests need these .env.local settings: ${missing.join(", ")}`);
}
if (process.env.RADES_E2E_REMOTE_TEST_CONFIRM !== "YES") {
  throw new Error("Set RADES_E2E_REMOTE_TEST_CONFIRM=YES only after confirming .env.local points to a dedicated nonproduction test project.");
}
if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) {
  throw new Error("Integration tests require a Stripe test-mode secret key (sk_test_).");
}
if (!process.env.STRIPE_WEBHOOK_SECRET?.startsWith("whsec_")) {
  throw new Error("Integration tests require a Stripe test webhook signing secret (whsec_).");
}
if (!process.env.EMAIL_TEST_RECIPIENT?.trim()) {
  throw new Error("Set EMAIL_TEST_RECIPIENT to a dedicated test inbox. QA emails will be redirected there.");
}

const appUrl = "http://127.0.0.1:4174";
const testEnvironment = {
  APP_URL: appUrl,
  NEXT_DIST_DIR: ".next-playwright-integration",
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL!,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY!,
  EMAIL_TEST_RECIPIENT: process.env.EMAIL_TEST_RECIPIENT!,
  EMAIL_PROVIDER: "smtp",
  EMAIL_FROM: "RADES QA <qa@localhost>",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: "2525",
  SMTP_USER: "rades-qa",
  SMTP_PASSWORD: "rades-qa-local-only",
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY!,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET!,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "",
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "",
  RADES_E2E_INTEGRATION: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};

export default defineConfig({
  outputDir: "test-results-integration",
  testDir: "./tests/e2e",
  testMatch: "**/*.integration.spec.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 900_000,
  expect: { timeout: 30_000 },
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: appUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      args: ["--use-fake-ui-for-media-stream"],
    },
  },
  webServer: [
    {
      command: "node scripts/playwright-smtp-sink.mjs",
      url: "http://127.0.0.1:2526/health",
      timeout: 15_000,
      reuseExistingServer: false,
    },
    {
      command: "npm run dev -- --hostname 127.0.0.1 --port 4174",
      url: appUrl,
      timeout: 120_000,
      reuseExistingServer: false,
      env: testEnvironment,
    },
  ],
});
