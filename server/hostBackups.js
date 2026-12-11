const keyIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const validKeyId = (id) => typeof id === "string" && keyIdPattern.test(id);

function createHostBackups() {
  const snapshots = new WeakMap();
  const holders = new WeakMap();

  function save(current, request, now = Date.now()) {
    const { hub, player } = current;
    if (!player.isHost || !hub.gameStarted || hub.gameFinished || hub.id !== request?.hubId ||
        hub.gameNumber !== request.gameNumber || player.connectionVersion !== request.hostVersion ||
        !validKeyId(request.keyId) || !Number.isSafeInteger(request.sequence) || request.sequence < 1 ||
        !Buffer.isBuffer(request.bytes) || request.bytes.length <= 28 || request.bytes.length > 700_000) return false;
    const previous = snapshots.get(hub);
    if (previous?.hostId === player.id && previous.hostVersion === request.hostVersion &&
        previous.gameNumber === hub.gameNumber && previous.sequence >= request.sequence) return previous.keyId === request.keyId;
    const captureAge = Number.isFinite(request.captureAgeMs) ? Math.min(30_000, Math.max(0, request.captureAgeMs)) : 0;
    snapshots.set(hub, { hostId: player.id, hostVersion: request.hostVersion, gameNumber: hub.gameNumber,
      keyId: request.keyId, sequence: request.sequence, bytes: request.bytes, at: now - captureAge });
    return true;
  }

  function confirm(current, request) {
    const { hub, player } = current;
    if (player.isHost || hub.id !== request?.hubId || hub.hostId !== request.hostId ||
        player.connectionVersion !== request.connectionVersion || !validKeyId(request.keyId)) return;
    const host = hub.players.find(({ isHost }) => isHost);
    if (!host?.socketId || host.connectionVersion !== request.hostVersion) return;
    if (!holders.has(hub)) holders.set(hub, new Map());
    holders.get(hub).set(player.id, { keyId: request.keyId, connectionVersion: player.connectionVersion });
    return { socketId: host.socketId, receipt: { hubId: hub.id, hostId: host.id, hostVersion: host.connectionVersion,
      keyId: request.keyId, playerId: player.id, connectionVersion: player.connectionVersion } };
  }

  function canRecover(hub, player, snapshot) {
    const holder = holders.get(hub)?.get(player.id);
    return !!snapshot && !!holder && snapshot.gameNumber === hub.gameNumber && holder.keyId === snapshot.keyId &&
      holder.connectionVersion === player.connectionVersion;
  }

  return { save, confirm, canRecover, snapshot: (hub) => snapshots.get(hub),
    forget: (hub, playerId) => holders.get(hub)?.delete(playerId) };
}

module.exports = { createHostBackups };
