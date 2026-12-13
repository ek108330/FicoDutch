import { matchEntries, type JournalEntry, type MatchJournal } from "./matchJournal";
import type { GameState } from "./gameTypes";

type SavedGame = Omit<GameState, "journal"> & { entries: JournalEntry[] };

export function serializeGame({ journal, ...game }: GameState): SavedGame {
  return { ...game, entries: matchEntries(journal) };
}

export function deserializeGame({ entries, ...game }: SavedGame): GameState {
  let journal: MatchJournal | undefined;
  for (const entry of entries) journal = { entry, previous: journal };
  return { ...game, journal };
}
