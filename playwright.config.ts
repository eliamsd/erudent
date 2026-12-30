import { defineConfig, devices } from "@playwright/test";
import { assertLocalSupabaseUrl } from "./e2e/local-guard";

// Refuse to run against anything but a local Supabase. Unset env is fine (specs skip).
if (process.env.NEXT_PUBLIC_SUPABASE_URL) assertLocalSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);

const baseURL = "http://127.0.0.1:3000";

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/output/test-results",
  reporter: [["list"], ["html", { outputFolder: "e2e/output/report", open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 } } },
  ],
  // next dev reads NEXT_PUBLIC_* at runtime and enables /dev-login.
  webServer: {
    command: "npm run dev",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
