import { useCallback, useEffect, useRef } from "react";
import type { HostBackup, HostBackupConfirmation, Hub } from "../../../shared/hubTypes";
import { decodeRoundBackup, encodeRoundBackup, importRoundKey, newRoundKey, type HostRound } from "../game/roundBackup";
import type { useHubPeers } from "./useHubPeers";
import { socket } from "./socket";

type StoredKey = { hubId: string; id: string; raw: string; key: Promise<CryptoKey> };
type Promotion = { hubId: string; gameNumber: number; age: number; keyId: string; bytes: ArrayBuffer };
const keyIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function useHostTransfer(
  hub: Hub | null, playerId: string | undefined, round: HostRound | null, ready: boolean,
  peers: ReturnType<typeof useHubPeers>, restore: (round: HostRound) => void, frozenClock?: number,
) {
  const stored = useRef<StoredKey | null>(null);
  const seq = useRef(0);
  const confirmed = useRef<{ scope: string; versions: Map<string, number> } | null>(null);
  const hubId = hub?.id;
  const hostId = hub?.hostId;
  const gameNumber = hub?.gameNumber;
  const isHost = !!playerId && playerId === hostId;
  const players = hub?.players;
  const hostVersion = players?.find(({ id }) => id === hostId)?.connectionVersion;
  const ownVersion = players?.find(({ id }) => id === playerId)?.connectionVersion;
  const active = !!hub?.gameStarted && !hub.gameFinished && !hub.hostPause;
  const { subscribe, send, connectedPeers } = peers;
  const hasPeer = connectedPeers.length > 0;

  useEffect(() => {
    if (!hubId || !ready || isHost || hostVersion === undefined || ownVersion === undefined) return;
    let active = true;
    let pending: StoredKey | undefined;
    const unsubscribe = subscribe((sender, value) => {
      if (sender !== hostId || !value || typeof value !== "object") return;
      const { type, key, keyId } = value as { type?: string; key?: string; keyId?: string };
      if (type !== "host-transfer-key" || typeof key !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(key) ||
          typeof keyId !== "string" || !keyIdPattern.test(keyId)) return;
      const previous = pending ?? stored.current;
      const candidate = previous?.hubId === hubId && previous.id === keyId && previous.raw === key ? previous :
        { hubId, id: keyId, raw: key, key: importRoundKey(key) };
      pending = candidate;
      void candidate.key.then(() => {
        if (!active || pending !== candidate) return;
        stored.current = candidate;
        if (socket.connected) socket.emit("hub:backup-ready", { hubId, hostId, hostVersion, connectionVersion: ownVersion, keyId });
      }, () => {});
    });
    return () => { active = false; unsubscribe(); };
  }, [hubId, hostId, hostVersion, isHost, ownVersion, ready, subscribe]);

  const keyFor = useCallback((id: string) => {
    if (stored.current?.hubId !== id) {
      const raw = newRoundKey();
      stored.current = { hubId: id, id: crypto.randomUUID(), raw, key: importRoundKey(raw) };
    }
    return stored.current;
  }, []);

  useEffect(() => {
    if (!hubId || !isHost || !ready || hostVersion === undefined || !connectedPeers.length) return;
    const { id: keyId, raw } = keyFor(hubId);
    const scope = `${hubId}/${hostId}/${hostVersion}/${keyId}`;
    if (confirmed.current?.scope !== scope) confirmed.current = { scope, versions: new Map() };
    const { versions } = confirmed.current;
    const recipients = new Map(players?.filter(({ id, connected }) => connected && connectedPeers.includes(id))
      .map(({ id, connectionVersion }) => [id, connectionVersion]));
    for (const id of versions.keys()) {
      if (!players?.some((player) => player.id === id)) versions.delete(id);
    }
    let timer: number | undefined;
    const pending = () => [...recipients].filter(([id, version]) => versions.get(id) !== version);
    const distribute = () => {
      for (const [id] of pending()) send(id, { type: "host-transfer-key", key: raw, keyId });
    };
    const confirm = (receipt: HostBackupConfirmation) => {
      if (receipt.hubId !== hubId || receipt.hostId !== hostId || receipt.hostVersion !== hostVersion ||
          receipt.keyId !== keyId || recipients.get(receipt.playerId) !== receipt.connectionVersion) return;
      versions.set(receipt.playerId, receipt.connectionVersion);
      if (!pending().length) window.clearInterval(timer);
    };
    socket.on("hub:backup-confirmed", confirm);
    if (pending().length) timer = window.setInterval(distribute, 2_500);
    distribute();
    return () => {
      window.clearInterval(timer);
      socket.off("hub:backup-confirmed", confirm);
    };
  }, [connectedPeers, hostId, hostVersion, hubId, isHost, keyFor, players, ready, send]);

  const backup = useCallback(async (current: HostRound, clock?: number): Promise<HostBackup> => {
    if (hostVersion === undefined) throw new Error("Hôte indisponible pour la sauvegarde.");
    const capturedAt = performance.now();
    const sequence = ++seq.current;
    const key = keyFor(current.hubId);
    const bytes = await encodeRoundBackup(current, await key.key, clock ?? capturedAt);
    if (bytes.length > 700_000) throw new Error("La sauvegarde dépasse la taille prise en charge par le relais.");
    return { hubId: current.hubId, gameNumber: current.gameNumber, hostVersion, keyId: key.id,
      sequence, captureAgeMs: performance.now() - capturedAt, bytes };
  }, [hostVersion, keyFor]);

  useEffect(() => {
    if (!active || !isHost || !ready || !hasPeer || !round ||
        round.hubId !== hubId || round.gameNumber !== gameNumber) return;
    let obsolete = false;
    let retry: number | undefined;
    const capturedAt = performance.now();
    void backup(round, frozenClock).then((checkpoint) => {
      function transmit() {
        if (obsolete || !socket.connected) return;
        socket.timeout(4_000).emit("hub:backup-round", { ...checkpoint, captureAgeMs: performance.now() - capturedAt },
          (error: Error | null) => {
            if (error && !obsolete && socket.connected) retry = window.setTimeout(transmit, 1_000);
          });
      }
      transmit();
    }, () => {});
    return () => { obsolete = true; window.clearTimeout(retry); };
  }, [active, backup, frozenClock, gameNumber, hasPeer, hubId, isHost, ready, round]);

  useEffect(() => {
    function promote(message: Promotion) {
      const available = stored.current;
      if (!available || available.hubId !== message.hubId || available.id !== message.keyId) return;
      void available.key.then((key) => decodeRoundBackup(message.hubId, message.gameNumber, message.bytes, key,
        () => performance.now() - message.age)).then(restore, () => {
        console.warn("La sauvegarde de la table n’a pas pu être ouverte.");
      });
    }
    socket.on("hub:promotion", promote);
    return () => { socket.off("hub:promotion", promote); };
  }, [restore]);

  return backup;
}
