import { createContext, useCallback, useEffect, useSyncExternalStore } from "react";
import type { Account } from "../../../shared/statistics";
import { avatarPaletteVersion, encodeAvatar, type PixelAvatar } from "../../../shared/pixelAvatar";
import { AccountRequestError, signOut, writePixelAvatar } from "./accountApi";
import { publishPixelAvatar, usePixelAvatar } from "./pixelAvatarDirectory";

type PendingAvatar = { avatar: PixelAvatar; operationId: string };
type AvatarRecord = { server: PixelAvatar; pending?: PendingAvatar; conflict?: PixelAvatar };

export const AvatarOwnerContext = createContext<string | undefined>(undefined);

const knownAccountKey = "ficodutch-avatar-account";
const lockedAccountKey = "ficodutch-avatar-sign-out";
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("ficodutch-avatars") : undefined;
const records = new Map<string, AvatarRecord>();
const listeners = new Set<() => void>();
const syncing = new Set<string>();
let database: Promise<IDBDatabase> | undefined;

function store(id: string, value: AvatarRecord) {
  records.set(id, value);
  for (const listener of listeners) listener();
}

function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("ficodutch-avatars", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("avatars");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Le stockage de l’avatar est bloqué."));
  });
  void database.catch(() => { database = undefined; });
  return database;
}

async function update(id: string, change?: (previous?: AvatarRecord) => AvatarRecord | undefined) {
  const db = await open();
  return new Promise<AvatarRecord | undefined>((resolve, reject) => {
    const tx = db.transaction("avatars", change ? "readwrite" : "readonly");
    const avatars = tx.objectStore("avatars");
    const request = avatars.get(id);
    let value: AvatarRecord | undefined;
    request.onsuccess = () => {
      const current = request.result as AvatarRecord | undefined;
      value = change ? change(current) : current;
      if (change && value && value !== current) avatars.put(value, id);
    };
    tx.oncomplete = () => {
      if (value) store(id, value);
      if (change) channel?.postMessage(id);
      resolve(value);
    };
    tx.onabort = () => reject(tx.error);
  });
}

channel?.addEventListener("message", ({ data }) => {
  if (typeof data === "string" && typeof records.get(data) !== "undefined") void update(data).catch(() => {});
});

export function loadLocalAvatar(id: string) {
  void update(id).catch(() => {});
}

export function cachedAvatarAccount(): Account | undefined {
  try {
    if (localStorage.getItem(lockedAccountKey)) return;
    const account = JSON.parse(localStorage.getItem(knownAccountKey) ?? "null") as Account | null;
    if (account?.id && account.handle && account.name) return account;
  } catch { /* The account can still be opened online. */ }
}

export function rememberAvatarAccount(account: Account) {
  try {
    const { id, name, handle } = account;
    localStorage.setItem(knownAccountKey, JSON.stringify({ id, name, handle }));
  } catch { /* Storage restrictions can disable cold offline access. */ }
  if (account.pixelAvatar) {
    publishPixelAvatar(account.id, account.pixelAvatar);
    void reconcileAvatar(account.id, account.pixelAvatar).catch(() => {});
  }
}

export function lockAvatarAccount(id?: string) {
  localStorage.removeItem(knownAccountKey);
  if (id) localStorage.setItem(lockedAccountKey, id);
}

export function unlockAvatarAccount() {
  try { localStorage.removeItem(lockedAccountKey); } catch { /* Online authentication does not need local storage. */ }
}

export function isAvatarAccountLocked() {
  try { return Boolean(localStorage.getItem(lockedAccountKey)); } catch { return false; }
}

export async function finishOfflineSignOut() {
  if (!isAvatarAccountLocked()) return;
  const id = localStorage.getItem(lockedAccountKey);
  if (!id) return;
  try { await signOut(id); }
  catch (error) { if (!(error instanceof AccountRequestError && error.status === 409)) throw error; }
  // Keep the lock until a new explicit authentication succeeds.
}

function reconcileAvatar(id: string, server: PixelAvatar) {
  return update(id, (record) => {
    if (!record) return { server };
    if (BigInt(server.revision) <= BigInt(record.server.revision)) return record;
    return { ...record, server, ...(record.conflict && { conflict: server }) };
  });
}

export async function queueAvatar(id: string, pixels: Uint8Array, fallback: PixelAvatar) {
  const encoded = encodeAvatar(pixels);
  return update(id, (current = { server: fallback }) => ({ ...current, pending: {
    avatar: { palette: avatarPaletteVersion, pixels: encoded, revision: current.pending?.avatar.revision ?? current.server.revision },
    operationId: crypto.randomUUID(),
  } }));
}

export function chooseAvatar(id: string, keepLocal: boolean) {
  return update(id, (current) => {
    if (!current?.conflict) return current;
    const server = current.conflict;
    return { server, ...(keepLocal && current.pending && { pending: {
      avatar: { ...current.pending.avatar, revision: server.revision }, operationId: crypto.randomUUID(),
    } }) };
  });
}

export async function syncAvatar(id: string, isActive: () => boolean) {
  if (syncing.has(id) || !isActive()) return;
  syncing.add(id);
  try {
    while (isActive()) {
      const record = await update(id);
      const pending = record?.pending;
      if (!pending || record.conflict || !isActive()) return;
      let avatar: PixelAvatar;
      try { ({ avatar } = await writePixelAvatar(id, pending.avatar, pending.operationId)); }
      catch (error) {
        if (error instanceof AccountRequestError && error.status === 412 && error.data?.avatar) {
          const remote = error.data.avatar;
          await update(id, (latest) => latest?.pending && latest.pending.avatar.revision === pending.avatar.revision ?
            { ...latest, server: remote, conflict: remote } : latest);
          publishPixelAvatar(id, remote);
        }
        return;
      }
      await update(id, (latest) => {
        const server = latest && BigInt(latest.server.revision) > BigInt(avatar.revision) ? latest.server : avatar;
        if (!latest?.pending || latest.pending.operationId === pending.operationId) return { server };
        if (latest.pending.avatar.revision !== pending.avatar.revision) return { ...latest, server };
        return { server, pending: { ...latest.pending, avatar: { ...latest.pending.avatar, revision: avatar.revision } } };
      });
      publishPixelAvatar(id, avatar);
    }
  } finally { syncing.delete(id); }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useOwnAvatar(id?: string) {
  const snapshot = useCallback(() => id ? records.get(id) : undefined, [id]);
  const remote = usePixelAvatar(id);
  useEffect(() => {
    if (id) void (remote ? reconcileAvatar(id, remote) : update(id)).catch(() => {});
  }, [id, remote]);
  return useSyncExternalStore(subscribe, snapshot);
}

export function useLocalAvatar(activeId?: string, id?: string) {
  return useSyncExternalStore(subscribe, () => id && id === activeId ? records.get(id) : undefined);
}
