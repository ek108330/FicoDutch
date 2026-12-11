import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { io } from "socket.io-client";

const client = fileURLToPath(new URL("../", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const [label = "apres", output = resolve(client, "test-results/mesures-sauvegardes"), reference] = process.argv.slice(2);
const api = "http://127.0.0.1:15533";
const web = "http://127.0.0.1:15534";
const revision = "p2-sauvegardes";
process.env.VITE_SERVER_URL = api;
process.env.FICODUTCH_BUILD_REVISION = revision;
const { createServer } = await import("vite");
const vite = await createServer({
  root: client, define: { "import.meta.env.VITE_SERVER_URL": JSON.stringify(api) },
  server: { host: "127.0.0.1", port: 15534, strictPort: true },
  plugins: [{
    name: "backup-benchmark-pages",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?")[0];
        if (path !== "/__backup_root" && path !== "/__backup_frame") return next();
        const body = path === "/__backup_root" ? "" :
          '<main id="bench"></main><script type="module" src="/scripts/backupBenchClient.tsx"></script>';
        void server.transformIndexHtml(path, `<html><head></head><body>${body}</body></html>`).then((html) => {
          response.setHeader("Content-Type", "text/html");
          response.end(html);
        }, next);
      });
    },
  }, {
    name: "reference-host-transfer",
    enforce: "pre",
    load(id) {
      if (reference && id.endsWith("/src/network/useHostTransfer.ts")) {
        return execFileSync("git", ["show", reference + ":client/src/network/useHostTransfer.ts"], { cwd: root, encoding: "utf8" });
      }
    },
  }],
});
const serverArgs = reference ? ["-e", `
  const {createRequire} = require("node:module");
  const {execFileSync} = require("node:child_process");
  const {resolve,dirname} = require("node:path");
  const entry = resolve("server/index.js");
  const source = execFileSync("git", ["show", process.argv[1] + ":server/index.js"], {encoding:"utf8"});
  new Function("require", "__filename", "__dirname", source)(createRequire(entry), entry, dirname(entry));
`, reference] : ["server/index.js"];
const node = spawn(process.execPath, serverArgs, {
  cwd: root, stdio: ["ignore", "pipe", "inherit"], windowsHide: true,
  env: { ...process.env, HOST: "127.0.0.1", PORT: "15533", SERVE_CLIENT: "0", CLIENT_ORIGINS: web,
    DATABASE_URL: "", FICODUTCH_LOCAL_DB: "", FICODUTCH_METRICS_INTERVAL_SECONDS: "0" },
});
const lines = createInterface({ input: node.stdout });
const sockets = [];
let browser;

async function openFrame(page, id, params) {
  const token = randomBytes(32).toString("hex");
  const response = await fetch(api + "/api/guest", {
    method: "POST", headers: { Origin: web, "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  await page.evaluate(({ id, params }) => {
    const frame = document.createElement("iframe");
    frame.name = id;
    frame.src = "/__backup_frame?" + new URLSearchParams(params);
    document.body.append(frame);
  }, { id, params: { ...params, guest: token } });
  await expect.poll(() => !!page.frame(id), { timeout: 8000 }).toBe(true);
  const frame = page.frame(id);
  await frame.waitForFunction(() => window.backupBench, null, { timeout: 20000 });
  return frame;
}

try {
  const started = (async () => {
    for await (const line of lines) if (line.startsWith("FicoDutch Server démarré")) return;
    throw Error("Le serveur de test ne démarre pas.");
  })();
  await Promise.all([vite.listen(), started]);
  // Continue consuming server logs while all the connections are active.
  node.stdout.resume();
  const idle = Array.from({ length: 70 }, () => {
    const socket = io(api, { autoConnect: false, transports: ["websocket"], auth: { buildRevision: revision }, reconnection: false });
    sockets.push(socket);
    const connected = once(socket, "connect");
    socket.connect();
    return connected;
  });
  await Promise.race([Promise.all(idle), wait(15000).then(() => { if (sockets.some((socket) => !socket.connected)) throw Error("Attente des 70 connexions"); })]);
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge" });
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  page.on("console", (message) => { if (message.type() === "error") console.error(message.text()); });
  await page.goto(web + "/__backup_root");
  const hosts = await Promise.all(Array.from({ length: 10 }, (_, n) => openFrame(page, `host-${n}`, { host: "1" })));
  const ids = await Promise.all(hosts.map((frame) => frame.evaluate(() => window.backupBench.hubId)));
  const guests = [];
  for (let seat = 0; seat < 2; seat++) {
    guests.push(...await Promise.all(ids.map((hub, n) =>
      openFrame(page, `guest-${n}-${seat}`, n < 5 ? { hub } : { hub, relay: "1" }))));
  }
  await Promise.all(hosts.map((frame) => frame.waitForFunction(() => window.backupBench.connections === 2, null, { timeout: 22000 })));
  assert.equal(guests.length + hosts.length + sockets.filter(({ connected }) => connected).length, 100);
  const startedGames = await Promise.all(hosts.map((frame) => frame.evaluate(() => window.backupBench.start())));
  assert.ok(startedGames.every(Boolean));
  await wait(1250);
  const frames = [...hosts, ...guests];
  await Promise.all(frames.map((frame) => frame.evaluate(() => window.backupBench.reset())));
  console.log(`${label} · 100 connexions, 10 tables actives, fenêtre de 22 secondes`);
  const start = performance.now();
  await wait(9000);
  for (let revision = 1; revision <= 3; revision++) {
    await Promise.all(hosts.map((frame) => frame.evaluate((value) => window.backupBench.change(value), revision)));
    await wait(1250);
  }
  await wait(9000);
  const samples = await Promise.all(frames.map((frame) => frame.evaluate(() => window.backupBench.counters())));
  const total = {};
  for (const sample of samples) {
    for (const [label, { messages, bytes }] of Object.entries(sample)) {
      const entry = total[label] ??= { messages: 0, bytes: 0 };
      entry.messages += messages;
      entry.bytes += bytes;
    }
  }
  const result = { label, sockets: 100, hubs: 10, directHubs: 5, relayedHubs: 5, elapsedMs: performance.now() - start, total };
  console.log(JSON.stringify(result, null, 2));
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, label + ".json"), JSON.stringify(result, null, 2) + "\n");
} finally {
  if (browser) await browser.close();
  sockets.forEach((socket) => socket.disconnect());
  if (node.exitCode === null && node.signalCode === null) {
    const close = once(node, "close");
    node.kill();
    await close;
  }
  lines.close();
  await vite.close();
}
