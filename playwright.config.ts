import { defineConfig, devices } from "@playwright/test";

// test:cloud sets CLOUD_RUN; both scripts run inside firebase emulators:exec, which sets FIRESTORE_EMULATOR_HOST
const CLOUD_RUN = !!process.env.CLOUD_RUN;
// the cloud run always starts its own server on its own port, so it never tests a dev server left running from another checkout
const PORT = CLOUD_RUN ? 5183 : 5173;
// the rules tests wipe Firestore before every test, so they never share an emulator run with the cloud tests
const RULES_RUN = !!process.env.FIRESTORE_EMULATOR_HOST && !CLOUD_RUN;
// set by `npm run test:judge`, against the docker-compose judge (infra/docker-compose.yml)
const JUDGE_RUN = !!process.env.JUDGE_TESTS;

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "unit", testDir: "tests/unit", retries: 0 },
    ...(RULES_RUN ? [{ name: "rules", testDir: "tests/rules", retries: 0 }] : []),
    ...(JUDGE_RUN ? [{ name: "judge", testDir: "tests/judge", retries: 0, timeout: 120_000 }] : []),
    { name: "e2e", testDir: "tests/e2e", use: { ...devices["Desktop Chrome"] } },
    // the dev server talks to the Auth and Firestore emulators, so these only run under test:cloud
    ...(CLOUD_RUN ? [{ name: "cloud", testDir: "tests/cloud", use: { ...devices["Desktop Chrome"] } }] : []),
  ],
  webServer: RULES_RUN || JUDGE_RUN
    ? undefined
    : {
        command: `npm run dev -- --port ${PORT} --strictPort`,
        url: `http://localhost:${PORT}`,
        reuseExistingServer: !process.env.CI && !CLOUD_RUN,
      },
});
