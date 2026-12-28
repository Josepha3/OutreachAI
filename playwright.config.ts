import { defineConfig } from "@playwright/test";

try {
  process.loadEnvFile(".env");
} catch {
  // CI sets the variables itself.
}

/** Its own database, erased on every run. Demo mode: no Google, no model, no real email. */
function databaseUrl() {
  const base = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error("Set TEST_DATABASE_URL, or copy .env.example to .env");
  const url = new URL(base);
  url.pathname = "/outreachai_e2e_demo";
  return url.toString();
}

const port = 4199;

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  webServer: {
    command: "npm run build && npm run demo:setup -w server && npm run start -w server",
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      DEMO_MODE: "1",
      DEMO_AI: "sample",
      DEMO_DATABASE_URL: databaseUrl(),
      STATIC_DIR: "../client/dist",
      PORT: String(port),
    },
  },
});
