import { SERVER_URL } from "./socket";

const guestKey = "ficodutch-guest-session";
type GuestTicket = { token: string; expiresAt?: number };
export type GuestIdentity = GuestTicket & { id: string; name: string; initials: string; expiresAt: number };
let ticket: GuestTicket | undefined;

function readTicket() {
  try { return (JSON.parse(localStorage.getItem(guestKey) ?? "null") as GuestTicket | null) ?? ticket; }
  catch { return ticket; }
}

function saveTicket(value: GuestTicket) {
  ticket = value;
  try { localStorage.setItem(guestKey, JSON.stringify(value)); } catch {}
}

async function loadGuest(signal?: AbortSignal): Promise<GuestIdentity> {
  const saved = readTicket();
  const token = saved?.token && (!saved.expiresAt || saved.expiresAt > Date.now()) ? saved.token
    : Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  saveTicket(saved?.token === token ? saved : { token });
  const response = await fetch(`${SERVER_URL}/api/guest`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }), signal,
  });
  if (!response.ok) throw new Error("Impossible de préparer ta session invité.");
  const identity = { ...await response.json(), token } as GuestIdentity;
  saveTicket({ token, expiresAt: identity.expiresAt });
  return identity;
}

export function readGuest(signal?: AbortSignal) {
  return navigator.locks
    ? navigator.locks.request(guestKey, { signal }, () => loadGuest(signal))
    : loadGuest(signal);
}
