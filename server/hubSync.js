const { findPlayerHub, getHub, getPublicHub, listHubs, hasRoomForFriend } = require("./hubManager");

const directoryRoom = "hubs:directory";
const previewRoom = (id) => `hubs:preview:${id}`;

function listing(hub, status) {
  const { id, name, creatorAvatar, isFriendsOnly, isPrivate, isUnranked, gameStarted, gameFinished } = hub;
  const base = { id, name, creatorAvatar, isFriendsOnly, isUnranked, status };
  if (isPrivate) return { ...base, isPrivate, gameStarted, gameFinished };
  return { ...base, playerCount: Math.min(hub.players.length, hub.maxPlayers), maxPlayers: hub.maxPlayers,
    hostAccountId: hub.players.find(({ isHost }) => isHost)?.accountId, hasBot: hasRoomForFriend(hub) && hub.players.some(({ isBot }) => isBot) };
}

function preview(hub, view) {
  if (hub.isPrivate) return null;
  return {
    id: view.id, name: view.name, creatorAvatar: view.creatorAvatar, status: view.status, isUnranked: view.isUnranked,
    maxPlayers: view.maxPlayers, endThreshold: view.endThreshold, variants: view.variants, botDifficulty: view.botDifficulty,
    players: view.players.filter(({ waitingForBot }) => !waitingForBot)
      .map(({ id, pseudo, isHost, isBot, namedInHub }) => ({ id, pseudo, isHost, isBot, namedInHub })),
  };
}

function createHubSync(io) {
  let version = 0;
  let published = new Map();

  function leavePreview(socket) {
    if (!socket.data.previewHubId) return;
    socket.leave(previewRoom(socket.data.previewHubId));
    delete socket.data.previewHubId;
  }

  function watch(socket, enabled) {
    if (enabled === false) {
      leavePreview(socket);
      socket.leave(directoryRoom);
    }
    if (enabled !== true || findPlayerHub(socket.id)) return;
    socket.join(directoryRoom);
    socket.emit("hubs:snapshot", { version, hubs: [...published.values()].map(({ listing }) => listing) }, Date.now());
  }

  function watchPreview(socket, id) {
    leavePreview(socket);
    if (typeof id !== "string" || id.length !== 36 || !socket.rooms.has(directoryRoom)) return;
    const hub = getHub(id);
    const view = hub && !hub.isPrivate ? preview(hub, getPublicHub(hub)) : null;
    if (view) {
      const room = previewRoom(id);
      const entry = published.get(id);
      if (entry && !io.sockets.adapter.rooms.has(room)) entry.previewKey = JSON.stringify(view);
      socket.data.previewHubId = id;
      socket.join(room);
    }
    socket.emit("hub:preview", { id, hub: view });
  }

  function publish(queues) {
    const now = Date.now();
    const next = new Map();
    const updates = [];
    const removed = [];
    for (const hub of listHubs()) {
      const previous = published.get(hub.id);
      const view = getPublicHub(hub);
      const summary = listing(hub, view.status);
      const summaryKey = JSON.stringify(summary);
      const viewKey = JSON.stringify(view);
      const ids = new Set(hub.players.map(({ socketId }) => socketId).filter(Boolean));
      const newcomers = [...ids].filter((id) => !previous?.ids.has(id));
      for (const id of ids) {
        const member = io.sockets.sockets.get(id);
        if (member?.rooms.has(directoryRoom)) watch(member, false);
      }
      const stateRecipients = viewKey !== previous?.viewKey ? [...ids] : newcomers;
      if (stateRecipients.length) io.to(stateRecipients).emit("hub:state", view, now);
      if (previous) {
        const departed = [...previous.ids].filter((id) => !ids.has(id));
        if (departed.length) io.to(departed).emit("hub:closed", { hubId: hub.id,
          ...(previous.hostId !== hub.hostId && { successor: hub.isAnonymous ? "Le nouvel hôte" : hub.hostPseudo }) });
      }
      const requests = queues.get(hub.id) ?? [];
      const queueKey = requests.length ? JSON.stringify(requests) : "";
      const queueRecipients = queueKey !== (previous?.queueKey ?? "") ? [...ids] : hub.isPrivate ? newcomers : [];
      if (queueRecipients.length) io.to(queueRecipients).emit("hub:requests", { hubId: hub.id, requests });
      const room = previewRoom(hub.id);
      const hasViewers = io.sockets.adapter.rooms.has(room);
      let previewKey;
      if (hasViewers) {
        const info = preview(hub, view);
        previewKey = JSON.stringify(info);
        if (previewKey !== previous?.previewKey) io.to(room).emit("hub:preview", { id: hub.id, hub: info });
        if (!info) io.in(room).socketsLeave(room);
      }
      if (summaryKey !== previous?.summaryKey) updates.push(summary);
      next.set(hub.id, { listing: summary, summaryKey, viewKey, ids, hostId: hub.hostId, queueKey, previewKey });
    }
    for (const [id, entry] of published) {
      if (next.has(id)) continue;
      removed.push(id);
      if (entry.ids.size) io.to([...entry.ids]).emit("hub:closed", { hubId: id, deleted: true });
      const room = previewRoom(id);
      io.to(room).emit("hub:preview", { id, hub: null });
      io.in(room).socketsLeave(room);
    }
    published = next;
    if (updates.length || removed.length) {
      io.to(directoryRoom).emit("hubs:delta", { version: ++version, updates, removed }, now);
    }
  }

  return { publish, watch, watchPreview };
}

module.exports = { createHubSync };
