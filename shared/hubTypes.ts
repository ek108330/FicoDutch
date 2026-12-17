import type hubSocial from "./hubSocial.json";
import type hubOptions from "./hubOptions.json";

export type HubStatus = "waiting" | "in-progress" | "full" | "finished";
export type HubOption = keyof typeof hubOptions;
export type BotDifficulty = keyof typeof hubOptions.botDifficulty;
export type HubOptions = Partial<Record<Exclude<HubOption, "botDifficulty">, boolean>> & { botDifficulty?: BotDifficulty };

export type HubPlayer = {
  id: string;
  accountId?: string;
  avatarStyle?: number;
  rating?: number;
  ratingAt?: number;
  initials?: string;
  pseudo: string;
  isHost: boolean;
  isBot?: true;
  namedInHub?: true;
  botIndex?: number;
  canonicalName?: string;
  connected: boolean;
  connectionVersion: number;
  waitingForBot?: true;
  zeroScoreRound?: number;
};

export type HubJoinRequest = Pick<HubPlayer, "id" | "pseudo" | "accountId" | "avatarStyle" | "initials">;

export type Hub = {
  id: string;
  tracked?: true;
  authoritative?: true;
  name: string;
  creatorAvatar?: { id: string; style?: number; initials?: string };
  isPrivate?: true;
  isFriendsOnly?: true;
  isAnonymous?: true;
  botDifficulty?: BotDifficulty;
  isUnranked?: true;
  nextOptions?: HubOptions;
  joinRequests?: HubJoinRequest[];
  hostId: string;
  hostPseudo: string;
  players: HubPlayer[];
  maxPlayers: 6;
  status: HubStatus;
  gameStarted: boolean;
  gameFinished: boolean;
  gameNumber: number;
  gameUiVersion?: 2;
  resultsRound?: number;
  startingRound?: number;
  seatingFriends?: true;
  restartAt?: number;
  restartVariants?: Hub["variants"];
  hostPause: { startedAt: number; until: number; transfer?: true } | null;
  manualPause?: { startedAt: number; resumeAt?: number };
  clockVersion: number;
  roundRating?: { number: number; deltas: Record<string, number> };
  initialCardCounts?: Record<string, number>;
  memorizationEndsAt?: number;
  createdAt: number;
  variants: {
    sixCards: boolean;
    infinitePose: boolean;
    plusMinusOne: boolean;
    jokerPlus: boolean;
  };
  endThreshold: number | null;
};


export type CreateHubRequest = { guestToken?: string; theme?: string };

type HubListingBase = Pick<Hub, "id" | "name" | "creatorAvatar" | "status" | "isFriendsOnly" | "isUnranked">;
type PrivateHubListing = HubListingBase & Pick<Hub, "gameStarted" | "gameFinished"> & { isPrivate: true };
export type HubListing = PrivateHubListing | (HubListingBase & Pick<Hub, "maxPlayers"> & {
  isPrivate?: undefined; playerCount: number; hostAccountId?: string; hasBot: boolean;
});
export type LegacyHubListing = Hub | (PrivateHubListing & { players: [] });
export type HubPreview = HubListingBase & Pick<Hub, "maxPlayers" | "endThreshold" | "variants" | "botDifficulty"> & {
  players: Pick<HubPlayer, "id" | "pseudo" | "isHost" | "isBot" | "namedInHub">[];
};
export type HubDirectorySnapshot = { version: number; hubs: HubListing[] };
export type HubDirectoryDelta = { version: number; updates: HubListing[]; removed: string[] };
export type HubClosed = { hubId: string; successor?: string; deleted?: true };

export type HubSession = { hubId: string; playerId: string; token: string; isHost: boolean; matchId?: string };
export type HubMembership = { hub: Hub; session: HubSession };
export type HubAdmission = { hubId: string; status: "waiting" | "capacity" | "next-round" | "closed" | "refused" | "cancelled" | "invalidated" };
export type HubEnd = { hubId: string; reason: "removed" | "interrupted"; matchId?: string; tableSummary?: boolean };
export type HubEmoji = keyof typeof hubSocial.emojis;
export type LobbyChatContent = { kind: "text"; text: string } | { kind: "emoji"; emoji: HubEmoji };
type LobbySystemMessage = { kind: "system"; action: "joined" | "left" | "disconnected" | "reconnected" | "host" |
  "invitation-sent" | "invitation-refused" | "invitation-cancelled" |
  "admission-requested" | "admission-accepted" | "admission-refused" | "admission-cancelled" };
export type LobbyChatMessage = (LobbyChatContent | LobbySystemMessage) & { id: string; hubId: string; playerId: string; pseudo: string; sentAt: number };
export type LobbyChatPage = { messages: LobbyChatMessage[]; nextBefore: number | null };
export type LobbyChatTyping = { hubId: string; playerId: string; pseudo: string; typing: boolean };
export type LobbyChatStatus = "ok" | "unavailable" | "invalid" | "slow";

export type JoinHubRequest = {
  hubId: string;
  guestToken?: string;
  returnToken?: string;
};

export type HostBackup = { hubId: string; gameNumber: number; hostVersion: number; keyId: string;
  sequence: number; captureAgeMs: number; bytes: Uint8Array };
export type HostBackupConfirmation = { hubId: string; hostId: string; hostVersion: number;
  playerId: string; connectionVersion: number; keyId: string };

export type StartHubRequest = Pick<Hub, "variants" | "endThreshold" | "isAnonymous" | "isUnranked"> & {
  hubId: string;
  cardCounts: Record<string, number>;
  backup?: HostBackup;
};

export type RestartHubRequest = Pick<Hub, "gameNumber" | "variants" | "endThreshold"> & { hubId: string };

export type PeerDescription = {
  type: "offer" | "answer";
  sdp: string;
};

export type PeerSignal = {
  hubId: string;
  senderId: string;
  senderVersion: number;
  recipientVersion: number;
  negotiationId: string;
  description: PeerDescription;
};

export type PeerRelayBody =
  | { type: "offer" | "answer"; publicKey: string }
  | { type: "data"; sequence: number; ciphertext: string };

export type PeerRelaySignal = Omit<PeerSignal, "description"> & { body: PeerRelayBody };
