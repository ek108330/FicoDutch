import { useCallback, useEffect, useRef, useState } from "react";
import { connectHubPeers } from "./hubPeers";
import type { Hub } from "../../../shared/hubTypes";
import { socket } from "./socket";

type MessageListener = (senderId: string, message: unknown) => void;
const noPeers: string[] = [];

export function useHubPeers(hub: Hub | null, playerId: string | undefined, ready: boolean) {
  const transport = useRef<ReturnType<typeof connectHubPeers> | null>(null);
  const listeners = useRef(new Set<MessageListener>());
  const [connected, setConnected] = useState<{ generation: string; ids: string[]; relays: string[] } | null>(null);
  const hubId = hub?.id;
  const hostId = hub?.hostId;
  const serverGame = hub?.authoritative ? hub.gameNumber : undefined;
  const serverScope = useRef<{ hubId: string; game: number } | null>(null);
  const players = hub?.players;
  const local = players?.find(({ id }) => id === playerId && ready);
  const ownVersion = local?.connected ? local.connectionVersion : undefined;
  const host = players?.find(({ id }) => id === hostId && id !== playerId);
  const hostVersion = host?.connected ? host.connectionVersion : undefined;
  const generation = `${hubId}/${hostId}/${playerId}/${ownVersion}/${hostVersion}`;
  const connectedPeers = connected?.generation === generation ? connected.ids : noPeers;
  const relayedPeers = connected?.generation === generation ? connected.relays : noPeers;

  useEffect(() => {
    if (serverGame !== undefined || !hubId || !hostId || !playerId || ownVersion === undefined ||
        (playerId !== hostId && hostVersion === undefined)) return;
    const peers = connectHubPeers(
      hubId,
      hostId,
      playerId,
      ownVersion,
      hostVersion,
      (senderId, message) => { for (const listener of listeners.current) listener(senderId, message); },
      (peerId, isConnected, route) => setConnected((current) => {
        const ids = current?.generation === generation ? current.ids : noPeers;
        const relays = current?.generation === generation ? current.relays : noPeers;
        if (ids.includes(peerId) === isConnected) return current;
        return {
          generation,
          ids: isConnected ? [...ids, peerId] : ids.filter((id) => id !== peerId),
          relays: isConnected && route === "relay" ? [...relays, peerId] : relays.filter((id) => id !== peerId),
        };
      })
    );
    transport.current = peers;
    return () => {
      peers.close();
      transport.current = null;
      setConnected(null);
    };
  }, [generation, hubId, hostId, hostVersion, ownVersion, playerId, serverGame]);

  useEffect(() => {
    if (!hubId || !hostId || serverGame === undefined || !ready || ownVersion === undefined) return;
    serverScope.current = { hubId, game: serverGame };
    function receive({ hubId: id, packet }: { hubId: string; packet: { game: number } }) {
      if (id === hubId && packet.game === serverGame) {
        for (const listener of listeners.current) listener(hostId!, packet);
      }
    }
    function receiveSocial({ hubId: id, game, senderId, message }: { hubId: string; game: number; senderId: string; message: unknown }) {
      if (id === hubId && game === serverGame) {
        for (const listener of listeners.current) listener(senderId, message);
      }
    }
    socket.on("hub:engine-view", receive);
    socket.on("hub:engine-social", receiveSocial);
    return () => {
      serverScope.current = null;
      socket.off("hub:engine-view", receive);
      socket.off("hub:engine-social", receiveSocial);
    };
  }, [hubId, hostId, ownVersion, ready, serverGame]);

  useEffect(() => {
    if (players) transport.current?.syncGuests(players.filter(({ isBot }) => !isBot));
  }, [generation, players]);

  const send = useCallback((peerId: string, message: unknown) => {
    if (serverScope.current) {
      if (!socket.connected) return false;
      socket.emit("hub:engine-command", { ...serverScope.current, recipientId: peerId, message });
      return true;
    }
    return transport.current?.send(peerId, message) ?? false;
  }, []);
  const subscribe = useCallback((onMessage: MessageListener) => {
    listeners.current.add(onMessage);
    return () => { listeners.current.delete(onMessage); };
  }, []);

  return {
    hostConnected: serverGame === undefined ? !!hostId && connectedPeers.includes(hostId) : ready,
    connectedPeers,
    relayedPeers,
    send,
    subscribe,
  };
}
