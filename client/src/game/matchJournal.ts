import { getCardValue, type Card } from "./cards.ts";
import type { GameState, PowerKind } from "./gameTypes";
import type { CardRewardCounts, DiscardRewardCounts, RoundRewardActivity } from "../../../shared/rewardTypes";

type JournalCard = { id: string; points: number; blackKing: boolean };
type HandCard = { playerId: string; card: JournalCard };
type RoundScore = { id: string; score: number; base: number; total: number; left: boolean;
  remainingCards?: number; blackKingsInHand?: number };

export type MatchEvent =
  | { kind: "deal"; isUnranked?: true; players: { id: string; accountId?: string; name: string; isBot?: true; cards: JournalCard[] }[] }
  | { kind: "replace"; playerId: string; added: JournalCard; removed: JournalCard }
  | { kind: "discard"; playerId: string; card: JournalCard; reference: number }
  | { kind: "reaction"; playerId: string; card: JournalCard; reference: number; openedAt: number | null }
  | { kind: "incorrect"; playerId: string; card: JournalCard; reference: number }
  | { kind: "penalty"; playerId: string; card: JournalCard }
  | { kind: "swap"; playerId: string; cards: [HandCard, HandCard] }
  | { kind: "gift"; playerId: string; recipient: string; card: JournalCard }
  | { kind: "power"; playerId: string; power: PowerKind; stage: "start" | "execute" }
  | { kind: "look"; playerId: string; cards: HandCard[] }
  | { kind: "turn-start"; playerId: string }
  | { kind: "dutch"; playerId: string }
  | { kind: "round-result"; scores: RoundScore[]; winners: string[]; announcer: string | null;
      dutchPenalty: boolean; emptyHand?: string | null }
  | { kind: "match-end"; status: "finished" | "interrupted" };

export type JournalEntry = MatchEvent & { matchId?: string; accountId?: string; sequence: number; round: number; at: number;
  recordedAt?: number; validated: true };
export type MatchJournal = { entry: JournalEntry; previous?: MatchJournal };

export function journalCard(card: Card): JournalCard {
  const points = getCardValue(card);
  return { id: card.id, points, blackKing: card.rank === "K" && points === 0 };
}

export function logMatch(state: GameState, at: number, ...events: MatchEvent[]): GameState {
  if (!state.journal && events[0]?.kind !== "deal") return state;
  let journal = state.journal;
  for (const event of events) {
    const accountId = "playerId" in event ? state.players.find(({ id }) => id === event.playerId)?.accountId : undefined;
    journal = {
      entry: { ...event, matchId: state.matchId, accountId, round: state.roundNumber, at,
        ...(event.kind === "reaction" && { recordedAt: Date.now() }),
        sequence: (journal?.entry.sequence ?? 0) + 1, validated: true },
      previous: journal,
    };
  }
  return { ...state, journal };
}

export function logDeal(state: GameState, at: number) {
  return logMatch(state, at, {
    kind: "deal",
    ...(state.isUnranked && { isUnranked: true }),
    players: state.players.map(({ id, accountId, pseudo, cards, isBot }) => ({ id, accountId, isBot, name: pseudo, cards: cards.map(journalCard) })),
  });
}

export function matchEntries(journal?: MatchJournal): JournalEntry[] {
  const entries: JournalEntry[] = [];
  for (let node = journal; node; node = node.previous) entries.push(node.entry);
  return entries.reverse();
}

type DiscardSeries = { playerId: string; length: number };

export function tallyDiscard(previous: DiscardSeries | undefined, playerId: string, counts: DiscardRewardCounts): DiscardSeries {
  const length = previous?.playerId === playerId ? previous.length + 1 : 1;
  counts.discards++;
  if (length === 2) counts.duoSeries++;
  return { playerId, length };
}

export function completedRoundsAfter(journal: MatchJournal | undefined, after: number) {
  const rounds: { number: number; announcer: string | null; emptyHand: string | null;
    scores: Omit<RoundScore, "total">[]; activity: RoundRewardActivity }[] = [];
  let current: (typeof rounds)[number] | undefined;
  let announcerTurns = 0;
  let discardSeries: DiscardSeries | undefined;
  const counts = (id: string): CardRewardCounts =>
    current!.activity.cards[id] ??= { discards: 0, exchanges: 0, blackKings: 0, duoSeries: 0, magnet: 0 };
  for (let node = journal; node && node.entry.round > after; node = node.previous) {
    const { entry } = node;
    if (entry.kind === "round-result") {
      current = {
        number: entry.round,
        announcer: entry.announcer,
        emptyHand: entry.emptyHand ?? null,
        scores: entry.scores.map(({ total: _total, ...score }) => score),
        activity: { cards: Object.create(null), firstDutch: false },
      };
      announcerTurns = 0;
      discardSeries = undefined;
      rounds.push(current);
    } else if (current?.number === entry.round) {
      if (entry.kind === "deal" && entry.isUnranked) {
        rounds.pop();
        current = undefined;
        continue;
      }
      if (entry.kind === "discard" || entry.kind === "reaction") {
        discardSeries = tallyDiscard(discardSeries, entry.playerId, counts(entry.playerId));
      }
      if (entry.kind === "penalty") counts(entry.playerId).magnet++;
      if (entry.kind === "swap") {
        const [one, two] = entry.cards;
        if (one.playerId !== two.playerId) {
          for (const [given, received] of [[one, two], [two, one]]) {
            const tally = counts(given.playerId);
            tally.exchanges++;
            if (received.card.blackKing) tally.blackKings++;
          }
        }
      }
      if (entry.kind === "turn-start" && entry.playerId === current.announcer) {
        current.activity.firstDutch = ++announcerTurns === 1;
      }
    }
  }
  return rounds.reverse().slice(0, 20);
}
