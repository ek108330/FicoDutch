import type { BotDifficulty, Hub, HubPlayer } from "../../../shared/hubTypes";
import { DEFAULT_BOT_DIFFICULTY } from "../../../shared/botDifficulty";
import { DEFAULT_VARIANTS } from "../game/variants";
import type { MatchStatus } from "../../../shared/statistics";
import { request, AccountRequestError } from "./accountApi";
import type { serializeGame } from "../game/gamePersistence";
import type { completedRoundsAfter } from "../game/matchJournal";
import type { matchStatistics } from "../game/matchStatistics";

export type OfflineIdentity = { id: string; name: string; avatarStyle?: number; accountId?: string };
export type OfflineTable = {
  localOnly?: boolean;
  hub: Hub;
  owner: OfflineIdentity;
  game?: ReturnType<typeof serializeGame>;
  firstDeadline?: number;
  savedClock?: number;
  roundBotDifficulty?: BotDifficulty;
  playedBotDifficulty?: { round: number; engine: BotDifficulty };
};
export type OfflineResult = {
  id: string;
  ownerId?: string;
  startedAt: number;
  endedAt: number;
  players: Pick<Hub["players"][number], "id" | "pseudo" | "isBot">[];
  status: MatchStatus;
  report: ReturnType<typeof matchStatistics>;
  rounds: ReturnType<typeof completedRoundsAfter>;
  lastRoundBotDifficulty?: BotDifficulty;
};
export type SavedHandoff = {
  hubId: string;
  gameNumber: number;
  state: ReturnType<typeof serializeGame>;
  clock: number;
};

export function makeOfflineTable(owner: OfflineIdentity): OfflineTable {
  const player: HubPlayer = { id: owner.id, pseudo: owner.name, isHost: true, connected: true,
    accountId: owner.accountId, avatarStyle: owner.avatarStyle, connectionVersion: 1 };
  return { owner, hub: { id: crypto.randomUUID(), name: `Hub de ${owner.name}`, hostId: player.id, hostPseudo: player.pseudo,
    players: [player], maxPlayers: 6, status: "waiting", gameStarted: false, gameFinished: false, gameNumber: 1,
    createdAt: Date.now(), variants: DEFAULT_VARIANTS, endThreshold: 100, botDifficulty: DEFAULT_BOT_DIFFICULTY,
    clockVersion: 0, hostPause: null } };
}

const database = "noknokdutch-offline";
const identityKey = "noknokdutch-offline-player";
const guestKey = "noknokdutch-offline-guest";
let open: Promise<IDBDatabase> | undefined;

function openDatabase() {
  if (open) return open;
  open = new Promise((resolve, reject) => {
    const opening = indexedDB.open(database, 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore("tables");
      opening.result.createObjectStore("results", { keyPath: "id" });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  void open.catch(() => { open = undefined; });
  return open;
}

async function transaction<T>(names: string | string[], mode: IDBTransactionMode, operation: (tx: IDBTransaction) => IDBRequest<T>) {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(names, mode);
    const result = operation(tx);
    tx.oncomplete = () => resolve(result.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function readOfflineTable() {
  return transaction<OfflineTable | undefined>("tables", "readonly", (tx) => tx.objectStore("tables").get("current"));
}

export function saveOfflineTable(table: OfflineTable) {
  return transaction("tables", "readwrite", (tx) => tx.objectStore("tables").put(table, "current"));
}

export function saveHandoff(value: SavedHandoff) {
  return transaction("tables", "readwrite", (tx) => tx.objectStore("tables").put(value, "handoff"));
}

export function readHandoff() {
  return transaction<SavedHandoff | undefined>("tables", "readonly", (tx) => tx.objectStore("tables").get("handoff"));
}

export function clearHandoff() {
  return transaction("tables", "readwrite", (tx) => tx.objectStore("tables").delete("handoff"));
}

export function closeOfflineTable(table?: OfflineTable, result?: OfflineResult) {
  return transaction(["tables", "results"], "readwrite", (tx) => {
    if (result) tx.objectStore("results").put(result);
    const tables = tx.objectStore("tables");
    if (table) tables.put(table, "current");
    else tables.delete("current");
    return tables.count();
  });
}

export function rememberOfflineIdentity(account: OfflineIdentity | null) {
  try {
    if (account) localStorage.setItem(identityKey, JSON.stringify(account));
    else localStorage.removeItem(identityKey);
  } catch { /* The active session remains usable. */ }
}

export function offlineIdentity(): OfflineIdentity {
  try {
    const saved: OfflineIdentity | null = JSON.parse(localStorage.getItem(identityKey) ?? "null");
    if (saved?.id && saved.name) return saved;
  } catch { /* Generate an identity if the saved value cannot be read. */ }
  return offlineGuest();
}

export function offlineGuest(): OfflineIdentity {
  try {
    const saved: OfflineIdentity | null = JSON.parse(localStorage.getItem(guestKey) ?? "null");
    if (saved?.id && saved.name) return saved;
  } catch { /* Regenerate an identity for this session. */ }
  const id = crypto.randomUUID();
  const guest = { id, name: `Invité ${id.slice(0, 4).toUpperCase()}` };
  try { localStorage.setItem(guestKey, JSON.stringify(guest)); } catch {}
  return guest;
}

export async function syncOfflineResults(accountId: string, signal: AbortSignal) {
  const results = await transaction<OfflineResult[]>("results", "readonly", (tx) => tx.objectStore("results").getAll());
  for (const result of results) {
    if (signal.aborted) break;
    if (result.ownerId !== accountId) continue;
    try {
      await request("/matches/offline", { method: "POST", body: JSON.stringify(result), signal });
      await transaction("results", "readwrite", (tx) => tx.objectStore("results").delete(result.id));
    } catch (error) {
      if (error instanceof AccountRequestError && error.status === 422) continue;
      break;
    }
  }
}

export async function linkGuestResults(playerId: string, accountId: string) {
  await transaction("results", "readwrite", (tx) => {
    const store = tx.objectStore("results");
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      const result: OfflineResult = current.value;
      if (!result.ownerId && result.players.some(({ id, isBot }) => id === playerId && !isBot)) {
        current.update({ ...result, ownerId: accountId });
      }
      current.continue();
    };
    return cursor;
  });
}

export async function hasGuestResults(playerId: string) {
  const results = await transaction<OfflineResult[]>("results", "readonly", (tx) => tx.objectStore("results").getAll());
  return results.some((result) => !result.ownerId && result.players.some(({ id, isBot }) => id === playerId && !isBot));
}
