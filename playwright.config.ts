import { defineConfig } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 1420);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("E2E_PORT must be an integer from 1 to 65535.");
const origin = `http://127.0.0.1:${port}`;
const runDirectory = port === 1420 ? ".work/e2e" : `.work/e2e/port-${port}`;
const preview = process.env.E2E_PREVIEW === "1";
const addressOptions = `--host 127.0.0.1 --port ${port} --strictPort`;
const previewDirectory = `${runDirectory}/preview-dist`;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  outputDir: `${runDirectory}/test-results`,
  reporter: [["list"], ["html", { outputFolder: `${runDirectory}/report`, open: "never" }]],
  use: {
    baseURL: origin,
    channel: "chrome",
    headless: true,
    viewport: { width: 1440, height: 1000 },
    locale: "zh-CN",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: preview
      ? `npm run build -- --outDir ${previewDirectory} && npx vite preview ${addressOptions} --outDir ${previewDirectory}`
      : `npm run dev -- ${addressOptions}`,
    env: { ACGN_E2E_VITE_CACHE: `${runDirectory}/vite-cache` },
    url: origin,
    timeout: 60_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
  },
});
