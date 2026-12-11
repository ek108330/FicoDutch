import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const root = fileURLToPath(new URL("../../", import.meta.url));
const mode = process.argv[2] ?? "targeted";
assert.ok(["legacy", "targeted"].includes(mode), "Passer legacy ou targeted");
const port = Number(process.env.NOK_HUB_BENCH_PORT ?? 15531);
const url = `http://127.0.0.1:${port}`;
const out = resolve(process.argv[3] ?? resolve(root, "client/test-results/mesures-hubs"));
const server = spawn(process.execPath, ["server/index.js"], {
  cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), FICODUTCH_LOCAL_DB: "", DATABASE_URL: "",
    SERVE_CLIENT: "0", CLIENT_ORIGINS: url, FICODUTCH_METRICS_INTERVAL_SECONDS: "0", FICODUTCH_HUB_SYNC: mode },
});
const lines = createInterface({ input: server.stdout });
const clients = [];
const groupedEvents = /^(?:hubs:|hub:(?:state|closed|preview|requests))/;
let counting;

function expectEvent(socket, event, match, act) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error(`Délai dépassé, ${event}`)), 7000);
    function done(error, value) {
      clearTimeout(timer);
      socket.off(event, got);
      socket.off("hub:error", failed);
      if (error) reject(error); else resolve(value);
    }
    function failed(message) { done(new Error(message)); }
    function got(value) { if (match(value)) done(null, value); }
    socket.on(event, got);
    socket.on("hub:error", failed);
    act();
  });
}

function ready() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Le serveur isolé ne répond pas")), 6000);
    server.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Serveur isolé arrêté (${code})`)); });
    lines.on("line", (line) => {
      if (line.startsWith("FicoDutch Server démarré")) { clearTimeout(timer); resolve(); }
    });
  });
}

async function connect() {
  const token = randomBytes(32).toString("hex");
  const response = await fetch(url + "/api/guest", {
    method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ token }),
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  const socket = io(url, { transports: ["websocket"], autoConnect: false, reconnection: false });
  clients.push(socket);
  await expectEvent(socket, "connect", () => true, () => {
    socket.connect();
    socket.io.engine.on("packet", ({ type, data }) => {
      if (type !== "message" || !counting || typeof data !== "string") return;
      const event = /^2\d*\["([^"]+)"/.exec(data)?.[1];
      if (!event || !groupedEvents.test(event)) return;
      const volume = counting[event] ??= { deliveries: 0, bytes: 0 };
      volume.deliveries++;
      volume.bytes += Buffer.byteLength(data) + 1;
    });
  });
  return { socket, token };
}

const ping = (socket) => socket.timeout(6000).emitWithAck("network:latency");
const create = ({ socket, token }) =>
  expectEvent(socket, "hub:created", () => true, () => socket.emit("hub:create", { guestToken: token })).then(({ hub }) => hub);
const join = ({ socket, token }, hub) =>
  expectEvent(socket, "hub:joined", ({ hub: joined }) => joined.id === hub.id,
    () => socket.emit("hub:join", { hubId: hub.id, guestToken: token })).then(({ hub }) => hub);

async function run() {
  await ready();
  const people = await Promise.all(Array.from({ length: 100 }, connect));
  assert.equal(people.filter(({ socket }) => socket.connected).length, 100);
  const directory = people.slice(60);
  if (mode === "targeted") {
    await Promise.all(directory.map(({ socket }) => expectEvent(socket, "hubs:snapshot", () => true,
      () => socket.emit("hubs:watch", true))));
  }
  const waiting = [];
  const playing = [];
  for (let n = 0; n < 30; n++) {
    const humans = n < 10 ? people.slice(n * 2, n * 2 + 2) :
      n < 20 ? people.slice(20 + (n - 10) * 3, 23 + (n - 10) * 3) : [people[n + 30]];
    const host = humans[0].socket;
    let hub = await create(humans[0]);
    for (const guest of humans.slice(1)) hub = await join(guest, hub);
    if (n < 10) { waiting.push({ hub, host }); continue; }
    if (humans.length === 1) {
      hub = await expectEvent(host, mode === "legacy" ? "hubs:update" : "hub:state",
        (value) => (Array.isArray(value) ? value.find(({ id }) => id === hub.id) : value)?.players.length === 2,
        () => host.emit("hub:add-bot", { hubId: hub.id })).then((value) =>
        Array.isArray(value) ? value.find(({ id }) => id === hub.id) : value);
    }
    const cardCounts = Object.fromEntries(hub.players.map(({ id }) => [id, 4]));
    assert.equal(await host.timeout(6000).emitWithAck("hub:start", { hubId: hub.id, cardCounts, variants: hub.variants,
      endThreshold: hub.endThreshold }), true);
    playing.push({ hub, host });
  }
  async function measure(run) {
    await Promise.all(people.map(({ socket }) => ping(socket)));
    const events = {};
    counting = events;
    await run();
    await Promise.all(people.map(({ socket }) => ping(socket)));
    counting = undefined;
    const values = Object.values(events);
    return { events, deliveries: values.reduce((n, v) => n + v.deliveries, 0), bytes: values.reduce((n, v) => n + v.bytes, 0) };
  }
  const internal = await measure(async () => {
    for (let roundNumber = 1; roundNumber <= 3; roundNumber++) {
      for (const { host, hub } of playing) {
        const request = { hubId: hub.id, gameNumber: 1, roundNumber };
        host.emit("hub:round-results", request);
        assert.ok(await host.timeout(6000).emitWithAck("hub:round-start", request));
        host.emit("hub:round-variants", { ...request, roundNumber: roundNumber + 1, variants: hub.variants });
        await ping(host);
      }
    }
  });
  const publicChanges = await measure(async () => {
    for (const [i, { hub }] of waiting.entries()) {
      const person = directory[i];
      await join(person, hub);
      await expectEvent(person.socket, "hub:left", () => true, () => person.socket.emit("hub:leave"));
      if (mode === "targeted") {
        await expectEvent(person.socket, "hubs:snapshot", () => true, () => person.socket.emit("hubs:watch", true));
      }
    }
  });
  const { hub, host } = waiting[0];
  host.emit("hub:update-settings", { endThreshold: hub.endThreshold, variants: hub.variants, isPrivate: true });
  await ping(host);
  const privateRequests = await measure(async () => {
    for (const { socket, token } of directory.slice(0, 10)) {
      await expectEvent(socket, "hub:admission", ({ status }) => status === "waiting",
        () => socket.emit("hub:join", { hubId: hub.id, guestToken: token }));
      await expectEvent(socket, "hub:admission", ({ status }) => status === "cancelled",
        () => socket.emit("hub:cancel-admission", { hubId: hub.id }));
    }
  });
  if (mode === "targeted") {
    assert.deepEqual(Object.keys(internal.events), ["hub:state"]);
    assert.equal(internal.deliveries, 360);
    assert.equal(publicChanges.events["hubs:snapshot"].deliveries, 10);
    assert.deepEqual(Object.keys(privateRequests.events), ["hub:requests"]);
    assert.equal(privateRequests.deliveries, 20);
  }
  const result = { mode, sockets: people.length, hubs: 30, internal, publicChanges, privateRequests };
  console.log(JSON.stringify(result, null, 2));
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, mode + ".json"), JSON.stringify(result, null, 2) + "\n");
}

try {
  await run();
} finally {
  clients.forEach((socket) => socket.disconnect());
  if (server.exitCode === null && server.signalCode === null) {
    const closed = once(server, "close");
    server.kill();
    await closed;
  }
  lines.close();
}
