import { defineConfig } from "@playwright/test";

const port = process.env.TEST_TOURNAMENT_PORT ?? "15302";
const server = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  reporter: "dot",
  testMatch: process.env.TEST_TOURNAMENT_OFFLINE === "1" ? "**/tournament.offline.spec.ts" : "**/tournament.private.spec.ts",
  workers: 1,
  outputDir: "test-results/tournois-prives",
  use: { baseURL: server, channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge", trace: "retain-on-failure" },
  webServer: {
    command: `"${process.execPath}" e2e/tournamentServer.cjs`,
    url: `${server}/healthz`,
    env: { HOST: "127.0.0.1", PORT: port, CLIENT_ORIGINS: server, SERVE_CLIENT: "1" },
  },
});
