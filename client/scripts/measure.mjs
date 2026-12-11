import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { activeTurn, discardDrawn, drawDeck, fixDeckOrder, guestIdentity } from "../e2e/tableFlow.ts";

const file = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../../", import.meta.url));
const port = Number(process.env.NOK_BENCH_PORT ?? 15529);
const url = `http://127.0.0.1:${port}`;
const samples = [];

async function localServer(interval, database, run) {
  const child = fork(file, ["--server"], {
    cwd: root, silent: true, windowsHide: true,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SERVE_CLIENT: "1",
      CLIENT_ORIGINS: url, FICODUTCH_LOCAL_DB: database ? "memory://" : "", DATABASE_URL: "",
      FICODUTCH_DEMO: "0", FICODUTCH_METRICS_INTERVAL_SECONDS: String(interval) },
  });
  let listening = false;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (line.startsWith('{"type":"ficodutch-metrics"')) samples.push(JSON.parse(line));
    if (line.startsWith("FicoDutch Server démarré")) listening = true;
  });
  child.stderr.pipe(process.stderr);
  try {
    await expect.poll(() => listening || child.exitCode !== null, { timeout: 15000 }).toBe(true);
    if (!listening) throw Error(`Serveur local arrêté (${child.exitCode})`);
    return await run(child);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill();
      await closed;
    }
    lines.close();
  }
}

async function windowOf(run) {
  const next = samples.length + 1;
  await expect.poll(() => samples.length, { timeout: 8000 }).toBeGreaterThanOrEqual(next);
  const start = samples.length;
  const result = await run();
  const end = samples.length + 1;
  await expect.poll(() => samples.length, { timeout: 8000 }).toBeGreaterThanOrEqual(end);
  return { result, windows: samples.slice(start) };
}

