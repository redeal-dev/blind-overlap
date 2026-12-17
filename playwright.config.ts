import { defineConfig, devices } from "@playwright/test";

const REDEAL_BIN = process.env.REDEAL_SERVER_BIN ?? "server";
const E2E_DB = process.env.E2E_DB_PATH ?? "/tmp/blind-overlap-e2e.db";
const REDEAL_PORT = Number(process.env.E2E_REDEAL_PORT ?? "18080");
const APP_PORT = Number(process.env.E2E_APP_PORT ?? "4173");
const REDEAL_URL = `http://127.0.0.1:${REDEAL_PORT}`;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: APP_URL,
    trace: "retain-on-failure",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } },
    },
  ],
  webServer: [
    {
      command: `rm -f ${E2E_DB} ${E2E_DB}-wal ${E2E_DB}-shm; exec "${REDEAL_BIN}" --dev-insecure-signer --db ${E2E_DB} --bind 127.0.0.1:${REDEAL_PORT}`,
      url: `${REDEAL_URL}/v1/status`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        REDEAL_DEV_SEED_HEX: "1111111111111111111111111111111111111111111111111111111111111111",
      },
    },
    {
      command: "bash scripts/e2e-app.sh",
      url: `${APP_URL}/`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...process.env,
        REDEAL_E2E_URL: REDEAL_URL,
        REDEAL_E2E_UPSTREAM: REDEAL_URL,
        E2E_DB_PATH: E2E_DB,
        E2E_REDEAL_PORT: String(REDEAL_PORT),
        E2E_APP_PORT: String(APP_PORT),
      },
    },
  ],
});
