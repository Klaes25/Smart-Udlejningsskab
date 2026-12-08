import { defineConfig, devices } from "@playwright/test";

// Kør kun via scripts/e2e.sh. Scriptet starter en tom, midlertidig PostgreSQL og sætter
// testidentiteter og secrets, så testene aldrig rammer en database med driftsdata.
if (process.env.E2E_ISOLATED !== "1") {
  throw new Error("Playwright-testene skal køres med scripts/e2e.sh mod en isoleret testdatabase");
}

const port = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  // Login er begrænset til 5 forsøg i minuttet. Testene kører derfor efter hinanden og uden genforsøg.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    locale: "da-DK",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH } } },
  ],
  webServer: {
    command: `npx next start -H 127.0.0.1 -p ${port}`,
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { BETTER_AUTH_URL: baseURL, NEXT_TELEMETRY_DISABLED: "1" },
  },
});
