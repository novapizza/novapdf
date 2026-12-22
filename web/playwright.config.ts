import { defineConfig, devices } from "@playwright/test";

// E2E for the web version: the built site (web/dist) in Chromium, with the PDF engine
// running as WebAssembly in the page's worker. Run with `npm run test:web`, which
// builds the engine and the site first.
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: ".out/report" }]],
  outputDir: ".out/results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:1431",
    viewport: { width: 1400, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run web:preview -- --port 1431 --strictPort",
    url: "http://localhost:1431",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
