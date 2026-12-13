import type { Account, DirectoryPlayer, MatchStatus, Profile, SavedMatch } from "../../../shared/statistics";
import type { Friendship, FriendsList } from "../../../shared/friends";
import type { RewardKey, Rewards } from "../../../shared/rewardTypes";
import type { PixelAvatar } from "../../../shared/pixelAvatar";
import { SERVER_URL } from "./socket";

export type AccountSession = { enabled: boolean; account: Account | null; tournamentPublicAt?: number; expiresAt?: number; tournamentPilot?: true };
type PersonalSummary = { accountId: string; friends: FriendsList; rewards: Rewards };
export type RecentMatch = { id: string; date: number; status: MatchStatus };

export class AccountRequestError extends Error {
  readonly status: number;
  readonly data?: { avatar?: PixelAvatar };

  constructor(message: string, status: number, data?: { avatar?: PixelAvatar }) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const rememberedAccountKey = "ficodutch-account-handle";

export function rememberedAccountHandle() {
  try { return localStorage.getItem(rememberedAccountKey) ?? ""; }
  catch { return ""; }
}

function rememberAccount(session: AccountSession) {
  try {
    if (session.account) localStorage.setItem(rememberedAccountKey, session.account.handle);
  } catch {
    // Sign-in also works when the browser blocks local storage.
  }
  return session;
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (options?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${SERVER_URL}/api${path}`, {
    credentials: "include",
    ...options,
    headers,
  });
  const data = await response.json();
  if (!response.ok) throw new AccountRequestError(data.error ?? "Cette page est momentanément indisponible.", response.status, data);
  return data as T;
}

type PendingRead = { controller: AbortController; result: Promise<unknown>; readers: number };
const pendingReads = new Map<string, PendingRead>();

function sharedRead<T>(path: string, signal?: AbortSignal, scope = "public"): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const key = `${scope}:${path}`;
  let pending = pendingReads.get(key);
  if (!pending) {
    const controller = new AbortController();
    const started: PendingRead = { controller, result: request(path, { signal: controller.signal }), readers: 0 };
    const forget = () => { if (pendingReads.get(key) === started) pendingReads.delete(key); };
    pendingReads.set(key, started);
    void started.result.then(forget, forget);
    pending = started;
  }
  const shared = pending;
  shared.readers++;
  return new Promise<T>((resolve, reject) => {
    function release() {
      signal?.removeEventListener("abort", cancel);
      shared.readers--;
    }
    function cancel() {
      release();
      reject(signal?.reason);
      queueMicrotask(() => {
        if (shared.readers || pendingReads.get(key) !== shared) return;
        pendingReads.delete(key);
        shared.controller.abort();
      });
    }
    signal?.addEventListener("abort", cancel);
    void shared.result.then((value) => {
      if (signal?.aborted) return;
      release();
      resolve(value as T);
    }, (error) => {
      if (signal?.aborted) return;
      release();
      reject(error);
    });
  });
}

export const readAccount = (signal?: AbortSignal) => request<AccountSession>("/session", { signal }).then(rememberAccount);
export async function readPersonalSummary(accountId: string, signal: AbortSignal) {
  const summary = await sharedRead<PersonalSummary>("/account/summary", signal, accountId);
  if (summary.accountId !== accountId || !summary.friends || !summary.rewards) {
    throw new AccountRequestError("La session a changé.", 401);
  }
  return summary;
}
export const readRewards = (id: string, signal?: AbortSignal) =>
  request<Rewards>(`/players/${encodeURIComponent(id)}/rewards`, { signal });
export const markRewardsSeen = (badges: RewardKey[]) =>
  request<{ viewed: RewardKey[] }>("/account/rewards/seen", {
    method: "POST", body: JSON.stringify({ badges }), keepalive: true,
  });
export const readFriends = (signal?: AbortSignal) => request<FriendsList>("/friends", { signal });
const friendPath = (id: string) => `/friends/${encodeURIComponent(id)}`;
export const readFriendship = (id: string, signal?: AbortSignal) =>
  request<{ relationship: Friendship }>(friendPath(id), { signal });
export const updateFriendship = (id: string, action: "request" | "accept" | "remove") =>
  request<{ relationship: Friendship }>(friendPath(id), action === "remove" ? { method: "DELETE" } :
    { method: "POST", body: JSON.stringify({ action }) });
export const signIn = (handle: string, password: string, create: boolean) =>
  request<AccountSession>(create ? "/accounts" : "/session", {
    method: "POST", body: JSON.stringify({ handle, password }),
  }).then(rememberAccount);
export const signOut = (accountId?: string) => request<AccountSession>("/session", {
  method: "DELETE", ...(accountId && { body: JSON.stringify({ accountId }) }),
});
export const signInTournamentPilot = (code: string) => request<AccountSession>("/session", {
  method: "POST", body: JSON.stringify({ code }),
}).then(rememberAccount);
export const rename = (name: string) => request<AccountSession>("/account", { method: "PATCH", body: JSON.stringify({ name }) });
export const checkNameAvailability = (name: string, signal: AbortSignal) =>
  request<{ available: boolean }>("/account/name-availability?" + new URLSearchParams({ name }), { signal });
export const readPixelAvatars = (ids: string[]) => request<Record<string, PixelAvatar>>(`/avatars?${new URLSearchParams({ ids: ids.join(",") })}`);
export const writePixelAvatar = (accountId: string, avatar: PixelAvatar, operationId: string) =>
  request<{ avatar: PixelAvatar }>("/account/avatar/pixels", {
    method: "PUT", headers: { "If-Match": `"${avatar.revision}"` },
    body: JSON.stringify({ accountId, pixels: avatar.pixels, palette: avatar.palette, operationId }),
  });
export const reportPixelAvatar = (id: string, revision: string, reason: number) =>
  request<{ ok: boolean }>(`/players/${encodeURIComponent(id)}/avatar-report`, {
    method: "POST", body: JSON.stringify({ revision, reason }),
  });
export type AvatarCase = { accountId: string; name: string; avatar: PixelAvatar; reasons: number[]; reports: number };
export const readAvatarCases = (signal: AbortSignal) => request<AvatarCase[]>("/account/avatar-reports", { signal });
export const decideAvatarCase = (id: string, revision: string, action: "dismiss" | "replace") =>
  request<{ decision: string }>(`/account/avatar-reports/${encodeURIComponent(id)}`, {
    method: "PATCH", body: JSON.stringify({ revision, action }),
  });
export function guestMatchToken(id: string) {
  try { return sessionStorage.getItem("ficodutch-match:" + id); }
  catch { return null; }
}
export function rememberGuestMatch(id: string, token: string) {
  try { sessionStorage.setItem("ficodutch-match:" + id, token); }
  catch { /* The browser can block session storage. */ }
}
function matchOptions(id: string, signal?: AbortSignal) {
  const token = guestMatchToken(id);
  return { signal, ...(token && { headers: { "X-FicoDutch-Seat": token } }) };
}
export const readMatch = (id: string, signal?: AbortSignal) =>
  request<SavedMatch>(`/matches/${encodeURIComponent(id)}`, matchOptions(id, signal));
export const readTableSummary = (id: string, signal?: AbortSignal) =>
  request<SavedMatch>(`/matches/${encodeURIComponent(id)}?table=1`, matchOptions(id, signal));
export type DirectorySort = { column: "position" | "name" | "rounds" | "wins" | "rating" | "week"; direction: "asc" | "desc" };
export const readPlayers = (query: string, after: string, sort: DirectorySort, signal?: AbortSignal) =>
  sharedRead<{ players: (DirectoryPlayer & { position: number | null })[]; next: string | null }>(
    "/players?" + new URLSearchParams({ q: query, after, sort: sort.column, direction: sort.direction }), signal);
export const readProfile = (id: string, signal?: AbortSignal) => request<Profile>(`/players/${encodeURIComponent(id)}`, { signal });
export const readPodium = (signal?: AbortSignal) => sharedRead<DirectoryPlayer[]>("/podium", signal);
export const readRecentMatches = (cursor: string | null, signal?: AbortSignal) =>
  request<{ matches: RecentMatch[]; next: string | null }>(
    "/matches/recent" + (cursor ? `?before=${encodeURIComponent(cursor)}` : ""), { signal });

export const matchPath = (id: string) => `/parties/${encodeURIComponent(id)}`;
export const tableSummaryPath = (id: string) => `/bilans/${encodeURIComponent(id)}`;
export const profilePath = (id: string) => `/joueurs/${encodeURIComponent(id)}`;
