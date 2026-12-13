import { useCallback, useSyncExternalStore } from "react";
import { decodeAvatar, type PixelAvatar } from "../../../shared/pixelAvatar";
import { readPixelAvatars } from "./accountApi";
import { socket } from "./socket";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const avatars = new Map<string, PixelAvatar>();
const subscribers = new Map<string, Set<() => void>>();
const ages = new Map<string, number>();
const pending = new Set<string>();
let scheduled: ReturnType<typeof setTimeout> | undefined;

export function publishPixelAvatar(id: string, avatar: PixelAvatar) {
  if (!/^\d{1,19}$/.test(avatar.revision) || !decodeAvatar(avatar.pixels, avatar.palette)) return;
  const previous = avatars.get(id);
  if (previous && BigInt(previous.revision) >= BigInt(avatar.revision)) return;
  avatars.set(id, avatar);
  if (avatars.size > 512) {
    for (const key of avatars.keys()) {
      if (!subscribers.has(key)) { avatars.delete(key); ages.delete(key); break; }
    }
  }
  for (const subscriber of subscribers.get(id) ?? []) subscriber();
}

function updateSubscriptions() {
  scheduled = undefined;
  const ids = [...subscribers.keys()];
  if (socket.connected) socket.emit("avatar:watch", ids.slice(0, 64));
  const toRead = ids.filter((id) => !pending.has(id) && Date.now() - (ages.get(id) ?? 0) > 30_000);
  for (let offset = 0; offset < toRead.length; offset += 64) {
    const batch = toRead.slice(offset, offset + 64);
    batch.forEach((id) => pending.add(id));
    void readPixelAvatars(batch).then((fresh) => {
      batch.forEach((id) => { if (fresh[id]) ages.set(id, Date.now()); });
      for (const [id, avatar] of Object.entries(fresh)) publishPixelAvatar(id, avatar);
    }).catch(() => {}).finally(() => batch.forEach((id) => pending.delete(id)));
  }
}

function schedule() {
  scheduled ??= setTimeout(updateSubscriptions, 25);
}

function refresh() {
  for (const id of subscribers.keys()) ages.delete(id);
  schedule();
}

socket.on("avatar:updated", publishPixelAvatar);
socket.on("connect", refresh);
window.addEventListener("online", refresh);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

function subscribe(id: string | undefined, callback: () => void) {
  if (!id || !uuid.test(id)) return () => {};
  const listeners = subscribers.get(id) ?? new Set();
  listeners.add(callback);
  subscribers.set(id, listeners);
  schedule();
  return () => {
    listeners.delete(callback);
    if (!listeners.size) subscribers.delete(id);
    schedule();
  };
}

export function usePixelAvatar(id?: string) {
  const register = useCallback((callback: () => void) => subscribe(id, callback), [id]);
  return useSyncExternalStore(register, () => id ? avatars.get(id) : undefined);
}