function watchRtt(page) {
  const values = [];
  page.on("websocket", (socket) => {
    const sent = new Map();
    socket.on("framesent", ({ payload }) => {
      const id = typeof payload === "string" && /^42(\d+)\["network:latency"/.exec(payload)?.[1];
      if (id) sent.set(id, performance.now());
    });
    socket.on("framereceived", ({ payload }) => {
      const id = typeof payload === "string" && /^43(\d+)\[/.exec(payload)?.[1];
      if (!id || !sent.has(id)) return;
      values.push(performance.now() - sent.get(id));
      sent.delete(id);
    });
  });
  return values;
}

async function openPage(browser, { relay = false, phone = false } = {}) {
  const page = await browser.newPage({ baseURL: url, viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    deviceScaleFactor: phone ? 3 : 1, hasTouch: phone });
  await page.addInitScript(({ forceRelay }) => {
    localStorage.setItem("ficodutch-theme", "pokemon");
    localStorage.setItem("ficodutch-music-volume", "0");
    const NativePeer = window.RTCPeerConnection;
    const peers = [];
    window.RTCPeerConnection = class extends NativePeer {
      constructor(configuration) {
        super({ ...configuration, iceServers: [] });
        peers.push(this);
      }
      createOffer(options) {
        return forceRelay ? new Promise(() => {}) : super.createOffer(options);
      }
    };
    window.measureDirect = async () => {
      const totals = { sentMessages: 0, sentBytes: 0, receivedMessages: 0, receivedBytes: 0 };
      for (const peer of peers) {
        const stats = await peer.getStats();
        for (const entry of stats.values()) {
          if (entry.type !== "data-channel" || entry.label !== "round") continue;
          totals.sentMessages += entry.messagesSent;
          totals.sentBytes += entry.bytesSent;
          totals.receivedMessages += entry.messagesReceived;
          totals.receivedBytes += entry.bytesReceived;
        }
      }
      return totals;
    };
  }, { forceRelay: relay });
  return page;
}

async function guest(page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Jouer en invité", exact: true }).click();
  await expect(guestIdentity(page)).toBeVisible();
}

async function register(page, name) {
  await page.goto("/compte/inscription");
  await page.getByLabel("Pseudo", { exact: true }).fill(name);
  await page.getByLabel("Mot de passe", { exact: true }).fill("essai");
  await page.getByRole("button", { name: "Créer mon compte", exact: true }).click();
  await expect(guestIdentity(page)).toHaveText(name);
}

function resources(page) {
  return page.evaluate(() => performance.getEntriesByType("resource")
    .filter((entry) => new URL(entry.name).origin === location.origin)
    .reduce((data, entry) => {
      const pathname = new URL(entry.name).pathname;
      const kind = pathname.includes("/assets/") ? "assets" : pathname.includes("/audio/") ? "audio" : "other";
      const bucket = data[kind] ??= { requests: 0, transferBytes: 0, encodedBytes: 0, decodedBytes: 0 };
      bucket.requests++;
      bucket.transferBytes += entry.transferSize;
      bucket.encodedBytes += entry.encodedBodySize;
      bucket.decodedBytes += entry.decodedBodySize;
      return data;
    }, {}));
}

async function measureRound(browser, mode, output) {
  const host = await openPage(browser);
  const opponent = mode === "direct" || mode === "relay" ? await openPage(browser, { phone: true, relay: mode === "relay" }) : null;
  const pages = opponent ? [host, opponent] : [host];
  const rtt = pages.map(watchRtt);
  try {
    await fixDeckOrder(host);
    const suffix = { direct: "Direct", relay: "Relais", bot: "Robot", unranked: "Libre" }[mode];
    await register(host, "Hote" + suffix);
    if (opponent) await register(opponent, "Invite" + suffix);
    await host.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    if (opponent) await opponent.getByRole("button", { name: "Rejoindre", exact: true }).click();
    else await host.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
    const start = host.getByRole("button", { name: "Lancer la partie", exact: true });
    await expect(start).toBeEnabled({ timeout: 16000 });
    if (mode === "relay") await expect(opponent.getByText("Le relais chiffré est actif.")).toBeVisible();
    if (mode === "unranked") await host.getByRole("button", { name: "Mode de classement : Classé" }).click();
    await host.getByRole("slider").press("End");
    console.log(`Scénario ${mode}`);

    return await windowOf(async () => {
      const startMs = performance.now();
      await start.click();
      await Promise.all(pages.map((page) => page.locator(".game-table").waitFor()));
      const names = await Promise.all(pages.map((page) => page.locator(".position-bottom .player-name-text").innerText()));
      let first;
      await expect.poll(async () => {
        for (const [index, page] of pages.entries()) {
          if ((await activeTurn(page).allTextContents())[0] === names[index] + " joue") {
            first = index;
            return true;
          }
        }
        return false;
      }, { timeout: 28000 }).toBe(true);
      await drawDeck(pages[first]).click();
      await pages[first].getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
      const actionStart = performance.now();
      await discardDrawn(pages[first]);
      let turnVisibleMs;
      if (opponent) {
        const last = 1 - first;
        await expect(activeTurn(pages[last])).toHaveText(names[last] + " joue");
        turnVisibleMs = performance.now() - actionStart;
        await drawDeck(pages[last]).click();
        await discardDrawn(pages[last]);
      }
      await expect(host.getByRole("table", { name: "Classement cumulé" })).toBeVisible({ timeout: 18000 });
      const elapsedMs = performance.now() - startMs;
      const direct = (await Promise.all(pages.map((page) => page.evaluate(() => window.measureDirect()))))
        .reduce((total, link) => ({
          sentMessages: total.sentMessages + link.sentMessages, sentBytes: total.sentBytes + link.sentBytes,
          receivedMessages: total.receivedMessages + link.receivedMessages, receivedBytes: total.receivedBytes + link.receivedBytes,
        }), { sentMessages: 0, sentBytes: 0, receivedMessages: 0, receivedBytes: 0 });
      if (mode === "direct") expect(direct.sentMessages).toBeGreaterThan(0);
      if (mode === "relay") expect(direct.sentMessages).toBe(0);
      await (opponent ?? host).screenshot({ path: resolve(output, `${mode}.png`), scale: "css" });
      return { elapsedMs, direct, turnVisibleMs, rttMs: rtt.flat() };
    });
  } finally {
    await Promise.all(pages.map((page) => page.close()));
  }
}

async function benchmarkHttp() {
  const results = [];
  const requests = 4000;
  for (const interval of [0, 5, 5, 0, 0, 5]) {
    results.push(await localServer(interval, false, async (child) => {
      const load = (count) => Promise.all(Array.from({ length: 8 }, async () => {
        for (let i = 0; i < count / 8; i++) {
          const response = await fetch(url + "/healthz");
          if (!response.ok) throw Error(`HTTP ${response.status}`);
          await response.arrayBuffer();
        }
      }));
      const cpu = async () => {
        const reply = once(child, "message");
        child.send("cpu");
        return (await reply)[0];
      };
      await load(800);
      const before = await cpu();
      const start = performance.now();
      await load(requests);
      return { interval, requests, elapsedMs: performance.now() - start, cpuMs: (await cpu() - before) / 1000 };
    }));
    console.log(results.at(-1));
  }
  return results;
}

async function benchmarkBrowser(output) {
  return localServer(5, true, async () => {
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge" });
    try {
      const page = await openPage(browser, { phone: true });
      await guest(page);
      const cold = await resources(page);
      await page.reload({ waitUntil: "load" });
      await expect(guestIdentity(page)).toBeVisible();
      const warm = await resources(page);
      console.log("Scénario accueil chaud, 30 secondes sans interaction");
      const idle = await windowOf(() => wait(30_000));
      await page.screenshot({ path: resolve(output, "accueil.png"), scale: "css" });
      await page.close();
      const rounds = {};
      const save = () => writeFile(resolve(output, "mesures-navigateur.json"), JSON.stringify({ cold, warm, idle, rounds }, null, 2));
      await save();
      for (const mode of ["direct", "relay", "bot", "unranked"]) {
        rounds[mode] = await measureRound(browser, mode, output);
        await save();
      }
    } finally {
      await browser.close();
    }
  });
}

if (process.argv[2] === "--server") {
  process.on("message", (message) => {
    if (message === "cpu") {
      const { user, system } = process.cpuUsage();
      process.send(user + system);
    }
  });
  await import("../../server/index.js");
} else {
  const [mode = "browser", outputPath = resolve(root, "client/test-results/mesures")] = process.argv.slice(2);
  const output = resolve(outputPath);
  await mkdir(output, { recursive: true });
  if (mode === "browser") await benchmarkBrowser(output);
  else if (mode === "http") await writeFile(resolve(output, "mesures-http.json"), JSON.stringify(await benchmarkHttp(), null, 2));
  else throw Error("Mode attendu : browser ou http");
}
