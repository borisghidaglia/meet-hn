import { defineConfig, devices } from "@playwright/test";

// Browser tests of the site's UI. They only load pages (nothing is signed up),
// so they can run against any copy of the site, the live one included:
//   PLAYWRIGHT_BASE_URL=https://meet.hn npx playwright test
export default defineConfig({
  testDir: "./app/_tests/playwright",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: { baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
