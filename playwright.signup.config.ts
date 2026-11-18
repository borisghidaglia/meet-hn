import path from "node:path";

import { defineConfig, devices } from "@playwright/test";

// Real sign-ups, end to end, against a LOCAL DynamoDB only:
//   E2E_DYNAMODB_ENDPOINT=http://localhost:8799 E2E_DYNAMODB_TABLE=CityUserTable-local \
//     npx playwright test -c playwright.signup.config.ts
// The table must hold a copy of the site's data (pages for Paris, Barcelona,
// Shanghai). Each run adds test users to it. See app/_tests/signup-e2e.

const endpoint = process.env.E2E_DYNAMODB_ENDPOINT ?? "";
const table = process.env.E2E_DYNAMODB_TABLE ?? "";
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint) || !table.endsWith("-local") || /prod|analysis/i.test(table))
  throw new Error("Set E2E_DYNAMODB_ENDPOINT to a local DynamoDB (http://localhost:<port>) and E2E_DYNAMODB_TABLE to a local copy (<name>-local).");

const PORT = Number(process.env.E2E_PORT ?? 3200);
const hnDir = path.resolve("test-results/signup-e2e-hn");
// Its own build folder (next.config): a dev server already running in this
// checkout keeps its own, and its cache.
const DIST = ".next/e2e";

export default defineConfig({
  testDir: "./app/_tests/signup-e2e",
  fullyParallel: false,
  workers: 1, // the tests count rows in one shared table
  timeout: 90_000,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // A fresh data cache: entries cached from another copy of the table would
    // hide what is in it now.
    command: `rm -rf ${DIST}/dev/cache/fetch-cache && npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
    // Explicit values win over .env.local: the server can only reach the
    // local table, and has no real AWS or Telegram credentials.
    env: {
      LOCAL_ONLY: "1", // app/_db/Client.ts refuses anything but a local table
      DYNAMODB_ENDPOINT: endpoint,
      DYNAMODB_TABLE: table,
      AWS_ACCESS_KEY_ID: "local",
      AWS_SECRET_ACCESS_KEY: "local",
      TELEGRAM_BOT_TOKEN: "e2e",
      TELEGRAM_CHAT_ID: "e2e",
      TELEGRAM_FEEDBACK_CHAT_ID: "e2e",
      NEXT_DIST_DIR: DIST,
      E2E_HN_DIR: hnDir,
      NODE_OPTIONS: `--import ${path.resolve("app/_tests/signup-e2e/stubExternal.mjs")}`,
    },
  },
});
