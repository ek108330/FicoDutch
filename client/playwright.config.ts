import { defineConfig } from "@playwright/test";

const clientUrl = "http://127.0.0.1:15173";
const serverUrl = "http://127.0.0.1:15300";
const node = `"${process.execPath}"`;
const FICODUTCH_BUILD_REVISION = "abcdef0123456789abcdef0123456789abcdef01";

export default defineConfig({
  testDir: "./e2e",
  reporter: "dot",
  testIgnore: ["**/accounts.spec.ts", "**/evolutions.spec.ts", "**/tournament.private.spec.ts", "**/offline-hub.spec.ts"],
  workers: process.env.CI ? 2 : undefined,
  use: {
    baseURL: clientUrl,
    channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge",
    trace: "retain-on-failure",
    screenshot: "on",
  },
  webServer: [
    {
      command: `${node} ../server/index.js`,
      env: { HOST: "127.0.0.1", PORT: "15300", CLIENT_ORIGINS: clientUrl, FICODUTCH_BUILD_REVISION,
        FICODUTCH_SERVER_HUB_GAMEPLAY: process.env.FICODUTCH_SERVER_HUB_GAMEPLAY ?? "0" },
      url: `${serverUrl}/healthz`,
    },
    {
      command: `${node} node_modules/vite/bin/vite.js --host 127.0.0.1 --port 15173 --strictPort`,
      env: { VITE_SERVER_URL: serverUrl, FICODUTCH_BUILD_REVISION, VITE_LEGACY_HUB_GAMEPLAY: "1" },
      url: clientUrl,
    },
  ],
});
