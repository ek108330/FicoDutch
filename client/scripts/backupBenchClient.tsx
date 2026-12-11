import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Hub, HubMembership } from "../../shared/hubTypes";
import { createRound } from "../src/game/createRound";
import type { HostRound } from "../src/game/roundBackup";
import { socket } from "../src/network/socket";
import { useHostTransfer } from "../src/network/useHostTransfer";
import { useHubPeers } from "../src/network/useHubPeers";

type Count = { messages: number; bytes: number };
type Bench = {
  hubId: string; connections: number;
  start: () => Promise<boolean>; change: (version: number) => void; reset: () => void; counters: () => Record<string, Count>;
};
declare global { interface Window { backupBench?: Bench } }

const params = new URLSearchParams(location.search);
const forceRelay = params.has("relay");
const host = params.has("host");
let counts: Record<string, Count> = {};
const encoder = new TextEncoder();
function count(label: string, size: number, attachment = false) {
  const entry = counts[label] ??= { messages: 0, bytes: 0 };
  if (!attachment) entry.messages++;
  entry.bytes += size;
}

const NativePeer = window.RTCPeerConnection;
window.RTCPeerConnection = class extends NativePeer {
  constructor(configuration?: RTCConfiguration) {
    super({ ...configuration, iceServers: [] });
  }
  createOffer(options?: RTCOfferOptions) {
    return forceRelay ? new Promise<RTCSessionDescriptionInit>(() => {}) : super.createOffer(options);
  }
};
const send = RTCDataChannel.prototype.send;
RTCDataChannel.prototype.send = function (data: string | Blob | ArrayBuffer | ArrayBufferView) {
  if (typeof data === "string" && data.startsWith('{"type":"host-transfer-key"')) count("direct:key", encoder.encode(data).byteLength);
  Reflect.apply(send, this, [data]);
};

function watchPackets() {
  let outboundAck = new Set<string>();
  const track = (event: "packet" | "packetCreate", direction: "server-in" | "server-out") => {
    let binary = "";
    socket.io.engine.on(event, ({ type, data }: { type: string; data?: string | ArrayBufferView | ArrayBuffer | Blob }) => {
      if (type !== "message") return;
      if (typeof data !== "string") {
        if (binary) count(binary, data instanceof Blob ? data.size : data?.byteLength ?? 0, true);
        binary = "";
        return;
      }
      binary = "";
      const ack = /^3(\d+)\[/.exec(data)?.[1];
      if (direction === "server-out" && ack && outboundAck.delete(ack)) {
        count(`${direction}:snapshot-ack`, encoder.encode(data).byteLength + 1);
        return;
      }
      const header = /^([25])(?:\d+-)?(\d*)\["([^"]+)"/.exec(data);
      if (!header) return;
      const [, kind, id, name] = header;
      if (name === "hub:backup-round" && direction === "server-in" && id) outboundAck.add(id);
      if (!/^hub:backup-/.test(name) && !(name === "hub:peer-relay" && data.includes('"ciphertext"'))) return;
      const label = `${direction}:${name}`;
      count(label, encoder.encode(data).byteLength + 1);
      if (kind === "5") binary = label;
    });
  };
  track("packet", "server-out");
  track("packetCreate", "server-in");
  return () => { counts = {}; outboundAck = new Set(); };
}

export function BackupBench() {
  const [hub, storeHub] = useState<Hub | null>(null);
  const [playerId, setPlayerId] = useState<string>();
  const [round, setRound] = useState<HostRound | null>(null);
  const reset = useRef(() => { counts = {}; });
  const peers = useHubPeers(hub, playerId, true);
  const backup = useHostTransfer(hub, playerId, round, true, peers, setRound);

  useEffect(() => {
    const accept = ({ hub, session }: HubMembership) => { storeHub(hub); setPlayerId(session.playerId); };
    socket.on("hub:created", accept);
    socket.on("hub:joined", accept);
    socket.on("hub:state", storeHub);
    const guestToken = params.get("guest");
    socket.once("connect", () => {
      if (host) socket.emit("hub:create", { guestToken });
      else socket.emit("hub:join", { hubId: params.get("hub"), guestToken });
    });
    socket.on("connect_error", (error) => console.error("Connexion de mesure", error.message));
    socket.on("hub:error", (error) => console.error("Hub de mesure", error));
    socket.connect();
    reset.current = watchPackets();
    return () => { socket.disconnect(); };
  }, []);

  useEffect(() => {
    if (!hub || !playerId) return;
    window.backupBench = {
      hubId: hub.id,
      connections: peers.connectedPeers.length,
      start: async () => {
        const state = createRound(hub.players.map(({ id, pseudo }) => ({ id, pseudo })),
          hub.variants, hub.endThreshold);
        const current = { hubId: hub.id, gameNumber: hub.gameNumber, state };
        setRound(current);
        return socket.timeout(4000).emitWithAck("hub:start", { hubId: hub.id, variants: hub.variants, endThreshold: hub.endThreshold,
          cardCounts: Object.fromEntries(state.players.map(({ id, cards }) => [id, cards.length])),
          backup: await backup(current),
        });
      },
      change: (version) => setRound((current) => current && ({ ...current, state: {
        ...current.state, phase: "playing", reaction: { ...current.state.reaction, reference: version },
      } })),
      reset: reset.current,
      counters: () => counts,
    };
  }, [backup, hub, peers.connectedPeers.length, playerId]);

  return null;
}

createRoot(document.getElementById("bench")!).render(<BackupBench />);
