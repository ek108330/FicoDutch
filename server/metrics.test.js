const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const express = require("express");
const { Server } = require("socket.io");
const { io: connect } = require("../client/node_modules/socket.io-client");
const { openDatabase } = require("./database");
const { createMetrics } = require("./metrics");

test("les compteurs HTTP et Socket.IO bornent les libellés et comptent chaque livraison", async (t) => {
  const metrics = createMetrics({ interval: 60, log() {} });
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  const clients = [];
  t.after(async () => {
    clients.forEach((client) => client.disconnect());
    await io.close();
    metrics.stop();
  });
  metrics.attach(server, io);
  app.use(express.json());
  app.post("/api/items/:id", (_req, res) => res.status(206).send("élément"));
  io.on("connection", (socket) => {
    metrics.on(socket)("hub:backup-round", async (value, ack) => {
      await Promise.resolve();
      io.emit("hubs:update", value);
      ack(true);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const body = '{"chat":"texte-de-test-confidentiel"}';
  const response = await fetch(url + "/api/items/identifiant-de-test?token=donnee-de-test", {
    method: "POST", headers: { "Content-Type": "application/json", Range: "bytes=0-7" }, body,
  });
  assert.equal(response.status, 206);
  assert.equal(await response.text(), "élément");
  const chunked = await fetch(url + "/api/items/identifiant-de-test", {
    method: "POST", headers: { "Content-Type": "application/json" }, duplex: "half",
    body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(body)); controller.close(); } }),
  });
  await chunked.arrayBuffer();
  const head = await fetch(url + "/missing", { method: "HEAD" });
  assert.equal(head.status, 404);
  for (let index = 0; index < 2; index++) clients.push(connect(url, { transports: ["websocket"], reconnection: false }));
  await Promise.all(clients.map((client) => once(client, "connect")));
  const deliveries = Promise.all(clients.map((client) => once(client, "hubs:update")));
  clients[0].emit("evenement-de-test-confidentiel", "hello");
  assert.equal(await clients[0].timeout(3000).emitWithAck("hub:backup-round", Buffer.from("data")), true);
  assert.deepEqual(await deliveries, [[Buffer.from("data")], [Buffer.from("data")]]);

  const snapshot = metrics.flush();
  const httpSample = snapshot.http["POST /api/items/:id 206"];
  assert.equal(httpSample.count, 2);
  assert.equal(httpSample.inBytes, 2 * Buffer.byteLength(body));
  assert.equal(httpSample.outBytes, 2 * Buffer.byteLength("élément"));
  assert.equal(httpSample.rangeRequests, 1);
  assert.equal(snapshot.http["HEAD other 404"].outBytes, 0);
  const received = snapshot.socket["in:websocket:hub:backup-round"];
  const sent = snapshot.socket["out:websocket:hubs:update"];
  assert.equal(received.count, 1);
  assert.equal(received.attachments, 1);
  assert.equal(sent.count, 2);
  assert.equal(sent.attachments, 2);
  assert.equal(snapshot.socket["out:websocket:ack"].count, 1);
  assert.equal(snapshot.handlers["hub:backup-round"].count, 1);
  assert.equal(snapshot.socket["in:websocket:other"].count, 1);
  assert.ok(snapshot.tcp.inBytes > httpSample.inBytes + received.bytes);
  assert.ok(snapshot.tcp.outBytes > httpSample.outBytes + sent.bytes);
  assert.doesNotMatch(JSON.stringify(snapshot), /identifiant-de-test|donnee-de-test|confidentiel/);
  assert.equal(metrics.flush().socket, undefined);
});

test("le mode désactivé et les lectures, écritures et échecs SQL en transaction sont distingués", async (t) => {
  assert.equal(createMetrics({ interval: 0 }), undefined);
  const metrics = createMetrics({ interval: 60, log() {} });
  t.after(() => metrics.stop());
  const db = await openDatabase({ url: "", local: "memory://", metrics });
  t.after(() => db.close());
  metrics.flush();

  await db.query("CREATE TEMP TABLE metric_probe(n int)");
  await db.transaction(async (tx) => {
    await tx.query("WITH value AS (SELECT 4 AS n) INSERT INTO metric_probe SELECT n FROM value");
    const result = await tx.query("SELECT n FROM metric_probe FOR UPDATE");
    assert.deepEqual(result.rows, [{ n: 4 }]);
  });
  await assert.rejects(db.transaction((tx) => tx.query("SELECT missing FROM metric_probe")));
  const snapshot = metrics.flush();
  assert.equal(snapshot.database, "pglite");
  assert.equal(snapshot.sql.write.count, 1);
  assert.equal(snapshot.sql.read.count, 2);
  assert.equal(snapshot.sql.read.errors, 1);
  assert.equal(snapshot.sql.read.rows, 1);
  assert.equal(snapshot.sql.read.lockingReads, 1);
  assert.equal(snapshot.sqlTransactions.transaction.count, 2);
  assert.equal(snapshot.sqlTransactions.transaction.errors, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /metric_probe|SELECT/);
});
