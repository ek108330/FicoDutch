import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { io } from "socket.io-client";
import database from "../../server/database.js";
import hubManager from "../../server/hubManager.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [label = "apres", output = resolve(root, "client/test-results/mesures-relais-social")] = process.argv.slice(2);
const port = Number(process.env.NOK_SOCIAL_PORT ?? 15537);
const url = `http://127.0.0.1:${port}`;
const players = Array.from({ length: 100 }, (_, i) => ({
  id: `b9000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  name: `Social${String(i + 1).padStart(3, "0")}`,
  token: randomBytes(32).toString("base64url"),
}));
const local = await mkdtemp(resolve(tmpdir(), "nok-social-"));
const db = await database.openDatabase({ url: "", local });
try {
  const rows = JSON.stringify(players.map(({ id, name, token }) =>
    ({ id, name, token: createHash("sha256").update(token).digest("hex") })));
  const input = "jsonb_to_recordset($1::jsonb) AS p(id uuid, name text, token text)";
  const now = Date.now();
  await db.query(`INSERT INTO accounts (id, handle, display_name, password_hash, registered_at)
    SELECT id, name, name, '', $2 FROM ${input}`, [rows, now - 7 * 86400000]);
  await db.query(`INSERT INTO player_stats (account_id, rn) SELECT id, 50 FROM ${input}`, [rows]);
  await db.query(`INSERT INTO account_sessions (account_id, token_hash, expires_at) SELECT id, token, $2 FROM ${input}`, [rows, now + 30 * 86400000]);
  await db.query(`INSERT INTO friendships (first_id, second_id, requester_id, accepted)
    SELECT least(a, b), greatest(a, b), a, true FROM unnest($1::uuid[], $2::uuid[]) AS relation(a, b)`,
  [players.map(({ id }) => id), players.map((_, i) => players[(i + 1) % players.length].id)]);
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
const ack = (socket, event, ...args) => socket.timeout(8000).emitWithAck(event, ...args);
function event(socket, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(Error(`Délai dépassé, ${label}`)), 8000);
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

async function barrier() {
  await Promise.all(sockets.filter(({ connected }) => connected).map((socket) => ack(socket, "network:latency")));
}

async function phase(name, task) {
  await expect.poll(() => reports.length, { timeout: 9000 }).toBeGreaterThan(reports.length);
  const start = reports.length;
  const check = await task();
  await expect.poll(() => reports.length, { timeout: 9000 }).toBeGreaterThan(reports.length);
  const windows = reports.slice(start);
  assert.equal(windows.at(-1)?.connections, 100, "Les 100 joueurs restent connectés à la fin de chaque phase");
  return { name, check, windows };
}

function relayRequest(hub, recipient, sequence, bytes = 600) {
  return { hubId: hub.id, recipientId: recipient.id, senderVersion: 1, recipientVersion: 1,
    negotiationId: "mesure-locale", body: { type: "data", sequence, ciphertext: "A".repeat(bytes) } };
}

function routingSamples() {
  const seating = [];
  for (let table = 0; table < 10; table++) {
    const host = `mesure-${table}-0`;
    const { hub } = hubManager.createHub(host, host);
    for (let i = 1; i < 5; i++) hubManager.joinHub(hub.id, `mesure-${table}-${i}`, `mesure-${table}-${i}`);
    seating.push({ host, request: relayRequest(hub, hubManager.getHub(hub.id).players[1], 0, 64) });
  }
  function run(count) {
    let deliveries = 0;
    for (let index = 0; index < count; index++) {
      const { host, request } = seating[index % seating.length];
      deliveries += Number(!!hubManager.resolveEncryptedRelay(host, request));
    }
    assert.equal(deliveries, count);
  }
  run(50_000);
  return Array.from({ length: 5 }, () => {
    const start = process.cpuUsage();
    run(500_000);
    const { user, system } = process.cpuUsage(start);
    return (user + system) / 1000;
  });
}

try {
  await expect.poll(() => ready || node.exitCode !== null, { timeout: 22000 }).toBe(true);
  assert.ok(ready, "Serveur local indisponible");
  const clients = await Promise.all(players.slice(0, -1).map(connect));
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge" });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addCookies([{ name: "ficodutch_account", value: players.at(-1).token, url }]);
  const page = await context.newPage();
  let browserTypingFrames = 0;
  page.on("websocket", (connection) => connection.on("framereceived", ({ payload }) => {
    if (typeof payload === "string" && payload.includes('"hub:chat-typing"')) browserTypingFrames++;
  }));
  await page.goto(url);
  await expect(page.getByRole("button", { name: "Créer un Hub", exact: true })).toBeVisible();
  const tables = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const members = clients.slice(i * 5, i * 5 + 5);
    const created = event(members[0], "hub:created");
    members[0].emit("hub:create", {});
    const { hub } = await created;
    const seats = [hub.hostId];
    for (const guest of members.slice(1)) {
      const joined = event(guest, "hub:joined");
      guest.emit("hub:join", { hubId: hub.id });
      seats.push((await joined).session.playerId);
    }
    return { hub, members, seats };
  }));
  console.log(`${label} · 100 joueurs, 10 Hubs, 40 messages par Hub`);
  for (let i = 1; i <= 8; i++) {
    if (i > 1) await wait(3020);
    await Promise.all(tables.flatMap(({ hub, members }) => members.map(async (socket, seat) => {
      const text = `Message ${String((i - 1) * 5 + seat + 1).padStart(2, "0")} · La table est prête, bienvenue dans le Hub de test.`;
      assert.equal(await ack(socket, "hub:lobby-chat", { hubId: hub.id, kind: "text", text }), "ok");
    })));
  }
  const history = await phase("Ouverture de l’historique", async () => {
    const history = await Promise.all(tables.flatMap(({ hub, members }) =>
      members.map((socket) => ack(socket, "hub:chat-history", { hubId: hub.id }))));
    const totals = history.map((value) => (Array.isArray(value) ? value : value?.messages)?.length);
    assert.ok(totals.every((count) => count === 40 || count === 20));
    return { requests: totals.length, messagesPerRequest: totals[0] };
  });
  for (const { hub, members } of tables) for (const socket of members.slice(0, 2)) {
    socket.emit("hub:chat-watch", { hubId: hub.id, enabled: true });
  }
  await barrier();
  const typing = await phase("Indicateurs de saisie", async () => {
    let received = 0;
    const track = () => received++;
    for (const { members } of tables) for (const socket of members) socket.on("hub:chat-typing", track);
    for (const state of [true, true, true, false]) {
      for (const { hub, members } of tables) members[0].emit("hub:chat-typing", { hubId: hub.id, typing: state });
      if (state) await wait(1050);
    }
    await barrier();
    assert.ok(received === 160 || received === 30);
    for (const { members } of tables) for (const socket of members) socket.off("hub:chat-typing", track);
    return { requests: 40, received };
  });
  const relay = await phase("Relais des vues", async () => {
    let received = 0;
    const track = () => received++;
    for (const { members } of tables) for (const socket of members.slice(1)) socket.on("hub:peer-relay", track);
    for (let wave = 0; wave < 60; wave++) {
      for (const { hub, members, seats } of tables) for (const id of seats.slice(1)) {
        members[0].emit("hub:peer-relay", relayRequest(hub, { id }, wave));
      }
      if (wave % 10 === 9) await barrier();
    }
    await expect.poll(() => received).toBe(2400);
    return { frames: received };
  });
  const presence = await phase("Présence après une reconnexion", async () => {
    let received = 0, unrelated = 0;
    const listeners = clients.map((socket, index) => {
      const listener = ({ id }) => {
        received++;
        if (players[index - 1]?.id !== id && players[index + 1]?.id !== id) unrelated++;
      };
      socket.on("friends:presence", listener);
      return () => socket.off("friends:presence", listener);
    });
    const indices = [80, 82, 84, 86, 88, 90, 92, 94, 96, 98];
    indices.forEach((index) => clients[index].disconnect());
    await expect.poll(() => received).toBeGreaterThanOrEqual(19);
    await Promise.all(indices.map(async (index) => { clients[index] = await connect(players[index]); }));
    await expect.poll(() => received).toBeGreaterThanOrEqual(38);
    assert.equal(unrelated, 0);
    listeners.forEach((remove) => remove());
    return { clients: indices.length, received, unrelated };
  });
  await page.locator(".hub-item").filter({ hasText: "Hub de Social001" })
    .getByRole("button", { name: "Rejoindre", exact: true }).click();
  const log = page.getByRole("log", { name: "Messages du Hub" });
  await expect(log).toContainText("Message 40");
  const older = page.getByRole("button", { name: "Messages précédents" });
  if (await older.isVisible()) {
    await expect(log).not.toContainText("Message 01");
    await older.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(output, `${label}-chat-recent.png`) });
    await older.click();
    await expect(log).toContainText("Message 01");
    assert.equal(await log.locator("li").count(), 40);
    await log.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: resolve(output, `${label}-chat-historique.png`) });
    const { hub, members } = tables[0];
    members[0].emit("hub:chat-typing", { hubId: hub.id, typing: true });
    await expect(page.locator(".chat-typing")).toContainText("Social001");
    await page.screenshot({ path: resolve(output, `${label}-chat-saisie.png`) });
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator(".chat-typing")).toHaveCount(0);
    const visibleFrames = browserTypingFrames;
    members[0].emit("hub:chat-typing", { hubId: hub.id, typing: false });
    members[0].emit("hub:chat-typing", { hubId: hub.id, typing: true });
    await barrier();
    assert.equal(await ack(members[0], "hub:lobby-chat", { hubId: hub.id, kind: "text", text: "Message en direct" }), "ok");
    await expect(log).toContainText("Message en direct");
    assert.equal(browserTypingFrames, visibleFrames);
  } else {
    await page.screenshot({ path: resolve(output, `${label}-chat-historique.png`) });
  }
  await browser.close();
  browser = undefined;
  sockets.forEach((socket) => socket.disconnect());
  const result = { label, players: 100, tables: tables.length, phases: [history, typing, relay, presence],
    routingCpuMsFor500000: routingSamples() };
  console.log(JSON.stringify({ phases: result.phases.map(({ name, check }) => ({ name, check })),
    routingCpuMsFor500000: result.routingCpuMsFor500000 }));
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
}
