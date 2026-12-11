const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { createHostBackups } = require("./hostBackups");
const { nextHumanHost, promoteHost } = require("./hubManager");

function table() {
  const host = { id: "host", isHost: true, connected: true, socketId: "socket-host", connectionVersion: 1 };
  const first = { id: "first", connected: true, socketId: "socket-first", connectionVersion: 2 };
  const second = { id: "second", connected: true, socketId: "socket-second", connectionVersion: 3 };
  const hub = { id: "test", gameStarted: true, gameNumber: 1, hostId: host.id, clockVersion: 0, players: [host, first, second] };
  return { hub, host, first, second };
}

test("une sauvegarde en retard ne remplace ni les cartes ni l’horodatage déjà enregistrés", () => {
  const backups = createHostBackups();
  const { hub, host } = table();
  const current = { hub, player: host };
  const packet = { hubId: hub.id, gameNumber: 1, hostVersion: 1, keyId: randomUUID(), sequence: 4,
    captureAgeMs: 200, bytes: Buffer.alloc(40, 4) };
  assert.equal(backups.save(current, packet, 1000), true);
  const snapshot = backups.snapshot(hub);
  assert.equal(snapshot.at, 800);
  assert.equal(backups.save(current, { ...packet, captureAgeMs: 7000 }, 8500), true);
  assert.strictEqual(backups.snapshot(hub), snapshot);
  assert.equal(backups.save(current, { ...packet, sequence: 3, bytes: Buffer.alloc(40, 3) }), true);
  assert.strictEqual(backups.snapshot(hub).bytes, packet.bytes);
  host.connectionVersion++;
  assert.equal(backups.save(current, packet), false);
  assert.equal(backups.save(current, { ...packet, hostVersion: 2, sequence: 1 }, 2000), true);
  assert.equal(backups.snapshot(hub).hostVersion, 2);
});

test("la reprise sélectionne le premier humain qui détient la clé de la sauvegarde pour sa connexion", () => {
  const backups = createHostBackups();
  const { hub, host, first, second } = table();
  const keyId = randomUUID();
  const request = { hubId: hub.id, hostId: host.id, hostVersion: host.connectionVersion, keyId };
  assert.equal(backups.confirm({ hub, player: first }, { ...request, connectionVersion: 1 }), undefined);
  assert.ok(backups.confirm({ hub, player: first }, { ...request, connectionVersion: 2, keyId: randomUUID() }));
  assert.equal(backups.confirm({ hub, player: second }, { ...request, connectionVersion: 3, hostVersion: 2 }), undefined);
  assert.deepEqual(backups.confirm({ hub, player: second }, { ...request, connectionVersion: 3 }),
    { socketId: host.socketId, receipt: { ...request, playerId: second.id, connectionVersion: 3 } });
  assert.equal(backups.save({ hub, player: host }, { ...request, sequence: 1, gameNumber: 1, bytes: Buffer.alloc(40) }), true);
  const eligible = (player) => backups.canRecover(hub, player, backups.snapshot(hub));
  assert.equal(nextHumanHost(hub, eligible), second);
  second.connectionVersion++;
  assert.equal(nextHumanHost(hub, eligible), undefined);
  backups.confirm({ hub, player: second }, { ...request, connectionVersion: second.connectionVersion });
  assert.equal(promoteHost({ hub, player: host }, second, 2000, eligible), true);
  assert.equal(hub.hostId, second.id);
  hub.gameNumber++;
  assert.equal(eligible(second), false);
});
