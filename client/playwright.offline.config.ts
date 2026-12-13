import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

const servers = config.webServer;
if (!Array.isArray(servers)) throw new Error("Serveurs de test manquants.");
const serverPort = process.env.FICODUTCH_OFFLINE_TEST_PORT ?? "15304";
const clientPort = process.env.FICODUTCH_OFFLINE_CLIENT_PORT ?? "15177";
const serverUrl = `http://127.0.0.1:${serverPort}`;
const clientUrl = `http://127.0.0.1:${clientPort}`;

export default defineConfig({
  ...config,
  testIgnore: [],
  testMatch: "**/offline-hub.spec.ts",
  workers: 1,
  use: { ...config.use, baseURL: clientUrl },
  outputDir: "test-results/hubs-hors-ligne",
  webServer: [
    { ...servers[0], url: `${serverUrl}/healthz`,
      env: { ...servers[0].env, PORT: serverPort, CLIENT_ORIGINS: clientUrl, FICODUTCH_SERVER_HUB_GAMEPLAY: "1" } },
    { ...servers[1], url: clientUrl, command: servers[1].command.replace("--port 15173", `--port ${clientPort}`),
      env: { ...servers[1].env, VITE_SERVER_URL: serverUrl, VITE_LEGACY_HUB_GAMEPLAY: "0" } },
  ],
});
