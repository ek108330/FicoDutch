export type CardBlockReport = {
  hubId: string;
  round: number;
  turn: number;
  clockVersion: number;
  activePlayerId: string;
  hasDrawn: boolean;
  power: string | null;
  remainingMs: number;
  discardReference: number;
  handVersion: number;
  canPlay: boolean;
  canReact: boolean;
  reactionSpent?: boolean;
  blockedCards: number;
  connection: "host" | "direct" | "relay" | "unavailable";
};
