import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [label = "apres", output = resolve(root, "client/test-results/mesures-chargement"), policy = "allowed"] = process.argv.slice(2);
const port = Number(process.env.NOK_LOADING_PORT ?? 15535);
const url = `http://127.0.0.1:${port}`;
const playerCount = 100;
const args = [
  `--autoplay-policy=${policy === "blocked" ? "user-gesture-required" : "no-user-gesture-required"}`,
  "--renderer-process-limit=16",
];
const server = spawn(process.execPath, ["server/index.js"], {
  cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SERVE_CLIENT: "1",
    CLIENT_ORIGINS: url, DATABASE_URL: "", FICODUTCH_LOCAL_DB: "memory://", FICODUTCH_DEMO: "0",
    FICODUTCH_METRICS_INTERVAL_SECONDS: "0" },
});
const lines = createInterface({ input: server.stdout });
let browser;
const clients = [];

function recordLoads() {
  sessionStorage.setItem("ficodutch-guest-mode", "1");
  localStorage.setItem("ficodutch-theme", "pokemon");
  // Use the same menu track for every session and every navigation.
  Math.random = () => 0.25;
  performance.setResourceTimingBufferSize(512);
  const log = console.log;
  console.log = function (...args) {
    if (args[0] === "FicoDutch connecté au serveur :") performance.mark("measure-socket");
    return log.apply(this, args);
  };
}

function snapshot(page) {
  return page.evaluate(() => performance.getEntriesByType("navigation").concat(performance.getEntriesByType("resource"))
    .filter(({ name }) => new URL(name).origin === location.origin)
    .map(({ name, transferSize, encodedBodySize, decodedBodySize, entryType }) => {
      const path = new URL(name).pathname;
      const type = entryType === "navigation" ? "html" : /\.(?:js|css)$/.test(path) ? "code" :
        /score-the-battle|\/(?:menu-|game-)/.test(path) ? "music" : path.startsWith("/audio/") ? "effects" :
          /\.(?:webp|png|svg|ico|jpe?g)$/.test(path) ? "images" : "other";
      return { path, type, transferSize, encodedBodySize, decodedBodySize };
    }));
}

function aggregate(samples) {
  const totals = {};
  const paths = {};
  for (const sample of samples) for (const request of sample) {
    const bucket = totals[request.type] ??= { entries: 0, requestsWithTransfer: 0, transferBytes: 0, encodedBytes: 0 };
    bucket.entries++;
    bucket.requestsWithTransfer += Number(request.transferSize > 0);
    bucket.transferBytes += request.transferSize;
    bucket.encodedBytes += request.encodedBodySize;
    const byPath = paths[request.path] ??= { entries: 0, transferBytes: 0 };
    byPath.entries++;
    byPath.transferBytes += request.transferSize;
  }
  return { players: samples.length, totals, paths };
}

async function home(page, reload) {
  if (reload) await page.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
  else await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(() => document.querySelector(".home-identity") && performance.getEntriesByName("measure-socket").length,
    null, { timeout: 90000 });
}

async function waitForServer() {
  const listening = once(lines, "line");
  const error = once(server, "exit").then(([code]) => { throw Error(`Serveur local arrêté (${code})`); });
  for (let attempt = 0; attempt < 100; attempt++) {
    await Promise.race([listening, error, wait(100)]);
    try { if ((await fetch(url + "/healthz")).ok) return; } catch {}
    await wait(100);
  }
  throw Error("Serveur local indisponible");
}

try {
  await waitForServer();
  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge", args, timeout: 60000 });
  for (let begin = 0; begin < playerCount; begin += 10) {
    await Promise.all(Array.from({ length: 10 }, async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
      await context.addInitScript(recordLoads);
      clients.push(await context.newPage());
    }));
  }
  assert.equal(clients.length, playerCount);
  const phases = {};
  for (const phase of ["cold", "warm"]) {
    console.log(`${label} · ${policy} · ${phase} · ${clients.length} sessions`);
    const started = performance.now();
    await Promise.all(clients.map((page) => home(page, phase === "warm")));
    const allReadyMs = performance.now() - started;
    await wait(1800);
    const entry = aggregate(await Promise.all(clients.map(snapshot)));
    await Promise.all(clients.map((page) => page.getByRole("button", { name: "Paramètres du jeu" }).click({ timeout: 30000 })));
    await wait(1800);
    const interacted = aggregate(await Promise.all(clients.map(snapshot)));
    await clients[0].screenshot({ path: resolve(output, `${label}-${policy}-${phase}.png`), scale: "css" });
    phases[phase] = { allReadyMs, entry, interacted };
  }
  const [sample, ...others] = clients;
  await Promise.all(others.map((page) => page.context().close()));
  await sample.getByRole("button", { name: "Fermer les paramètres" }).click();
  const before = await snapshot(sample);
  await sample.getByRole("button", { name: /Didacticiel/ }).click();
  await expect(sample.getByRole("heading", { name: /Didacticiel/ })).toBeVisible();
  await sample.screenshot({ path: resolve(output, `${label}-${policy}-didacticiel.png`), scale: "css" });
  const tutorial = (await snapshot(sample)).slice(before.length);
  await sample.goBack();
  await sample.getByRole("button", { name: "Classement", exact: true }).click();
  await expect(sample.getByRole("heading", { name: "Classement", exact: true })).toBeVisible();
  await sample.screenshot({ path: resolve(output, `${label}-${policy}-classement.png`), scale: "css" });
  const directory = (await snapshot(sample)).slice(before.length + tutorial.length);
  const result = { label, policy, players: clients.length, phases, routes: { tutorial, directory } };
  await writeFile(resolve(output, `${label}-${policy}.json`), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(Object.fromEntries(Object.entries(phases).map(([key, { entry, interacted }]) =>
    [key, { entry: entry.totals, interacted: interacted.totals }]))));
} finally {
  if (browser) await browser.close();
  if (server.exitCode === null && server.signalCode === null) {
    const shutdown = once(server, "close");
    server.kill();
    await shutdown;
  }
  lines.close();
}
