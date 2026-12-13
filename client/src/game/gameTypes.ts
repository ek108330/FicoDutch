import type { Card, CardFace } from "./cards";
import type { HandLayout } from "./handLayout";
import type { GameVariants } from "./variants";
import type { MatchJournal } from "./matchJournal";

export type GamePhase =
  | "dealing"
  | "memorization"
  | "playing"
  | "results";

export type GamePlayer = {
  id: string;
  accountId?: string;
  pseudo: string;
  isBot?: true;
  botMemory?: BotObservation[];
  cards: Card[];
  handVersion: number;
  handLayout?: HandLayout;
  memorizedPositions?: number[];
  revealedMemorizationPositions?: number[];
  memorizationReady?: boolean;
  roundScore: number;
  totalScore: number;
  previousRank?: number;
  scoreHistory: number[];
  hasLeft: boolean;
};

export type CardTarget = { playerId: string; position: number };
export type BotObservation = { playerId: string; slot: number; cardId: string; face: CardFace; followedPublicSwap?: true };
export type PublicCardMove = { kind: "swap"; targets: [CardTarget, CardTarget] } |
  { kind: "gift" | "penalty"; target: CardTarget } |
  { kind: "reaction"; playerId: string; slot: number; face: CardFace } |
  { kind: "bot-discard"; playerId: string; slot?: number; face: CardFace };
export type PowerKind = "look-own" | "look-other" | "blind-swap" | "look-and-swap" | "give-card";
export type SelectedCard = { playerId: string; cardId: string };
export type Power = { kind: PowerKind; selected: SelectedCard[]; pendingSwap?: true };
export type ReactionNotice = { playerId: string; outcome: "played" | "penalty" | "empty-pile" };
export type ReactionState = {
  reference: number;
  presentedAt: number | null;
  played?: boolean;
  notice: ReactionNotice | null;
  recentChanges?: { reference: number; at: number }[];
};
export type Dutch = { announcerId: string; remainingPlayerIds: string[]; announcedAt?: number };
export type VariantProposal = { playerId: string; variant: keyof GameVariants; enabled: boolean };
export type RoundResult = {
  emptyHandPlayerId: string | null;
  dutchAnnouncerId: string | null;
  dutchPenalty: boolean;
  winnerIds: string[];
  gameWinnerIds: string[];
  nextVariants: GameVariants;
  variantProposals?: VariantProposal[];
};

export type Turn = {
  number: number;
  deadline: number;
  drawnCard: Card | null;
  power: Power | null;
  dutchArmed: boolean;
  completed?: { discarded: boolean };
  finalReaction?: true;
};

export type AnonymousProfiles = Record<string, { pseudo: string; avatarStyle: number; rating: number }>;
type TableScores = Record<string, Pick<GamePlayer, "totalScore" | "scoreHistory"> & { displayName?: string; anonymous?: true }>;

export type GameState = {
  deckSeed?: string;
  matchId?: string;
  journal?: MatchJournal;
  roundNumber: number;
  phase: GamePhase;
  phaseDeadline: number | null;
  startingNextRound?: true;
  isUnranked?: true;
  nextRoundUnranked?: true;
  openingPlayerId: string | null;
  players: GamePlayer[];
  anonymousProfiles?: AnonymousProfiles;
  departedScores?: TableScores;
  otherModeScores?: TableScores;
  drawPile: Card[];
  discardPile: Card[];
  currentPlayerId: string | null;
  turn: Turn | null;
  cardMotion?: { id: number; at: number; move: PublicCardMove };
  reaction: ReactionState;
  dutch: Dutch | null;
  result: RoundResult | null;
  variants: GameVariants;
  endThreshold: number | null;
};
