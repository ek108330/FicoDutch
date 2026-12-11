import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { io } from "socket.io-client";
import database from "../../server/database.js";
import { activeTurn, discardDrawn, drawDeck, drawnCard, fixDeckOrder, guestIdentity } from "../e2e/tableFlow.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [label = "apres", output = resolve(root, "client/test-results/mesures-sql-vues")] = process.argv.slice(2);
const port = Number(process.env.NOK_ROUND_BENCH_PORT ?? 15538);
const url = `http://127.0.0.1:${port}`;
const players = Array.from({ length: 96 }, (_, i) => ({
  id: `ba000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  name: `MesureRN${String(i + 1).padStart(3, "0")}`,
  token: randomBytes(32).toString("base64url"),
}));
const local = await mkdtemp(resolve(tmpdir(), "nok-round-sync-"));
const db = await database.openDatabase({ url: "", local });
try {
  const rows = JSON.stringify(players.map(({ id, name, token }) =>
    ({ id, name, token: createHash("sha256").update(token).digest("hex") })));
  const input = "jsonb_to_recordset($1::jsonb) AS p(id uuid, name text, token text)";
  const now = Date.now();
  await db.query(`INSERT INTO accounts (id, handle, display_name, password_hash, registered_at)
    SELECT id, name, name, '', $2 FROM ${input}`, [rows, now - 7 * 86400000]);
  await db.query(`INSERT INTO player_stats (account_id) SELECT id FROM ${input}`, [rows]);
  await db.query(`INSERT INTO account_sessions (account_id, token_hash, expires_at) SELECT id, token, $2 FROM ${input}`, [rows, now + 30 * 86400000]);
} finally {
  await db.close();
}

await mkdir(output, { recursive: true });
const node = spawn(process.execPath, ["server/index.js"], {
  cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SERVE_CLIENT: "1", CLIENT_ORIGINS: url,
    DATABASE_URL: "", FICODUTCH_LOCAL_DB: local, FICODUTCH_DEMO: "0", FICODUTCH_METRICS_INTERVAL_SECONDS: "5" },
});
const lines = createInterface({ input: node.stdout });
const reports = [];
let ready = false;
let browser;
lines.on("line", (line) => {
  if (line.startsWith('{"type":"ficodutch-metrics"')) reports.push(JSON.parse(line));
  if (line.startsWith("FicoDutch Server démarré")) ready = true;
});

const sockets = [];
const ack = (socket, event, ...args) => socket.timeout(20_000).emitWithAck(event, ...args);
function event(socket, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(Error(`Délai dépassé, ${label}`)), 15000);
    function done(error, payload) {
      clearTimeout(timer);
      socket.off(label, received);
      socket.off("hub:error", failed);
      socket.off("connect_error", failed);
      if (error) reject(error); else resolve(payload);
    }
    function received(payload) { done(null, payload); }
    function failed(error) { done(Error(String(error))); }
    socket.once(label, received);
    socket.once("hub:error", failed);
    socket.once("connect_error", failed);
  });
}

async function connect({ token }) {
  const socket = io(url, { transports: ["websocket"], extraHeaders: { Cookie: `ficodutch_account=${token}` },
    autoConnect: false, reconnection: false });
  sockets.push(socket);
  const linked = event(socket, "connect");
  socket.connect();
  await linked;
  return socket;
}

async function phase(name, task) {
  await expect.poll(() => reports.length, { timeout: 9000 }).toBeGreaterThan(reports.length);
  const start = reports.length;
  const details = await task();
  await expect.poll(() => reports.length, { timeout: 9000 }).toBeGreaterThan(reports.length);
  const windows = reports.slice(start);
  assert.ok(windows.every(({ connections }) => connections === 100), "Les 100 joueurs restent connectés pendant le relevé");
  const sql = { reads: 0, writes: 0, timeMs: 0 };
  for (const window of windows) {
    sql.reads += window.sql?.read?.count ?? 0;
    sql.writes += window.sql?.write?.count ?? 0;
    sql.timeMs += (window.sql?.read?.totalMs ?? 0) + (window.sql?.write?.totalMs ?? 0);
  }
  console.log(name, JSON.stringify({ details, sql }));
  return { name, details, sql, windows };
}

async function openBrowserPlayer({ relay = false, guest = false } = {}) {
  const page = await browser.newPage({ baseURL: url, viewport: { width: 390, height: 844 } });
  await page.addInitScript((forceRelay) => {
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
    window.roundBenchRtc = async () => {
      const totals = { messages: 0, bytes: 0 };
      for (const peer of peers) for (const entry of (await peer.getStats()).values()) {
        if (entry.type === "data-channel" && entry.label === "round") {
          totals.messages += entry.messagesSent;
          totals.bytes += entry.bytesSent;
        }
      }
      return totals;
    };
  }, relay);
  if (!guest) await fixDeckOrder(page);
  const socketOut = { messages: 0, bytes: 0 };
  page.on("websocket", (connection) => connection.on("framesent", ({ payload }) => {
    if (typeof payload !== "string" || !payload.startsWith('42["hub:peer-relay",') || !payload.includes('"ciphertext"')) return;
    socketOut.messages++;
    socketOut.bytes += Buffer.byteLength(payload);
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Jouer en invité", exact: true }).click();
  await expect(guestIdentity(page)).toBeVisible();
  return { page, socketOut, pseudo: await guestIdentity(page).innerText() };
}

async function openBrowserTable(mode) {
  const host = await openBrowserPlayer();
  const guest = await openBrowserPlayer({ relay: mode === "relais", guest: true });
  await host.page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
  await guest.page.locator(".hub-item").filter({ hasText: `Hub de ${host.pseudo}` })
    .getByRole("button", { name: "Rejoindre", exact: true }).click();
  const start = host.page.getByRole("button", { name: "Lancer la partie", exact: true });
  await expect(start).toBeEnabled({ timeout: 20_000 });
  if (mode === "relais") await expect(guest.page.getByText("Le relais chiffré est actif.")).toBeVisible();
  return { mode, start, people: [host, guest] };
}

async function playTable({ mode, start, people }) {
  async function traffic() {
    const readings = await Promise.all(people.map(async ({ page, socketOut }) =>
      mode === "direct" ? page.evaluate(() => window.roundBenchRtc()) : { ...socketOut }));
    return { messages: readings.reduce((sum, item) => sum + item.messages, 0), bytes: readings.reduce((sum, item) => sum + item.bytes, 0) };
  }
  const before = await traffic();
  await start.click();
  await Promise.all(people.map(({ page }) => page.locator(".game-table").waitFor()));
  let first;
  await expect.poll(async () => {
    for (const person of people) {
      if ((await activeTurn(person.page).allTextContents())[0] === person.pseudo + " joue") first = person;
    }
    return !!first;
  }, { timeout: 28_000 }).toBe(true);
  const last = people.find((person) => person !== first);
  await drawDeck(first.page).click();
  await expect(drawnCard(first.page)).toHaveAttribute("aria-label", /^Carte tirée, /);
  await expect(drawnCard(last.page)).toHaveCount(0);
  await first.page.screenshot({ path: resolve(output, `${label}-${mode}-pioche.png`) });
  await first.page.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
  await discardDrawn(first.page);
  await expect(activeTurn(last.page)).toHaveText(last.pseudo + " joue", { timeout: 15000 });
  await drawDeck(last.page).click();
  await discardDrawn(last.page);
  await expect(people[1].page.getByRole("table", { name: "Classement cumulé" })).toBeVisible({ timeout: 16000 });
  const after = await traffic();
  await people[1].page.screenshot({ path: resolve(output, `${label}-${mode}-scores.png`) });
  assert.ok(after.messages > before.messages);
  return { mode, messages: after.messages - before.messages, bytes: after.bytes - before.bytes };
}

try {
  await expect.poll(() => ready || node.exitCode !== null, { timeout: 22000 }).toBe(true);
  assert.ok(ready, "Serveur local indisponible");
  const clients = await Promise.all(players.map(connect));
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge" });
  const browserTables = await Promise.all(["direct", "relais"].map(openBrowserTable));
  const tables = await Promise.all(Array.from({ length: 24 }, async (_, i) => {
    const [host, ...guests] = clients.slice(i * 4, i * 4 + 4);
    const created = event(host, "hub:created");
    host.emit("hub:create", {});
    let { hub } = await created;
    for (const guest of guests) {
      const joined = event(guest, "hub:joined");
      guest.emit("hub:join", { hubId: hub.id });
      ({ hub } = await joined);
    }
    return { hub, host };
  }));
  const registered = await phase("Enregistrement de 24 parties classées", async () => {
    await Promise.all(tables.map(async ({ host, hub }) => assert.equal(await ack(host, "hub:start", {
      hubId: hub.id, variants: hub.variants, endThreshold: hub.endThreshold,
      cardCounts: Object.fromEntries(hub.players.map(({ id }) => [id, 4])),
    }), true)));
  });
  const traffic = await phase("Deux manches navigateur", () => Promise.all(browserTables.map(playTable)));
  const closed = await phase("Validation et clôture de 24 parties classées", async () => {
    await Promise.all(tables.map(async ({ host, hub }) => {
      const scores = hub.players.map(({ id }, index) => ({ id, base: index + 10, score: index + 10, left: false }));
      const rounds = [{ number: 1, announcer: null, emptyHand: null, scores }];
      const report = { rounds: 1, players: scores.map(({ id, score }, index) => ({
        id, rounds: 1, wins: Number(index === 0), scoreSum: score, bestScore: score, total: score, rank: index + 1,
      })), awards: {} };
      const request = { hubId: hub.id, gameNumber: 1 };
      host.emit("hub:round-results", { ...request, roundNumber: 1 });
      assert.equal(await ack(host, "hub:finish", { ...request, report, rounds }), true);
    }));
  });
  await writeFile(resolve(output, label + ".json"), JSON.stringify({ label, players: 100, rankedTables: tables.length,
    phases: [registered, traffic, closed] }, null, 2) + "\n");
} finally {
  if (browser) await browser.close();
  sockets.forEach((socket) => socket.disconnect());
  if (node.exitCode === null && node.signalCode === null) {
    const close = once(node, "close");
    node.kill();
    await close;
  }
  lines.close();
}
