import { useEffect, useState } from "react";
import type { HubDirectoryDelta, HubDirectorySnapshot, HubListing, HubPreview, LegacyHubListing } from "../../../shared/hubTypes";
import { syncServerClock } from "./serverClock";
import { socket } from "./socket";

function summarizeLegacyHub(hub: LegacyHubListing): HubListing {
  const { id, name, creatorAvatar, status, isFriendsOnly, isUnranked } = hub;
  const base = { id, name, creatorAvatar, status, isFriendsOnly, isUnranked };
  if (hub.isPrivate) return { ...base, isPrivate: true, gameStarted: hub.gameStarted, gameFinished: hub.gameFinished };
  return { ...base, playerCount: Math.min(hub.players.length, hub.maxPlayers), maxPlayers: hub.maxPlayers,
    hostAccountId: hub.players.find(({ isHost }) => isHost)?.accountId,
    hasBot: hub.players.some(({ isBot }) => isBot) && hub.players.filter(({ isBot }) => !isBot).length < hub.maxPlayers };
}

export function useHubDirectory(active: boolean) {
  const [foreground, setForeground] = useState(!document.hidden);
  const [hubs, setHubs] = useState<HubListing[]>([]);
  const [legacy, setLegacy] = useState<LegacyHubListing[]>();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [preview, setPreview] = useState<HubPreview | null>(null);
  const visible = active && foreground;

  useEffect(() => {
    const visibility = () => setForeground(!document.hidden);
    const onLegacy = (list: LegacyHubListing[]) => setLegacy(list);
    document.addEventListener("visibilitychange", visibility);
    socket.on("hubs:update", onLegacy);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      socket.off("hubs:update", onLegacy);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    let version: number | undefined;
    function watch() {
      version = undefined;
      if (socket.connected) socket.emit("hubs:watch", true);
    }
    function snapshot(data: HubDirectorySnapshot, serverTime: number) {
      version = data.version;
      syncServerClock(serverTime);
      setLegacy(undefined);
      setHubs(data.hubs);
    }
    function delta(data: HubDirectoryDelta, serverTime: number) {
      if (version === undefined || data.version <= version) return;
      if (data.version !== version + 1) {
        watch();
        return;
      }
      version = data.version;
      syncServerClock(serverTime);
      setHubs((current) => {
        const byId = new Map(current.map((hub) => [hub.id, hub]));
        for (const id of data.removed) byId.delete(id);
        for (const hub of data.updates) byId.set(hub.id, hub);
        return [...byId.values()];
      });
    }
    socket.on("connect", watch);
    socket.on("hubs:snapshot", snapshot);
    socket.on("hubs:delta", delta);
    watch();
    return () => {
      socket.off("connect", watch);
      socket.off("hubs:snapshot", snapshot);
      socket.off("hubs:delta", delta);
      if (socket.connected) socket.emit("hubs:watch", false);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible || !previewId) return;
    function watch() {
      if (socket.connected) socket.emit("hub:preview-watch", previewId);
    }
    function update(data: { id: string; hub: HubPreview | null }) {
      if (data.id !== previewId) return;
      setPreview(data.hub);
      if (!data.hub) setPreviewId(null);
    }
    socket.on("connect", watch);
    socket.on("hub:preview", update);
    watch();
    return () => {
      socket.off("connect", watch);
      socket.off("hub:preview", update);
      if (socket.connected) socket.emit("hub:preview-watch", null);
    };
  }, [visible, previewId]);

  const legacyPreview = legacy?.find((hub) => hub.id === previewId && !hub.isPrivate);
  return {
    hubs: legacy ? legacy.map(summarizeLegacyHub) : hubs,
    preview: legacy ? legacyPreview && "variants" in legacyPreview ? legacyPreview : undefined
      : preview?.id === previewId ? preview : undefined,
    setPreviewId,
  };
}
