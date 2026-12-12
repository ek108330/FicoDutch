import { defineConfig } from "@playwright/test";

const server = "http://127.0.0.1:15302";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/tournament.private.spec.ts",
  workers: 1,
  outputDir: "test-results/tournois-prives",
  use: { baseURL: server, channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge", trace: "retain-on-failure" },
  webServer: {
    command: `"${process.execPath}" e2e/tournamentServer.cjs`,
    url: `${server}/healthz`,
    env: { HOST: "127.0.0.1", PORT: "15302", CLIENT_ORIGINS: server, SERVE_CLIENT: "1" },
  },
});
