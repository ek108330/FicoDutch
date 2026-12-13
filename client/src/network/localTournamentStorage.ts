import type { Account } from "../../../shared/statistics";
import { tournamentEngineVersion } from "../../../shared/tournamentLocalProtocol";
import type { LocalProof, SignedPermit } from "../game/localTournament";
import { request } from "./accountApi";
import type { TournamentAttempt, TournamentSnapshot } from "./tournamentApi";

type Device = { key: CryptoKey; publicKey: string };
export type SavedTournament = { account: Account; expiresAt: number; snapshot: TournamentSnapshot; savedAt: number };
export type SavedAttempt = {
  id: string;
  owner: string;
  signed: SignedPermit;
  startedAt?: number;
  checkpointAt?: number;
  elapsed?: number;
  actions?: LocalProof["actions"];
  proof?: LocalProof;
  result?: TournamentAttempt;
  submitted?: "official" | "late" | "invalid";
};

const changed = "ficodutch:local-tournament";
let open: Promise<IDBDatabase> | undefined;

function database() {
  open ??= new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("noknokdutch-tournament", 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore("metadata");
      opening.result.createObjectStore("attempts", { keyPath: "id" }).createIndex("owner", "owner");
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => { open = undefined; reject(opening.error); };
  });
  return open;
}

async function transaction<T>(name: string, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const operation = work(tx.objectStore(name));
    tx.oncomplete = () => resolve(operation.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function notifyTournamentStorage() { window.dispatchEvent(new Event(changed)); }
export function watchTournamentStorage(update: () => void) {
  window.addEventListener(changed, update);
  return () => window.removeEventListener(changed, update);
}

export function saveTournamentSnapshot(account: Account, expiresAt: number, snapshot: TournamentSnapshot) {
  return transaction("metadata", "readwrite", (store) =>
    store.put({ account, expiresAt, snapshot, savedAt: Date.now() } satisfies SavedTournament, account.id));
}

export function readTournamentSnapshot(owner: string) {
  return transaction<SavedTournament | undefined>("metadata", "readonly", (store) => store.get(owner));
}

export function readLocalAttempts(owner: string) {
  return transaction<SavedAttempt[]>("attempts", "readonly", (store) => store.index("owner").getAll(owner));
}

export function saveLocalAttempt(attempt: SavedAttempt) {
  return transaction("attempts", "readwrite", (store) => store.put(attempt));
}

// Keep one browser context in charge of each persistent match and signing key.
export function lockTournament<T>(scope: string, task: () => Promise<T>) {
  return navigator.locks.request(`noknokdutch-tournament:${scope}`, task);
}

const encode = (input: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(input)))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

function device() {
  return lockTournament("key", async () => {
    const stored = await transaction<Device | undefined>("metadata", "readonly", (store) => store.get("device"));
    if (stored) return stored;
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const value = { key: pair.privateKey, publicKey: encode(await crypto.subtle.exportKey("spki", pair.publicKey)) };
    await transaction("metadata", "readwrite", (store) => store.put(value, "device"));
    return value;
  });
}

export function prepareLocalTournament(owner: string) {
  return lockTournament(`prepare:${owner}`, async () => {
    const { publicKey } = await device();
    const answer = await request<{ now: number; permits: SignedPermit[] }>("/tournament/local/prepare", {
      method: "POST", body: JSON.stringify({ device: publicKey, version: tournamentEngineVersion }),
    });
    const existing = new Set((await readLocalAttempts(owner)).map(({ id }) => id));
    for (const signed of answer.permits) {
      if (signed.permit.player.id !== owner || existing.has(signed.permit.id)) continue;
      const { id } = signed.permit;
      // add() preserves a checkpoint written concurrently with another response.
      await transaction("attempts", "readwrite", (store) => store.add({ id, owner, signed } satisfies SavedAttempt));
    }
    notifyTournamentStorage();
  });
}

export async function syncLocalTournament(owner: string, signal: AbortSignal) {
  return lockTournament(`sync:${owner}`, async () => {
    const queue = (await readLocalAttempts(owner)).filter(({ proof, submitted }) => proof && !submitted)
      .sort((a, b) => a.signed.permit.closesAt - b.signed.permit.closesAt || a.signed.permit.number - b.signed.permit.number);
    if (!queue.length) return;
    const { key } = await device();
    for (const entry of queue) {
      signal.throwIfAborted();
      const { token } = entry.signed;
      const journal = JSON.stringify(entry.proof);
      const signature = encode(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key,
        new TextEncoder().encode(`${token}\n${journal}`)));
      const reply = await request<{ status: SavedAttempt["submitted"]; result: TournamentAttempt["result"] }>(
        "/tournament/local/result", { method: "POST", body: JSON.stringify({ token, journal, signature }), signal });
      if (reply.status !== "official" && reply.status !== "late" && reply.status !== "invalid") return;
      await saveLocalAttempt({ ...entry, submitted: reply.status, proof: undefined, actions: undefined,
        result: entry.result && { ...entry.result, result: reply.result ?? entry.result.result } });
      notifyTournamentStorage();
    }
  });
}
