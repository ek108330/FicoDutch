import { tournamentNotifications } from "../../shared/tournamentNotifications";

import { lazy, useState, useEffect, useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { GAME_CONFIG, hubStatusLabels } from "./config/gameConfig";
import { updateHomeLayout } from "./config/homeLayout";
import { tutorialChapterIds, tutorialChaptersByName, tutorialPath } from "./config/tutorialRoutes";
import { hubPlayerName, PersonalThemeContext, readPersonalTheme, savePersonalTheme,
  type PersonalTheme } from "./config/personalTheme";
import { BookOpen, Plus, Settings, X } from "lucide-react";
import "./App.css";
import { socket, connectToServer, disconnectFromServer } from "./network/socket";
import { useHubDirectory } from "./network/useHubDirectory";
import { useHubPeers } from "./network/useHubPeers";
import { useHostTransfer } from "./network/useHostTransfer";
import { readHubReturnToken, readHubSession, saveHubSession } from "./network/hubSession";
import { readGuest, type GuestIdentity } from "./network/guestIdentity";
import { serverNow, syncServerClock } from "./network/serverClock";
import type { Hub, HubAdmission, HubClosed, HubEnd, HubListing, HubMembership, HubSession, LegacyHubListing, LobbyChatMessage, RestartHubRequest, StartHubRequest } from "../../shared/hubTypes";
import type { GameState } from "./game/gameTypes";
import type { FriendHubInvitation, FriendPresence } from "../../shared/friends";
import type { RewardRound } from "../../shared/rewardTypes";
import { createRound } from "./game/createRound";
import { anonymousThemeName, dealAnonymousProfiles } from "./game/anonymousProfiles";
import { resumeGameClock, shiftGameClock } from "./game/gameClock";
import { deserializeGame, serializeGame } from "./game/gamePersistence";
import { scheduleNextRound } from "./game/roundCycle";
import { applyDepartures } from "./game/turn";
import type { UpdateHostRound } from "./game/useRoundTurn";
import GameSettings from "./ui/GameSettings";
import { InterruptConfirmation } from "./ui/HubManagement";
import HubLobby from "./ui/HubLobby";
import HubPreview from "./ui/HubPreview";
import HubName from "./ui/HubName";
import HomeActivity from "./ui/HomeActivity";
import HomeLogo from "./ui/HomeLogo";
import HomeThemes from "./ui/HomeThemes";
import PlayerAvatar from "./ui/PlayerAvatar";
import Link from "./ui/ScreenLink";
import type { AvatarLeaveGuard } from "./ui/AvatarEditor";
import DeferredScreen from "./ui/DeferredScreen";
import { useGameAudio } from "./ui/useGameAudio";
import { useGameHaptics } from "./ui/useGameHaptics";
import AccountScreen from "./ui/AccountScreen";
import FriendsPanel from "./ui/FriendsPanel";
import { useFriends } from "./network/useFriends";
import { useRewards } from "./network/useRewards";
import { RewardDot } from "./ui/RewardDot";
import { RewardUnlocked } from "./ui/RewardBadge";
import FriendHubInvitations from "./ui/FriendHubInvitations";
import { guestMatchToken, matchPath, readAccount, readMatch, rememberGuestMatch, signOut, tableSummaryPath, type AccountSession } from "./network/accountApi";
import { AvatarOwnerContext, cachedAvatarAccount, finishOfflineSignOut, isAvatarAccountLocked, loadLocalAvatar, lockAvatarAccount,
  rememberAvatarAccount, syncAvatar, unlockAvatarAccount } from "./network/offlineAvatars";
import { completedRoundsAfter, logDeal, logMatch, matchEntries } from "./game/matchJournal";
import type { HostRound } from "./game/roundBackup";
import { matchStatistics } from "./game/matchStatistics";
import { tournamentPath, useTournament } from "./network/tournamentApi";
import { readTournamentSnapshot, saveTournamentSnapshot, syncLocalTournament, watchTournamentStorage,
  type SavedTournament } from "./network/localTournamentStorage";
import { TournamentHomeTile, TournamentMedal } from "./ui/TournamentTiles";
import { TournamentMedalContext } from "./ui/tournamentPresentation";
import { TournamentPilotSignIn } from "./ui/TournamentPilotAccess";
import { clearHandoff, hasGuestResults, linkGuestResults, makeOfflineTable, offlineGuest, offlineIdentity, readHandoff, readOfflineTable,
  rememberOfflineIdentity, saveHandoff, syncOfflineResults, type OfflineTable } from "./network/offlineGames";

const loadRoundScreen = () => import("./ui/RoundScreen");
const loadArchive = () => import("./ui/MatchArchive");
const RoundScreen = lazy(loadRoundScreen);
const TutorialScreen = lazy(() => import("./ui/TutorialScreen"));
const MatchArchive = lazy(() => loadArchive().then(({ MatchArchive }) => ({ default: MatchArchive })));
const PlayersDirectory = lazy(() => loadArchive().then(({ PlayersDirectory }) => ({ default: PlayersDirectory })));
const PublicProfile = lazy(() => loadArchive().then(({ PublicProfile }) => ({ default: PublicProfile })));
const RecentMatches = lazy(() => loadArchive().then(({ RecentMatches }) => ({ default: RecentMatches })));
const RewardsScreen = lazy(() => loadArchive().then(({ RewardsScreen }) => ({ default: RewardsScreen })));
const TournamentScreen = lazy(() => import("./ui/TournamentScreen"));
const OfflineHub = lazy(() => import("./ui/OfflineHub"));

type CurrentHub = Hub & { memorizationDeadline?: number; pauseDeadline?: number; manualResumeDeadline?: number;
  manualPauseClock?: number; restartDeadline?: number };
const registrationPath = "/compte/inscription";
const guestModeKey = "ficodutch-guest-mode";
const tutorialProgressKey = "ficodutch-tutorial-progress";
const tutorialHiddenKey = "ficodutch-tutorial-hidden";
const deviceOnline = () => (window as Window & { noknokDutchNativeOnline?: boolean }).noknokDutchNativeOnline ?? navigator.onLine;

function readTutorialProgress(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(tutorialProgressKey) ?? "[]");
    return Array.isArray(saved) ? tutorialChapterIds.filter((id) => saved.includes(id) ||
      (saved.includes("variantes") && (id === tutorialChaptersByName.neighbors || id === tutorialChaptersByName.infinite))) : [];
  } catch { return []; }
}

function prepareGame(hub: Hub) {
  const initial = createRound(hub.players.map(({ id, pseudo, accountId, isBot }) => ({ id, pseudo, accountId, isBot, totalScore: 0 })),
    hub.variants, hub.endThreshold, 1, Math.random, true);
  const state = { ...initial, isUnranked: hub.isUnranked,
    ...(hub.isAnonymous && { anonymousProfiles: dealAnonymousProfiles(initial.players) }) };
  return logDeal({ ...state, matchId: `${hub.id}:${hub.gameNumber}` }, performance.now());
}

function matchClosure(round: HostRound, hub: Hub, status: "finished" | "interrupted") {
  const { state, previousGames } = round;
  const journal = logMatch(state, performance.now(), { kind: "match-end", status }).journal;
  return {
    report: matchStatistics(journal, state.isUnranked ? "interrupted" : status),
    rounds: completedRoundsAfter(state.journal, hub.roundRating?.number ?? 0),
    ...(previousGames?.length && { table: matchStatistics(journal, "interrupted", false, previousGames) }),
  };
}

function routeId(path: string, prefix: string) {
  if (!path.startsWith(prefix)) return undefined;
  try { return decodeURIComponent(path.slice(prefix.length)); }
  catch { return undefined; }
}

function App() {
  const [guest, setGuest] = useState<GuestIdentity>();
  const [guestMode, setGuestMode] = useState(() => sessionStorage.getItem(guestModeKey) === "1");
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const leaveTableDialog = useRef<HTMLDialogElement>(null);
  const leaveTableAction = useRef<() => Promise<boolean>>(null);
  const [leavingTable, setLeavingTable] = useState(false);
  const [leaveTableError, setLeaveTableError] = useState("");
  const themeDialog = useRef<HTMLDialogElement>(null);
  const [pendingAdmission, setPendingAdmission] = useState<{ hubId: string; status: "waiting" | "capacity" | "next-round" } | null>(null);
  const [currentHub, setCurrentHub] = useState<CurrentHub | null>(null);
  const [session, setSession] = useState(readHubSession);
  const [networkReady, setNetworkReady] = useState(false);
  const [onlineSignal, setOnlineSignal] = useState(deviceOnline);
  const [serverUnavailable, setServerUnavailable] = useState(false);
  const offlineAvailable = !networkReady && (!onlineSignal || serverUnavailable);
  const [offlineMode, setOfflineMode] = useState(false);
  const [offlineModePending, setOfflineModePending] = useState(false);
  const [offlineTable, setOfflineTable] = useState<OfflineTable>();
  const [legacyOffline, setLegacyOffline] = useState(false);
  const offlineEndGame = useRef<(() => Promise<boolean>) | null>(null);
  const [offlineScene, setOfflineScene] = useState<"menu" | "game" | "score">("menu");
  const [guestResults, setGuestResults] = useState<string>();
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [hostRound, setHostRound] = useState<HostRound | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [accountSession, setAccountSession] = useState<AccountSession>();
  const [cachedAccount, setCachedAccount] = useState(cachedAvatarAccount);
  const avatarGuard = useRef<AvatarLeaveGuard>(null);
  const accountVersion = useRef(0);
  const [path, setPath] = useState(() => window.location.pathname);
  const [scoreRound, setScoreRound] = useState<RewardRound | null>(null);
  const [tournamentAudio, setTournamentAudio] = useState<"game" | "score" | null>(null);
  const atGame = path === "/" && currentHub?.gameStarted;
  const activeMatchId = currentHub?.gameStarted ? `${currentHub.id}:${currentHub.gameNumber}` : undefined;
  const inHub = !!currentHub;
  const isHubResult = atGame && scoreRound?.matchId === activeMatchId;
  const isTournamentResult = path === tournamentPath && scoreRound?.matchId.startsWith("tournoi:");
  const visibleScoreRound = isHubResult || isTournamentResult ? scoreRound : null;
  const { musicVolume, effectsVolume, changeMusicVolume, changeEffectsVolume, playSound, playCue } =
    useGameAudio(offlineTable ? offlineScene : atGame ? visibleScoreRound ? "score" : "game"
      : path === tournamentPath && tournamentAudio ? tournamentAudio : "menu", inHub || !!offlineTable);
  useEffect(() => {
    if (inHub) void loadRoundScreen().catch(() => {});
  }, [inHub]);
  const { hapticsEnabled, changeHapticsEnabled, vibrate } = useGameHaptics();
  const [tutorialProgress, setTutorialProgress] = useState(readTutorialProgress);
  const [tutorialHidden, setTutorialHidden] = useState(() => localStorage.getItem(tutorialHiddenKey) === "1");
  const showTutorial = path === tutorialPath || path.startsWith(`${tutorialPath}/`);
  const pathRef = useRef(path);
  const sealed = useRef<string>(null);
  const hubRef = useRef<CurrentHub | null>(null);
  const sessionRef = useRef(session);
  const readyRef = useRef(false);
  const hostRoundRef = useRef<HostRound | null>(null);
  const pausedAt = useRef<number | null>(null);
  const leaving = useRef(false);
  const startingRound = useRef(false);
  const playerId = session?.playerId;
  const account = accountSession?.account ?? null;
  const accountForEditor = account ?? (offlineAvailable ? cachedAccount : undefined);
  const avatarOwner = accountForEditor?.id;
  useEffect(() => { if (avatarOwner) loadLocalAvatar(avatarOwner); }, [avatarOwner]);
  const canEditOnline = !!account && onlineSignal && !serverUnavailable;
  const avatarSyncAccount = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    avatarSyncAccount.current = canEditOnline ? account?.id : undefined;
    return () => { avatarSyncAccount.current = undefined; };
  }, [account?.id, canEditOnline]);
  const startAvatarSync = useCallback(() => {
    const id = avatarSyncAccount.current;
    if (id) void syncAvatar(id, () => avatarSyncAccount.current === id && deviceOnline() && !isAvatarAccountLocked()).catch(() => {});
  }, []);
  useEffect(() => {
    if (!account?.id || !canEditOnline) return;
    startAvatarSync();
    const retry = window.setInterval(startAvatarSync, 20_000);
    const whenVisible = () => { if (!document.hidden) startAvatarSync(); };
    document.addEventListener("visibilitychange", whenVisible);
    return () => { window.clearInterval(retry); document.removeEventListener("visibilitychange", whenVisible); };
  }, [account?.id, canEditOnline, startAvatarSync]);
  const [isAndroid, setIsAndroid] = useState(() => "noknokDutchNativeOnline" in window || import.meta.env.MODE === "android");
  const [cachedTournament, setCachedTournament] = useState<SavedTournament>();
  const cachedTournamentOwner = isAndroid ? account?.id ?? (!accountSession && offlineAvailable ? offlineIdentity().accountId : undefined) : undefined;
  const tournamentPublicAt = accountSession?.tournamentPublicAt;
  const tournament = useTournament(account?.tournaments || tournamentPublicAt !== undefined ? account?.id ?? "public" : undefined,
    path === tournamentPath);
  const cached = cachedTournamentOwner && cachedTournament?.account.id === cachedTournamentOwner ? cachedTournament : undefined;
  const tournamentSnapshot = networkReady ? tournament.data ?? cached?.snapshot : cached?.snapshot ?? tournament.data;
  const tournamentData = tournamentSnapshot?.week ? tournamentSnapshot : undefined;
  const tournamentAccount = account ?? (offlineAvailable ? cached?.account : undefined);
  const canEnterTournament = !!tournamentAccount && (!!tournamentAccount.tournaments || !!tournamentData || isAndroid && offlineAvailable);
  const guestAccess = guestMode || !!session || !!currentHub || accountSession?.enabled === false;
  const needsGuest = !!accountSession && !account && guestAccess;
  const waitingForAccount = onlineSignal && !serverUnavailable && !accountSession && !sessionNotice && !session && !currentHub;
  const signInEntry = path === "/" && !account && !guestAccess && accountSession?.enabled === true;
  const homeEntry = path === "/" && !currentHub && !offlineTable &&
    (!signInEntry || !onlineSignal || serverUnavailable) && !waitingForAccount;
  const showAccountShortcuts = accountSession?.enabled ?? offlineAvailable;
  const { hubs, preview: previewHub, setPreviewId: setPreviewHubId } = useHubDirectory(homeEntry && !session && !offlineMode);
  const homeIdentity = account ?? guest;
  const guestPresenceToken = account ? undefined : guest?.token;
  const friends = useFriends(account?.id);
  const rewards = useRewards(account?.id, !showTutorial && !currentHub?.gameStarted &&
    !(path === tournamentPath && tournamentAudio), visibleScoreRound, playSound);
  const showScoreRound = useCallback((number: number | null) => {
    setScoreRound(activeMatchId && number !== null ? { matchId: activeMatchId, number } : null);
  }, [activeMatchId]);
  const unseenRewards = rewards.data?.badges.some(({ unseen }) => unseen) || (tournamentNotifications && tournamentData?.rewardEvents?.some(({ unseen }) => unseen));
  const [themePreference, setThemePreference] = useState<{ accountId?: string; theme: PersonalTheme }>(
    () => ({ theme: readPersonalTheme() }));
  const theme = themePreference.accountId === account?.id ? themePreference.theme : readPersonalTheme(account?.id);

  useEffect(() => {
    let active = true;
    void readOfflineTable().then((table) => {
      if (active && table) setOfflineTable((opened) => opened ?? table);
    }).catch(() => {});
    const connection = () => {
      setOnlineSignal(deviceOnline());
      if ("noknokDutchNativeOnline" in window) setIsAndroid(true);
    };
    window.addEventListener("online", connection);
    window.addEventListener("offline", connection);
    window.addEventListener("ficodutch:native-network", connection);
    queueMicrotask(() => { if (active) connection(); });
    return () => {
      active = false;
      window.removeEventListener("online", connection);
      window.removeEventListener("offline", connection);
      window.removeEventListener("ficodutch:native-network", connection);
    };
  }, []);

  useEffect(() => {
    if (!cachedTournamentOwner) return;
    let active = true;
    void readTournamentSnapshot(cachedTournamentOwner).then((value) => {
      const elapsed = value ? Date.now() - value.savedAt : -1;
      if (active) setCachedTournament(value && elapsed >= 0 && value.snapshot.now + elapsed < value.expiresAt ? value : undefined);
    }).catch(() => {});
    return () => { active = false; };
  }, [cachedTournamentOwner]);

  useEffect(() => {
    if (!isAndroid || !account || !accountSession?.expiresAt || tournament.data?.week == null || tournament.data.viewer !== account.id) return;
    const saved = { account, expiresAt: accountSession.expiresAt, snapshot: tournament.data, savedAt: Date.now() };
    void saveTournamentSnapshot(account, saved.expiresAt, saved.snapshot).then(() => setCachedTournament(saved)).catch(() => {});
  }, [account, accountSession?.expiresAt, isAndroid, tournament.data]);

  useEffect(() => {
    if (!account || !networkReady) return;
    const controller = new AbortController();
    const owner = account;
    const guest = offlineGuest();
    let synchronizing = false;
    rememberOfflineIdentity({ ...owner, accountId: owner.id });
    function sync() {
      if (controller.signal.aborted || synchronizing) return;
      synchronizing = true;
      void (async () => {
        if (isAndroid) await syncLocalTournament(owner.id, controller.signal).catch(() => {});
        await syncOfflineResults(owner.id, controller.signal);
      })().catch(() => {}).finally(() => { synchronizing = false; });
      void hasGuestResults(guest.id).then((pending) => {
        if (!controller.signal.aborted) setGuestResults(pending ? guest.id : undefined);
      }).catch(() => {});
    }
    sync();
    window.addEventListener("ficodutch:offline-results", sync);
    const unwatch = isAndroid ? watchTournamentStorage(sync) : undefined;
    const whenVisible = () => { if (!document.hidden) sync(); };
    if (isAndroid) document.addEventListener("visibilitychange", whenVisible);
    const retry = isAndroid ? window.setInterval(whenVisible, 15_000) : undefined;
    return () => {
      controller.abort();
      window.removeEventListener("ficodutch:offline-results", sync);
      document.removeEventListener("visibilitychange", whenVisible);
      window.clearInterval(retry);
      unwatch?.();
    };
  }, [account, isAndroid, networkReady]);

  useEffect(() => {
    const heardInvitations = new Set<string>();
    function friendPresence(presence: FriendPresence) {
      if (presence.justConnected) playCue("friend-online");
    }
    function chatMessage(message: LobbyChatMessage) {
      const current = sessionRef.current;
      if (message.kind !== "system" && current?.hubId === message.hubId && current.playerId !== message.playerId) playCue("chat-message");
    }
    function invitation(invite: FriendHubInvitation) {
      if (heardInvitations.has(invite.id)) return;
      heardInvitations.add(invite.id);
      if (heardInvitations.size > 100) {
        const oldest = heardInvitations.values().next();
        if (!oldest.done) heardInvitations.delete(oldest.value);
      }
      playCue("friend-invitation");
    }
    socket.on("friends:presence", friendPresence);
    socket.on("hub:lobby-chat", chatMessage);
    socket.on("hub:friend-invitation", invitation);
    return () => {
      socket.off("friends:presence", friendPresence);
      socket.off("hub:lobby-chat", chatMessage);
      socket.off("hub:friend-invitation", invitation);
    };
  }, [playCue]);

  useLayoutEffect(() => updateHomeLayout(homeEntry), [homeEntry]);

  useEffect(() => {
    socket.auth = { ...socket.auth, guestToken: guestPresenceToken };
  }, [guestPresenceToken]);

  useEffect(() => {
    document.body.dataset.personalTheme = theme;
    return () => { delete document.body.dataset.personalTheme; };
  }, [theme]);

  function changeTheme(value: PersonalTheme) {
    savePersonalTheme(value, account?.id);
    setThemePreference({ accountId: account?.id, theme: value });
    if (hubRef.current?.hostId === sessionRef.current?.playerId) socket.emit("hub:theme", value);
  }

  const peers = useHubPeers(currentHub, playerId, networkReady);
  const awaitingPeers = import.meta.env.VITE_LEGACY_HUB_GAMEPLAY === "1" && !!currentHub && !currentHub.gameStarted &&
    currentHub.players.some(({ id, isBot }) => !isBot && id !== currentHub.hostId && (playerId === currentHub.hostId
      ? !peers.connectedPeers.includes(id) : !peers.hostConnected));

  const navigate = useCallback((destination: string) => {
    if (destination === pathRef.current) return;
    const go = () => {
      const state = { ficoDutch: true, previous: pathRef.current };
      if (pathRef.current === tournamentPath && window.history.state?.tournament?.modal) {
        window.history.replaceState(state, "", destination);
      } else window.history.pushState(state, "", destination);
      pathRef.current = destination;
      setPath(destination);
      window.scrollTo(0, 0);
    };
    if (pathRef.current !== "/compte" || !avatarGuard.current?.(go)) go();
  }, []);

  const recordTutorialChapter = useCallback((id: string) => {
    setTutorialProgress((current) => current.includes(id) ? current : [...current, id]);
  }, []);

  useEffect(() => {
    localStorage.setItem(tutorialProgressKey, JSON.stringify(tutorialProgress));
  }, [tutorialProgress]);

  useEffect(() => {
    const controller = new AbortController();
    if (["/compte", registrationPath, "/mes-stats", "/recompenses", tournamentPath].includes(pathRef.current) && !window.history.state?.ficoDutch) {
      const destination = window.location.href;
      window.history.replaceState({ ficoDutch: true }, "", "/");
      window.history.pushState({ ficoDutch: true, previous: "/" }, "", destination);
    }
    const onHistory = () => {
      const destination = window.location.pathname;
      if (pathRef.current === "/compte" && destination !== "/compte" && avatarGuard.current?.(() => window.history.back())) {
        window.history.pushState({ ficoDutch: true, previous: destination }, "", "/compte");
        return;
      }
      pathRef.current = window.location.pathname;
      setPath(pathRef.current);
    };
    const onAndroidBack = (event: Event) => {
      event.preventDefault();
      const departure = leaveTableDialog.current;
      if (departure?.open) {
        if (departure.dispatchEvent(new Event("cancel", { cancelable: true }))) departure.close();
        return;
      }
      if (pathRef.current === "/") return;
      if (window.history.state?.previous) window.history.back();
      else {
        window.history.replaceState({ ficoDutch: true }, "", "/");
        onHistory();
      }
    };
    const load = () => {
      const version = accountVersion.current;
      void finishOfflineSignOut().then(() => readAccount(controller.signal)).then((value) => {
        if (controller.signal.aborted || version !== accountVersion.current) return;
        if (isAvatarAccountLocked()) value.account = null;
        setAccountSession(value);
        setServerUnavailable(false);
        if (value.account) { rememberAvatarAccount(value.account); setCachedAccount(value.account); }
      }, () => {
        if (!controller.signal.aborted && version === accountVersion.current) setServerUnavailable(true);
      });
    };
    load();
    window.addEventListener("online", load);
    const nativeNetwork = (event: Event) => { if ((event as CustomEvent<boolean>).detail) load(); };
    window.addEventListener("ficodutch:native-network", nativeNetwork);
    window.addEventListener("popstate", onHistory);
    window.addEventListener("ficodutch:back", onAndroidBack);
    return () => {
      controller.abort();
      window.removeEventListener("online", load);
      window.removeEventListener("ficodutch:native-network", nativeNetwork);
      window.removeEventListener("popstate", onHistory);
      window.removeEventListener("ficodutch:back", onAndroidBack);
    };
  }, []);

  useEffect(() => {
    if (!needsGuest) return;
    const controller = new AbortController();
    const load = () => void readGuest(controller.signal).then(setGuest, () => {
      if (!controller.signal.aborted) setSessionNotice("Impossible de préparer ta session invité. Réessaie.");
    });
    load();
    window.addEventListener("online", load);
    return () => {
      controller.abort();
      window.removeEventListener("online", load);
    };
  }, [needsGuest]);

  useEffect(() => {
    if (!guest || account || currentHub) return;
    const controller = new AbortController();
    let timer: number;
    function checkExpiration(expiresAt: number) {
      const remaining = expiresAt - serverNow();
      if (remaining > 0) timer = window.setTimeout(() => checkExpiration(expiresAt), Math.min(remaining, 86_400_000));
      else void readGuest(controller.signal).then(setGuest, () => {});
    }
    checkExpiration(guest.expiresAt);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [guest, account, currentHub]);

  function changeAccount(next: AccountSession) {
    accountVersion.current++;
    if (next.account) {
      unlockAvatarAccount();
      rememberAvatarAccount(next.account);
      setCachedAccount(next.account);
    } else {
      avatarSyncAccount.current = undefined;
      setCachedAccount(undefined);
    }
    setAccountSession(next);
    if (accountForEditor?.id === next.account?.id) return;
    sessionStorage.removeItem(guestModeKey);
    setGuestMode(false);
    if (accountForEditor && !next.account) {
      rememberOfflineIdentity(null);
      setGuestResults(undefined);
      clearTable();
    }
    setNetworkReady(false);
    socket.disconnect();
    if (deviceOnline() && !isAvatarAccountLocked()) connectToServer();
  }

  async function leaveAccount() {
    const id = accountForEditor?.id;
    if (!id) return { enabled: true, account: null };
    if (!canEditOnline) {
      lockAvatarAccount(id);
      return { ...(accountSession ?? { enabled: true }), account: null };
    }
    const next = await signOut(id);
    try { lockAvatarAccount(); } catch { /* The server has already revoked the session. */ }
    return next;
  }

  function enterAsGuest() {
    sessionStorage.setItem(guestModeKey, "1");
    setGuestMode(true);
    navigate("/");
  }

  const storeHostRound = useCallback((round: HostRound | null) => {
    hostRoundRef.current = round;
    setHostRound(round);
  }, []);

  const storeHub = useCallback((hub: CurrentHub | null) => {
    hubRef.current = hub;
    setCurrentHub(hub);
  }, []);

  const storeSession = useCallback((value: HubSession | null) => {
    sessionRef.current = value;
    setSession(value);
    saveHubSession(value);
  }, []);

  const storeReady = useCallback((ready: boolean) => {
    readyRef.current = ready;
    setNetworkReady(ready);
  }, []);

  const clearTable = useCallback(() => {
    sealed.current = null;
    storeHub(null);
    storeSession(null);
    storeHostRound(null);
    pausedAt.current = null;
    leaving.current = false;
    startingRound.current = false;
    void clearHandoff().catch(() => {});
  }, [storeHub, storeHostRound, storeSession]);

  const updateHostRound = useCallback<UpdateHostRound>((hubId, update) => {
    const current = hostRoundRef.current;
    const hub = hubRef.current;
    if (current?.hubId !== hubId || hub?.id !== hubId || hub.authoritative || current.gameNumber !== hub.gameNumber || !readyRef.current || leaving.current ||
        pausedAt.current !== null || !socket.connected || sealed.current === current.state.matchId) return;
    const state = update(current.state, hub.players.filter(({ waitingForBot }) => !waitingForBot), hub.nextOptions?.isAnonymous ?? !!hub.isAnonymous);
    if (hub.seatingFriends && current.state.phase === "results" && state.phase !== "results") return;
    if (current.state.startingNextRound && !state.startingNextRound && state.roundNumber === current.state.roundNumber) {
      socket.emit("hub:cancel-round-start", { hubId, gameNumber: hub.gameNumber, roundNumber: state.roundNumber });
    }
    if (state !== current.state) storeHostRound({ ...current, state });
  }, [storeHostRound]);

  const startNextRound = useCallback(async (roundNumber: number) => {
    const hub = hubRef.current;
    const state = hostRoundRef.current?.state;
    if (startingRound.current || !hub || !state || state.phase !== "results" || state.roundNumber !== roundNumber ||
        state.startingNextRound || state.result?.gameWinnerIds.length || hub.resultsRound !== roundNumber) return;
    const hasHumanOpponent = hub.players.some(({ id, isBot }) => id !== hub.hostId && !isBot);
    // A returning player can make the server take over before it receives the request.
    const mayTransfer = hasHumanOpponent || hub.players.length === 1;
    const request = { hubId: hub.id, gameNumber: hub.gameNumber, roundNumber,
      ...(mayTransfer && { boundary: {
        entries: matchEntries(state.journal).filter(({ kind }) => kind !== "look" && kind !== "match-end").map((entry) =>
          entry.kind === "deal" ? { ...entry, players: entry.players.map((player) => ({
            id: player.id, cards: player.cards.filter(({ blackKing }) => blackKing),
          })) } : entry),
        nextVariants: state.result?.nextVariants,
      } }) };
    startingRound.current = true;
    if (mayTransfer) {
      try {
        await saveHandoff({ hubId: hub.id, gameNumber: hub.gameNumber, state: serializeGame(state), clock: performance.now() });
      } catch {
        if (hasHumanOpponent) {
          startingRound.current = false;
          return;
        }
      }
    }
    if (!socket.connected || hubRef.current?.id !== hub.id) { startingRound.current = false; return; }
    socket.timeout(8_000).emit("hub:round-start", request, (error: Error | null, settings?: { isUnranked?: boolean; authoritative?: true }) => {
      startingRound.current = false;
      if (error || !settings || settings.authoritative || hubRef.current?.gameNumber !== request.gameNumber) return;
      updateHostRound(hub.id, (current) => scheduleNextRound(current, roundNumber, performance.now(), settings.isUnranked));
      if (mayTransfer) void clearHandoff().catch(() => {});
    });
  }, [updateHostRound]);

  const restorePromotion = useCallback((round: HostRound) => {
    const hub = hubRef.current;
    if (!hub?.hostPause || hub.id !== round.hubId || hub.gameNumber !== round.gameNumber ||
        hub.hostId !== sessionRef.current?.playerId || hostRoundRef.current?.hubId === hub.id) return;
    const now = performance.now();
    pausedAt.current = now;
    const saved = hub.isAnonymous && !round.state.anonymousProfiles
      ? { ...round.state, anonymousProfiles: dealAnonymousProfiles(round.state.players) } : round.state;
    const setup = saved.phase === "memorization" && saved.phaseDeadline === null && hub.memorizationDeadline !== undefined
      ? { ...saved, phase: "dealing" as const, phaseDeadline: hub.memorizationDeadline - GAME_CONFIG.round.memorizationMs }
      : saved;
    const state = applyDepartures(setup, new Set(hub.players.map(({ id }) => id)), now);
    storeHostRound({ ...round, state });
  }, [storeHostRound]);
  const peerBackupEnabled = import.meta.env.VITE_LEGACY_HUB_GAMEPLAY === "1" ||
    (hostRound?.state.players.filter(({ isBot, hasLeft }) => !isBot && !hasLeft).length ?? 0) > 1;
  const createBackup = useHostTransfer(currentHub, playerId, hostRound, networkReady && peerBackupEnabled, peers, restorePromotion,
    currentHub?.manualPauseClock);

  useEffect(() => {
    let resumeRetry: number | undefined;

    function recoverMatch(saved: HubSession | null) {
      if (!saved?.matchId) return;
      void readMatch(saved.matchId).then((match) => {
        if (match.status === "interrupted" && !sessionRef.current && pathRef.current === "/") {
          navigate(tableSummaryPath(match.id));
        }
      }, () => {});
    }

    function applyHub(update: Hub, serverTime: number) {
      const receivedAt = performance.now();
      const previous = hubRef.current?.id === update.id ? hubRef.current : null;
      let memorizationDeadline = previous?.gameNumber === update.gameNumber ? previous.memorizationDeadline : undefined;
      if (memorizationDeadline === undefined && update.memorizationEndsAt !== undefined) {
        memorizationDeadline = receivedAt + Math.max(0, update.memorizationEndsAt - serverTime);
      }
      const pauseDeadline = update.hostPause
        ? previous?.hostPause?.until === update.hostPause.until && previous.pauseDeadline !== undefined
          ? previous.pauseDeadline
          : receivedAt + Math.max(0, update.hostPause.until - serverTime)
        : undefined;
      const resumeAt = update.manualPause?.resumeAt;
      const manualPauseClock = update.manualPause
        ? previous?.manualPause?.startedAt === update.manualPause.startedAt
          ? previous.manualPauseClock ?? receivedAt : receivedAt
        : undefined;
      const manualResumeDeadline = resumeAt === undefined ? undefined
        : previous?.manualPause?.resumeAt === resumeAt && previous.manualResumeDeadline !== undefined
          ? previous.manualResumeDeadline
          : receivedAt + Math.max(0, resumeAt - serverTime);
      const restartDeadline = update.restartAt === undefined ? undefined : previous?.restartAt === update.restartAt
        ? previous.restartDeadline : receivedAt + Math.max(0, update.restartAt - serverTime);

      const round = hostRoundRef.current;
      if (update.authoritative && round?.hubId === update.id) {
        pausedAt.current = null;
        storeHostRound(null);
        void clearHandoff().catch(() => {});
      } else if (round?.hubId === update.id && update.gameStarted) {
        let state = round.state;
        let previousGames = round.previousGames;
        if (update.gameNumber > round.gameNumber) {
          if (state.journal) previousGames = [...(previousGames ?? []), state.journal];
          state = { ...prepareGame(update), phase: "dealing", phaseDeadline: receivedAt + GAME_CONFIG.round.dealingMs };
          pausedAt.current = null;
        } else if (state.roundNumber === 1 && state.phase === "memorization" &&
            state.phaseDeadline === null && memorizationDeadline !== undefined) {
          state = { ...state, phase: "dealing", phaseDeadline: memorizationDeadline - GAME_CONFIG.round.memorizationMs };
        }
        if (update.hostPause || update.manualPause) {
          pausedAt.current ??= receivedAt;
        } else if (pausedAt.current !== null && readyRef.current) {
          state = resumeGameClock(state, receivedAt - pausedAt.current);
          pausedAt.current = null;
        }

        const presentIds = new Set(update.players.map(({ id }) => id));
        state = applyDepartures(state, presentIds, pausedAt.current ?? receivedAt);
        if (pausedAt.current === null && update.hostId === sessionRef.current?.playerId &&
            update.startingRound === state.roundNumber + 1 &&
            update.players.some(({ zeroScoreRound }) => zeroScoreRound === update.startingRound)) {
          state = scheduleNextRound(state, state.roundNumber, receivedAt, !!update.isUnranked);
        }
        if (state.phase !== "results") {
          const names = new Map(update.players.filter(({ isBot }) => isBot).map(({ id, pseudo }) => [id, pseudo]));
          if (state.players.some(({ id, pseudo }) => names.has(id) && names.get(id) !== pseudo)) {
            state = { ...state, players: state.players.map((player) => {
              const pseudo = names.get(player.id);
              return pseudo && pseudo !== player.pseudo ? { ...player, pseudo } : player;
            }) };
          }
        }
        if (state !== round.state) storeHostRound({ ...round, gameNumber: update.gameNumber, state, previousGames });
      }
      storeHub({ ...update, memorizationDeadline, pauseDeadline, manualResumeDeadline, restartDeadline,
        manualPauseClock: update.manualPause ? pausedAt.current ?? manualPauseClock : undefined });
      const saved = sessionRef.current;
      if (saved?.hubId === update.id && saved.isHost !== (saved.playerId === update.hostId)) {
        storeSession({ ...saved, isHost: saved.playerId === update.hostId });
      }
    }

    function acceptMembership({ hub, session }: HubMembership, serverTime: number) {
      syncServerClock(serverTime);
      if (sessionRef.current && sessionRef.current.hubId !== hub.id) clearTable();
      const match = hub.gameStarted && hub.tracked ? `${hub.id}:${hub.gameNumber}` : undefined;
      if (match && !hub.players.find(({ id }) => id === session.playerId)?.accountId) rememberGuestMatch(match, session.token);
      storeSession({ ...session, matchId: match });
      storeReady(true);
      setSessionNotice(null);
      setPendingAdmission(null);
      setPreviewHubId(null);
      const current = hubRef.current;
      const joinRequests = hub.joinRequests ?? (hub.isPrivate && current?.id === hub.id ? current.joinRequests : undefined);
      applyHub({ ...hub, joinRequests }, serverTime);
    }

    function onConnect() {
      console.log("FicoDutch connecté au serveur :", socket.id);
      setServerUnavailable(false);
      const saved = sessionRef.current;
      if (!saved) {
        storeReady(true);
        return;
      }
      const connectionId = socket.id;
      const tryResume = async () => {
        if (saved.isHost && hostRoundRef.current?.hubId !== saved.hubId) {
          const checkpoint = await readHandoff().catch(() => undefined);
          if (checkpoint?.hubId === saved.hubId && (!saved.matchId || saved.matchId === `${saved.hubId}:${checkpoint.gameNumber}`) &&
              socket.connected && socket.id === connectionId && sessionRef.current?.token === saved.token) {
            const state = shiftGameClock(deserializeGame(checkpoint.state), performance.now() - checkpoint.clock);
            storeHostRound({ hubId: checkpoint.hubId, gameNumber: checkpoint.gameNumber, state });
          }
        }
        if (!socket.connected || socket.id !== connectionId || sessionRef.current?.token !== saved.token) return;
        socket.timeout(5_000).emit("hub:resume", {
          hubId: saved.hubId,
          token: saved.token,
          hasHostState: hostRoundRef.current?.hubId === saved.hubId,
        }, (error: Error | null, membership: HubMembership | null, serverTime: number) => {
          if (!socket.connected || socket.id !== connectionId || sessionRef.current?.token !== saved.token) return;
          if (error) {
            resumeRetry = window.setTimeout(tryResume, 1_000);
          } else if (membership) {
            acceptMembership(membership, serverTime);
          } else {
            const hostWithoutRound = saved.isHost && !hostRoundRef.current;
            clearTable();
            storeReady(true);
            recoverMatch(saved);
            setSessionNotice(hostWithoutRound
              ? "Pour reprendre une partie en tant qu’hôte, garde son onglet d’origine ouvert."
              : "La reprise de ce Hub n’est plus disponible.");
          }
        });
      };
      void tryResume();
    }

    function onHubClosed({ hubId, successor, deleted }: HubClosed) {
      const current = hubRef.current;
      if (current?.id !== hubId || !readyRef.current) return;
      const saved = sessionRef.current;
      clearTable();
      if (socket.connected) storeReady(true);
      if (deleted) recoverMatch(saved);
      if (current.gameStarted) setSessionNotice(successor ? `${successor} a repris la table.`
        : current.hostPause ? "La partie est terminée. L’hôte n’est pas revenu à temps." : "Le Hub de la partie a été fermé.");
    }

    function onHubState(update: Hub, serverTime: number, keepQueue = true) {
      const current = hubRef.current;
      if (current?.id !== update.id || !readyRef.current ||
          !update.players.some(({ id }) => id === sessionRef.current?.playerId)) return;
      syncServerClock(serverTime);
      const joinRequests = keepQueue && update.isPrivate
        ? current.joinRequests : update.joinRequests;
      applyHub({ ...update, joinRequests }, serverTime);
      if (update.gameStarted && sessionRef.current && update.tracked) {
        const id = `${update.id}:${update.gameNumber}`;
        if (!update.players.find(({ id: seat }) => seat === sessionRef.current?.playerId)?.accountId) {
          rememberGuestMatch(id, sessionRef.current.token);
        }
        if (sessionRef.current.matchId !== id) storeSession({ ...sessionRef.current, matchId: id });
      }
    }

    function onRequests({ hubId, requests }: { hubId: string; requests: NonNullable<Hub["joinRequests"]> }) {
      const hub = hubRef.current;
      if (hub?.id === hubId && hub.isPrivate && readyRef.current) {
        storeHub({ ...hub, joinRequests: requests });
      }
    }

    function onLegacyHubs(updatedHubs: LegacyHubListing[], serverTime: number) {
      syncServerClock(serverTime);
      const current = hubRef.current;
      if (!current || !readyRef.current) return;
      const update = updatedHubs.find(({ id }) => id === current.id);
      if (update && "variants" in update && update.players.some(({ id }) => id === sessionRef.current?.playerId)) {
        onHubState(update, serverTime, false);
      } else {
        onHubClosed({ hubId: current.id, deleted: !update ? true : undefined,
          successor: update && "hostId" in update && update.hostId !== current.hostId
            ? update.isAnonymous ? "Le nouvel hôte" : update.hostPseudo : undefined });
      }
    }

    function onDisconnect() {
      setOfflineMode(false);
      setOfflineModePending(false);
      if (hubRef.current?.gameStarted && hostRoundRef.current) pausedAt.current ??= performance.now();
      storeReady(false);
      setPendingAdmission(null);
      window.clearTimeout(resumeRetry);
      console.log("FicoDutch déconnecté du serveur");
    }

    function onConnectError() {
      if (!hubRef.current) setServerUnavailable(true);
    }

    function onHubError(message: string) {
      alert(message);
    }

    function onAdmission({ hubId, status }: HubAdmission) {
      setPendingAdmission((pending) => status === "waiting" || status === "capacity" || status === "next-round"
        ? { hubId, status } : pending?.hubId === hubId ? null : pending);
      if (status === "next-round") setPreviewHubId(null);
      setSessionNotice(status === "closed" ? "La demande d’admission a été clôturée."
        : status === "invalidated" ? "Ta demande d’accès au Hub a été annulée."
        : status === "refused" ? "L’hôte a refusé la demande d’admission." : null);
    }

    function onHubEnded({ hubId, reason, matchId, tableSummary }: HubEnd) {
      if (sessionRef.current?.hubId !== hubId) return;
      const saved = sessionRef.current;
      const guest = !hubRef.current?.players.find(({ id }) => id === saved.playerId)?.accountId;
      clearTable();
      if (matchId) {
        if (guest) rememberGuestMatch(matchId, saved.token);
        navigate(tableSummary ? tableSummaryPath(matchId) : matchPath(matchId));
        setSessionNotice(null);
        return;
      }
      setSessionNotice(reason === "removed"
        ? "L’hôte t’a retiré de la table."
        : "L’hôte a interrompu la partie.");
    }

    socket.on("connect", onConnect);
    socket.on("connect_error", onConnectError);
    socket.on("disconnect", onDisconnect);
    socket.on("hubs:update", onLegacyHubs);
    socket.on("hub:state", onHubState);
    socket.on("hub:closed", onHubClosed);
    socket.on("hub:requests", onRequests);
    socket.on("hub:error", onHubError);
    socket.on("hub:ended", onHubEnded);
    socket.on("hub:admission", onAdmission);
    socket.on("hub:created", acceptMembership);
    socket.on("hub:joined", acceptMembership);
    let active = true;
    const connect = () => {
      if (!deviceOnline()) return;
      if (!isAvatarAccountLocked()) connectToServer();
      else void finishOfflineSignOut().then(() => { if (active && deviceOnline()) connectToServer(); }, () => {});
    };
    const nativeNetwork = (event: Event) => {
      if ((event as CustomEvent<boolean>).detail) connect();
      else disconnectFromServer();
    };
    window.addEventListener("online", connect);
    window.addEventListener("offline", disconnectFromServer);
    window.addEventListener("ficodutch:native-network", nativeNetwork);
    if (socket.connected) onConnect();
    else connect();

    return () => {
      active = false;
      socket.off("connect", onConnect);
      socket.off("connect_error", onConnectError);
      socket.off("disconnect", onDisconnect);
      socket.off("hubs:update", onLegacyHubs);
      socket.off("hub:state", onHubState);
      socket.off("hub:closed", onHubClosed);
      socket.off("hub:requests", onRequests);
      socket.off("hub:error", onHubError);
      socket.off("hub:ended", onHubEnded);
      socket.off("hub:admission", onAdmission);
      socket.off("hub:created", acceptMembership);
      socket.off("hub:joined", acceptMembership);
      window.removeEventListener("online", connect);
      window.removeEventListener("offline", disconnectFromServer);
      window.removeEventListener("ficodutch:native-network", nativeNetwork);
      window.clearTimeout(resumeRetry);
      disconnectFromServer();
    };
  }, [clearTable, navigate, setPreviewHubId, storeHostRound, storeHub, storeReady, storeSession]);

  useEffect(() => {
    if (!networkReady || !currentHub?.hostPause || currentHub.hostId !== playerId ||
        hostRoundRef.current?.hubId !== currentHub.id) return;
    const activeIds = new Set(hostRoundRef.current.state.players.filter(({ hasLeft }) => !hasLeft).map(({ id }) => id));
    const others = currentHub.players.filter(({ id, connected, isBot }) => !isBot && connected && id !== playerId && activeIds.has(id));
    if (others.every(({ id }) => peers.connectedPeers.includes(id))) socket.emit("hub:host-ready");
  }, [currentHub, hostRound?.hubId, networkReady, peers.connectedPeers, playerId]);

  const publishMatch = useCallback((status: "finished" | "interrupted") => {
    const hub = hubRef.current;
    const round = hostRoundRef.current;
    const state = round?.state;
    const id = state?.matchId;
    if (!hub || !hub.tracked || hub.authoritative || !round || !state || !id || round.hubId !== hub.id || round.gameNumber !== hub.gameNumber ||
        !readyRef.current || !socket.connected || sealed.current === id) return;
    sealed.current = id;
    socket.timeout(8_000).emit(status === "finished" ? "hub:finish" : "hub:interrupt", {
      hubId: hub.id, gameNumber: hub.gameNumber, ...matchClosure(round, hub, status),
    }, (error: Error | null, accepted?: boolean) => {
      if (sealed.current === id) sealed.current = null;
      if (status === "interrupted" && (error || !accepted) && hubRef.current?.id === hub.id) {
        window.alert("Le bilan n’a pas pu être enregistré. Réessaie d’interrompre la partie.");
      }
    });
  }, []);

  const roundNumber = hostRound?.state.roundNumber;
  const roundPhase = hostRound?.state.phase;
  const roundVariants = hostRound?.state.variants;
  const roundHubId = hostRound?.hubId;
  const roundGameNumber = hostRound?.gameNumber;
  useEffect(() => {
    if (!networkReady || !roundNumber || !roundVariants) return;
    if (roundNumber > 1) {
      socket.emit("hub:round-variants", { hubId: roundHubId, gameNumber: roundGameNumber, roundNumber, variants: roundVariants });
    }
    if (roundPhase === "results") {
      socket.emit("hub:round-results", { hubId: roundHubId, gameNumber: roundGameNumber, roundNumber });
    }
  }, [networkReady, roundNumber, roundPhase, roundVariants, roundHubId, roundGameNumber]);
  const pendingRatingMatch = hostRound?.state.matchId;
  useEffect(() => {
    if (!networkReady || !pendingRatingMatch || !currentHub?.tracked || currentHub.authoritative) return;
    let sending = false;
    function saveRounds() {
      const hub = hubRef.current;
      const round = hostRoundRef.current;
      if (sending || !hub || !round || hub.hostPause || hub.manualPause || round.state.matchId !== pendingRatingMatch ||
          pendingRatingMatch !== `${hub.id}:${hub.gameNumber}` || sealed.current === pendingRatingMatch) return;
      const rounds = completedRoundsAfter(round.state.journal, hub.roundRating?.number ?? 0);
      if (!rounds.length) return;
      sending = true;
      socket.timeout(6_000).emit("hub:rate-rounds", { hubId: hub.id, gameNumber: hub.gameNumber, rounds },
        () => { sending = false; });
    }
    saveRounds();
    const retry = window.setInterval(saveRounds, 5_000);
    return () => window.clearInterval(retry);
  }, [currentHub?.authoritative, currentHub?.tracked, networkReady, pendingRatingMatch, roundNumber, roundPhase]);

  useEffect(() => {
    if (!networkReady || !currentHub || currentHub.gameFinished || hostRound?.hubId !== currentHub.id ||
        hostRound.gameNumber !== currentHub.gameNumber || !hostRound.state.result?.gameWinnerIds.length) return;
    if (!currentHub.tracked) {
      socket.emit("hub:finish", currentHub.gameNumber);
      return;
    }
    publishMatch("finished");
    const retry = window.setInterval(() => publishMatch("finished"), 5_000);
    return () => window.clearInterval(retry);
  }, [currentHub, hostRound, networkReady, publishMatch]);

  const trackedGame = hostRound?.state.matchId;
  const checkpointActive = networkReady && !!currentHub?.tracked && currentHub.gameStarted && !currentHub.gameFinished &&
    !currentHub.authoritative && roundPhase === "results";
  useEffect(() => {
    if (!trackedGame || !checkpointActive) return;
    let sentSequence = 0;
    function checkpoint() {
      const round = hostRoundRef.current;
      const journal = round?.state.journal;
      if (!round || round.state.matchId !== trackedGame || !journal || sentSequence >= journal.entry.sequence ||
          sealed.current === trackedGame || !socket.connected) return;
      const sequence = journal.entry.sequence;
      socket.timeout(6_000).emit("hub:checkpoint", {
        hubId: round.hubId, gameNumber: round.gameNumber, sequence, report: matchStatistics(journal, "interrupted", true),
        ...(round.previousGames?.length && { table: matchStatistics(journal, "interrupted", true, round.previousGames) }),
      }, (error: Error | null, accepted?: boolean) => {
        if (!error && accepted) sentSequence = Math.max(sentSequence, sequence);
      });
    }
    checkpoint();
  }, [trackedGame, checkpointActive, roundNumber]);

  async function guestToken() {
    if (account) return undefined;
    if (guest && guest.expiresAt > serverNow()) return guest.token;
    const identity = await readGuest();
    setGuest(identity);
    return identity.token;
  }

  async function publishOffline(table: OfflineTable, signal: AbortSignal) {
    if (!socket.connected || hubRef.current || sessionRef.current ||
        (table.owner.accountId && table.owner.accountId !== account?.id)) return;
    try {
      const token = await guestToken();
      if (signal.aborted || !socket.connected) return;
      const { hub, game } = table;
      const excluded = game?.entries.flatMap((entry) => entry.kind === "deal" && entry.isUnranked ? [entry.round] : []) ?? [];
      const next = await new Promise<{ membership: HubMembership; at: number } | undefined>((resolve) => {
        socket.timeout(10_000).emit("hub:publish-local", {
          version: 1, id: hub.id, hostId: hub.hostId, ownerId: table.owner.accountId, gameNumber: hub.gameNumber,
          gameUiVersion: hub.gameUiVersion, createdAt: hub.createdAt, round: game?.roundNumber, results: game?.phase === "results", excluded,
          roundBotDifficulty: table.roundBotDifficulty, playedBotDifficulty: table.playedBotDifficulty,
          bots: hub.players.filter(({ isBot }) => isBot).map(({ id }) => ({ id })), guestToken: token, theme,
          variants: game?.variants ?? hub.variants, endThreshold: hub.endThreshold, botDifficulty: hub.botDifficulty,
          isPrivate: hub.isPrivate, isFriendsOnly: hub.isFriendsOnly, isAnonymous: hub.isAnonymous,
          isUnranked: game?.isUnranked ?? hub.isUnranked,
        }, (error: Error | null, membership: HubMembership | null, at: number) => {
          resolve(!error && membership ? { membership, at } : undefined);
        });
      });
      if (!next || signal.aborted) return;
      const { membership, at } = next;
      return (state: GameState | null) => {
        const joined = membership.hub;
        const saved = membership.session;
        const match = state?.matchId;
        syncServerClock(at);
        storeSession({ ...saved, matchId: joined.tracked ? match : undefined });
        if (match && !account) rememberGuestMatch(match, saved.token);
        if (state) storeHostRound({ hubId: joined.id, gameNumber: joined.gameNumber, state });
        storeHub({ ...joined, memorizationDeadline: joined.gameStarted ? state?.phaseDeadline ?? performance.now() : undefined });
        storeReady(true);
        setSessionNotice(null);
        setOfflineTable(undefined);
        setOfflineScene("menu");
      };
    } catch { return; }
  }

  function toggleOfflineMode() {
    if (!homeEntry || sessionRef.current || !socket.connected || offlineModePending) return;
    const connectionId = socket.id;
    const enabled = !offlineMode;
    setOfflineModePending(true);
    socket.emit("presence:set-offline", enabled, (accepted: boolean) => {
      if (!socket.connected || socket.id !== connectionId) return;
      setOfflineModePending(false);
      if (!accepted) return;
      setOfflineMode(enabled);
      if (enabled) {
        setPreviewHubId(null);
        setPendingAdmission(null);
      }
    });
  }

  async function createHub() {
    if (!networkReady) {
      alert("Connexion au serveur en cours. Réessaie dans un instant.");
      return;
    }
    try { socket.emit("hub:create", { guestToken: await guestToken(), theme }); }
    catch { setSessionNotice("Impossible de préparer ta session invité. Réessaie."); }
  }

  async function joinHub(hubId: string) {
    try {
      socket.emit("hub:join", { hubId, guestToken: await guestToken(), returnToken: readHubReturnToken(hubId) ?? undefined });
    } catch { setSessionNotice("Impossible de préparer ta session invité. Réessaie."); }
  }

  async function startGame(hub: Hub) {
    if (!networkReady || hostRoundRef.current?.hubId === hub.id) return;

    const state = prepareGame(hub);
    const preparedRound = { hubId: hub.id, gameNumber: hub.gameNumber, state };
    storeHostRound(preparedRound);
    if (hostRoundRef.current !== preparedRound || !socket.connected) {
      if (hostRoundRef.current === preparedRound) storeHostRound(null);
      return;
    }
    const request: StartHubRequest = {
      hubId: hub.id,
      variants: state.variants,
      endThreshold: state.endThreshold,
      isAnonymous: hub.isAnonymous,
      isUnranked: hub.isUnranked,
      cardCounts: Object.fromEntries(
        state.players.map(({ id, cards }) => [id, cards.length])
      ),
    };

    socket.emit("hub:start", request, (accepted: boolean) => {
      if (!accepted && hostRoundRef.current === preparedRound) storeHostRound(null);
    });
  }

  function restartGame(endThreshold: Hub["endThreshold"]) {
    const hub = hubRef.current;
    const round = hostRoundRef.current;
    const result = round?.state.result;
    if (restarting || !readyRef.current || !hub?.gameFinished || hub.hostPause || hub.restartAt ||
        (!hub.authoritative && (round?.hubId !== hub.id || round?.gameNumber !== hub.gameNumber || !result?.gameWinnerIds.length))) return;

    const request: RestartHubRequest = { hubId: hub.id, gameNumber: hub.gameNumber, variants: result?.nextVariants ?? hub.variants, endThreshold };
    setRestarting(true);
    socket.timeout(10_000).emit("hub:restart", request, () => setRestarting(false));
  }

  async function leaveHub(hub: Hub | null) {
    if (!hub || hub.id !== hubRef.current?.id || hub.gameNumber !== hubRef.current.gameNumber ||
        !readyRef.current || !socket.connected || leaving.current) return false;
    const round = hostRoundRef.current;
    const activeHost = hub.gameStarted && !hub.gameFinished && hub.hostId === sessionRef.current?.playerId;
    leaving.current = true;
    try {
      const backup = activeHost && round && peerBackupEnabled && hub.players.some(({ id, connected, isBot }) => id !== hub.hostId && connected && !isBot)
        ? await createBackup(round, pausedAt.current ?? undefined).catch(() => undefined) : undefined;
      if (!socket.connected || hubRef.current?.id !== hub.id || hubRef.current.gameNumber !== hub.gameNumber) return false;
      const accepted = await socket.timeout(8_000).emitWithAck("hub:leave", {
        hubId: hub.id,
        gameNumber: hub.gameNumber,
        backup,
        ...(activeHost && round?.state.journal && matchClosure(round, hub, "interrupted")),
      });
      if (accepted && hubRef.current?.id === hub.id) clearTable();
      return accepted === true || hubRef.current?.id !== hub.id;
    } catch {
      return hubRef.current?.id !== hub.id;
    } finally {
      leaving.current = false;
    }
  }

  function requestTableDeparture(action: () => Promise<boolean>) {
    const dialog = leaveTableDialog.current;
    if (!dialog || dialog.open) return;
    leaveTableAction.current = action;
    setLeaveTableError("");
    dialog.showModal();
  }

  async function confirmTableDeparture() {
    const action = leaveTableAction.current;
    if (!action || leavingTable) return;
    setLeavingTable(true);
    setLeaveTableError("");
    try {
      if (await action()) {
        leaveTableDialog.current?.close();
        settingsDialog.current?.close();
      } else {
        setLeaveTableError("Le départ n’a pas abouti. Réessaie dans un instant.");
      }
    } finally {
      setLeavingTable(false);
    }
  }

  function requestHubDeparture() {
    const hub = hubRef.current;
    if (hub?.gameStarted) requestTableDeparture(() => leaveHub(hub));
    else void leaveHub(hub);
  }

  const interrupt = currentHub?.gameStarted && currentHub.gameUiVersion !== 2 && networkReady && currentHub.hostId === playerId
    ? () => currentHub.tracked && !currentHub.authoritative && hostRound?.state.journal
      ? publishMatch("interrupted") : socket.emit("hub:interrupt", { hubId: currentHub.id }) : undefined;
  const anonymousProfiles = hostRound?.state.anonymousProfiles;
  const management = currentHub && networkReady && currentHub.hostId === playerId && !currentHub.gameFinished &&
    !hostRound?.state.result?.gameWinnerIds.length ? {
    botDifficulty: currentHub.botDifficulty,
    members: currentHub.players.map((player) => {
      const profile = anonymousProfiles?.[player.id];
      return { ...player, pseudo: profile ? anonymousThemeName(theme, profile.pseudo) : hubPlayerName(theme, player) };
    }),
    onRemove: (playerId: string) => socket.emit("hub:remove-guest", { hubId: currentHub.id, playerId }),
    onAddBot: currentHub.players.length < currentHub.maxPlayers && !currentHub.restartAt && !currentHub.hostPause && !currentHub.seatingFriends
      ? () => socket.emit("hub:add-bot", { hubId: currentHub.id }) : undefined,
  } : undefined;

  function canJoinHub(hub: HubListing) {
    const canReplaceBot = "hasBot" in hub && !!account && (hub.status === "full" || hub.status === "finished") &&
      hub.hasBot && friends.data?.friends.some(({ id }) => id === hub.hostAccountId);
    return networkReady && !pendingAdmission && !!homeIdentity &&
      (!hub.isFriendsOnly || !!account || !!readHubReturnToken(hub.id)) &&
      (canReplaceBot || hub.status === "waiting" || (hub.status === "in-progress" && (!hub.isPrivate || !!readHubReturnToken(hub.id))));
  }

  const settings = (
    <button type="button" className="settings-trigger" aria-label="Paramètres du jeu" aria-haspopup="dialog"
      onClick={() => settingsDialog.current?.showModal()}>
      <Settings size={21} aria-hidden="true" />
    </button>
  );

  function deferScreen(screen: ReactNode, key = path) {
    return <DeferredScreen key={key} onBack={path === "/" ? undefined : () => navigate("/")}>{screen}</DeferredScreen>;
  }

  function renderScreen() {
    if (accountSession?.tournamentPilot && !account && onlineSignal && !serverUnavailable) {
      return <TournamentPilotSignIn onSignIn={(next) => {
        changeAccount(next);
        navigate(tournamentPath);
      }} />;
    }
    if (path === "/" && offlineTable) return deferScreen(<OfflineHub initial={offlineTable} online={networkReady}
      onClose={() => { setOfflineTable(undefined); setOfflineScene("menu"); }} onScene={setOfflineScene}
      playSound={playSound} playCue={playCue} vibrate={vibrate} settings={settings} navigate={navigate} publish={publishOffline}
      onLegacyGame={setLegacyOffline} endGameRef={offlineEndGame} onRequestLeave={requestTableDeparture} />);
    if (path === tournamentPath) {
      if (tournamentAccount && canEnterTournament) return deferScreen(<TournamentScreen key={tournamentAccount.id}
        account={tournamentAccount} connected={networkReady} android={isAndroid}
        savedAt={cached?.savedAt} sessionExpiresAt={accountSession?.expiresAt ?? cached?.expiresAt}
        data={tournamentData} unavailable={!!tournamentSnapshot && !tournamentData} error={networkReady ? tournament.error : undefined}
        navigate={navigate} refresh={tournament.refresh} playSound={playSound} playCue={playCue} vibrate={vibrate}
        onAudioMode={setTournamentAudio} onScoresVisible={setScoreRound} settingsDialog={settingsDialog} />);
      return <main className="archive-screen account-loading"><p role="status">{waitingForAccount ? "Vérification de la connexion…" :
        isAndroid && offlineAvailable ? "Connecte-toi au jeu pour consulter le tournoi et autoriser une première manche." : "Cette page est indisponible."}</p>
        <button type="button" onClick={() => navigate("/")}>Retour à l’accueil</button></main>;
    }
    const tableMatch = routeId(path, "/bilans/");
    const match = tableMatch ?? routeId(path, "/parties/");
    const profile = routeId(path, "/joueurs/");
    const archiveProps = {
      navigate, backToTable: !!currentHub,
      ...(currentHub?.gameFinished && { leaveTable: () => requestTableDeparture(async () => {
        if (!await leaveHub(currentHub)) return false;
        navigate("/");
        return true;
      }) }),
    };
    const previousPath = window.history.state?.previous;
    const tournamentRewards = tournamentData && { data: tournamentData, refresh: tournament.refresh };
    if (profile) return deferScreen(<PublicProfile key={profile} id={profile} viewerId={account?.id}
      rankingPath={previousPath === "/joueurs" || previousPath === tournamentPath ? previousPath : undefined}
      rewards={profile === account?.id ? rewards : undefined}
      tournamentRewards={profile === account?.id ? tournamentRewards : undefined} {...archiveProps} />);
    if (path === "/joueurs") return deferScreen(<PlayersDirectory {...archiveProps} />);
    if (path === "/mes-stats" && account) return deferScreen(<PublicProfile key={account.id} id={account.id} personal
      rewards={rewards} tournamentRewards={tournamentRewards} {...archiveProps} />);
    if (path === "/recompenses" && account) return deferScreen(<RewardsScreen key={account.id} id={account.id}
      rewards={rewards} tournamentRewards={tournamentRewards} {...archiveProps} />);
    if (waitingForAccount && (path === "/" || path === "/compte")) {
      return <main className="archive-screen account-loading"><p role="status">Vérification de la connexion…</p></main>;
    }
    const needsAccount = !account && ((showAccountShortcuts && ["/mes-stats", "/recompenses"].includes(path)) ||
      (accountSession?.enabled && (path === "/mes-parties" || (match && !guestMatchToken(match)))));
    if ((signInEntry && onlineSignal && !serverUnavailable) || path === "/compte" || path === registrationPath || needsAccount) {
      return <AccountScreen key={path} account={(path === "/compte" ? accountForEditor : account) ?? null} onChange={changeAccount} navigate={navigate}
        online={canEditOnline} avatarGuard={avatarGuard} onAvatarSync={startAvatarSync} onSignOut={leaveAccount}
        backPath={path === "/compte" && window.history.state?.ficoDutch && typeof previousPath === "string" && previousPath.startsWith("/")
          && !previousPath.startsWith("//") ? previousPath : "/"}
        entry={signInEntry} onGuest={signInEntry || path === "/compte" ? enterAsGuest : undefined}
        registrationPath={signInEntry || path === "/compte" || path === registrationPath ? registrationPath : undefined}
        forStats={path === "/mes-stats"} forRewards={path === "/recompenses"} startRegistration={path === registrationPath} />;
    }
    if (match && accountSession) return deferScreen(<MatchArchive key={path} id={match} tableSummary={!!tableMatch} {...archiveProps} />);
    if (path === "/mes-parties" && accountSession) return deferScreen(<RecentMatches {...archiveProps} />);
    if (currentHub?.gameStarted) {
      const { memorizationDeadline } = currentHub;
      if (memorizationDeadline === undefined) {
        return (
          <main className="game-screen">
            <div className="game-actions">{settings}</div>
            <p role="status">En attente de la distribution des cartes…</p>
          </main>
        );
      }

      return deferScreen(
        <RoundScreen gameUiVersion={currentHub.gameUiVersion}
          key={`${currentHub.id}:${currentHub.gameNumber}`}
          hubId={currentHub.id}
          gameNumber={currentHub.gameNumber}
          guideKey={`${currentHub.id}:${currentHub.gameNumber}:${account?.id ?? "guest"}`}
          guideDefault={!account || (account.helpUntil ?? 0) > serverNow()}
          hostId={currentHub.hostId}
          playerId={playerId ?? ""}
          deadline={memorizationDeadline}
          members={currentHub.players}
          botDifficulty={currentHub.botDifficulty}
          roundOptions={{ ...currentHub, ...currentHub.nextOptions }}
          onToggleRoundOption={(option, roundNumber) => socket.emit("hub:round-option", {
            hubId: currentHub.id, gameNumber: currentHub.gameNumber, roundNumber, option,
          })}
          roundRating={currentHub.roundRating}
          gameFinished={currentHub.gameFinished}
          hostRound={hostRound?.hubId === currentHub.id && hostRound.gameNumber === currentHub.gameNumber ? hostRound.state : null}
          peers={peers}
          remoteEngine={currentHub.authoritative}
          updateHostRound={updateHostRound}
          onStartNextRound={startNextRound}
          nextRoundLocked={currentHub.startingRound !== undefined}
          onRestart={restartGame}
          onLeave={requestHubDeparture}
          onInterrupt={interrupt}
          restarting={restarting}
          restartDeadline={currentHub.restartDeadline}
          restartVariants={currentHub.restartVariants}
          resultsRound={currentHub.resultsRound}
          seatingFriends={currentHub.seatingFriends}
          friendDirectory={account && networkReady ? friends : undefined}
          settings={settings}
          management={management}
          playSound={playSound}
          playCue={playCue}
          vibrate={vibrate}
          onScoresVisible={showScoreRound}
          rewards={rewards.roundAwards}
          clockVersion={currentHub.clockVersion}
          onTogglePause={currentHub.hostId === playerId && networkReady && !currentHub.gameFinished
            ? () => socket.emit("hub:pause", { hubId: currentHub.id, gameNumber: currentHub.gameNumber,
              action: currentHub.manualPause ? "resume" : "pause" }) : undefined}
          pause={currentHub.hostPause
            ? { reason: currentHub.hostPause.transfer ? "transfer" : "host", deadline: currentHub.pauseDeadline }
            : !networkReady ? { reason: "local" }
              : currentHub.manualPause ? { reason: "manual", deadline: currentHub.manualResumeDeadline,
                startedAt: currentHub.manualPauseClock } : null}
          connected={networkReady}
        />, currentHub.id
      );
    }

    const isHost = currentHub?.hostId === playerId;
    const previewListing = hubs.find(({ id, isPrivate }) => id === previewHub?.id && !isPrivate);
    return (
      <main className="home-page" data-theme={theme} data-home-entry={homeEntry || undefined} data-hub-lobby={!!currentHub || undefined}>
        {theme === "noel" && <div className="home-snow" aria-hidden="true" />}
        <header className="top-bar home-top-bar">
          <div className={offlineMode ? "brand home-brand-offline" : "brand"}>
            <HomeLogo />
            {offlineMode && <span className="home-offline-status" role="status">Mode hors ligne activé</span>}
          </div>
          {homeEntry && networkReady && !session ? <div className="home-settings-stack">
            {settings}
            <button type="button" className="home-offline-switch" role="switch" aria-label="Mode hors ligne"
              aria-checked={offlineMode} disabled={offlineModePending} onClick={toggleOfflineMode}>
              <span aria-hidden="true" />
            </button>
          </div> : settings}
          <span className="version">{GAME_CONFIG.version.slice(-3)}</span>
        </header>
        <div className="home-content">
          {currentHub ? (
            <HubLobby key={currentHub.id} hub={currentHub} playerId={playerId} connected={networkReady} awaitingPeers={awaitingPeers}
              usingRelay={peers.relayedPeers.length > 0} isHost={isHost} navigate={navigate}
              friendDirectory={account ? friends : undefined}
              canStart={networkReady && !awaitingPeers && currentHub.players.length >= GAME_CONFIG.players.min &&
                hostRound?.hubId !== currentHub.id}
              onStart={() => startGame(currentHub)} onLeave={requestHubDeparture}
              onAddBot={() => socket.emit("hub:add-bot", { hubId: currentHub.id })}
              onUpdate={(variants, endThreshold, access) => socket.emit("hub:update-settings", { variants, endThreshold, ...access })}
              onCycleBotDifficulty={() => socket.emit("hub:round-option", {
                hubId: currentHub.id, gameNumber: currentHub.gameNumber, option: "botDifficulty",
              })}
              onRemove={(playerId) => socket.emit("hub:remove-guest", { hubId: currentHub.id, playerId })}
              onDecision={(requestId, accept, done) => {
                socket.timeout(8_000).emit("hub:admission-decision", { hubId: currentHub.id, requestId, accept }, done);
              }} />
          ) : (
            <div className="home-entry-layout">
              {guestResults && account && networkReady && <section className="home-panel home-offline" aria-label="Parties invitées">
                <p>Des parties invitées sont enregistrées sur cet appareil.</p>
                <button type="button" onClick={() => {
                  void linkGuestResults(guestResults, account.id).then(() => {
                    rememberOfflineIdentity({ ...account, accountId: account.id });
                    setGuestResults(undefined);
                    window.dispatchEvent(new Event("ficodutch:offline-results"));
                  });
                }}>Ajouter à mon historique</button>
              </section>}
              {!tutorialHidden && tutorialProgress.length < tutorialChapterIds.length && <div className="home-tutorial">
                <button type="button" className="home-tutorial-open" onClick={() => navigate(tutorialPath)}>
                  <BookOpen size={16} aria-hidden="true" /> Didacticiel
                  <span aria-label={`${tutorialProgress.length} chapitres terminés sur ${tutorialChapterIds.length}`}>
                    {tutorialProgress.length}/{tutorialChapterIds.length}
                  </span>
                </button>
                <button type="button" className="home-tutorial-hide" aria-label="Masquer le didacticiel sur l’accueil" onClick={() => {
                  localStorage.setItem(tutorialHiddenKey, "1");
                  setTutorialHidden(true);
                }}><X size={17} aria-hidden="true" /></button>
              </div>}
              {offlineAvailable || offlineMode ? <section className="home-panel home-offline" data-local-mode={offlineMode || undefined} aria-label="Création du hub hors ligne">
                {offlineAvailable && <p role="status">{onlineSignal ? "Serveur indisponible" : "Hors ligne"}</p>}
                <button className="primary-button" type="button" onClick={() =>
                  setOfflineTable({ ...makeOfflineTable(account ? { ...account, accountId: account.id } : offlineIdentity()), localOnly: offlineMode })}>
                  Créer un hub hors ligne
                </button>
              </section> : <div className="home-panel home-entry">
                {previewHub && previewListing && <HubPreview key={previewHub.id} hub={previewHub} canJoin={canJoinHub(previewListing)}
                  onClose={() => setPreviewHubId(null)} onJoin={() => joinHub(previewHub.id)} />}
                <form className="home-create" onSubmit={(event) => {
                  event.preventDefault();
                  createHub();
                }}>
                  {sessionNotice && <p className="home-notice" role="status">{sessionNotice}</p>}
                  <div className="home-create-row">
                    {!accountSession ? <button type="button" onClick={() => {
                        void readAccount().then(setAccountSession, () => setSessionNotice("La connexion au compte est indisponible."));
                      }}>Vérifier la connexion</button> : homeIdentity ? <strong className="home-identity" title={homeIdentity.name}>
                        {account ? <Link path="/compte" navigate={navigate} className="account-identity-link" aria-label="Mon compte">
                          <PlayerAvatar id={account.id} name={account.name} accountId={account.id} mini />
                        </Link> : <PlayerAvatar id={homeIdentity.id} name={homeIdentity.name} initials={guest?.initials} mini />}
                        <span>{account ? <Link path="/compte" navigate={navigate} className="account-identity-link">
                          {homeIdentity.name}
                        </Link> : homeIdentity.name}<TournamentMedal accountId={account?.id} /></span>
                      </strong> : <span role="status">Identité invité en préparation…</span>}
                    <button className="primary-button" type="submit" disabled={!accountSession || !!pendingAdmission || offlineModePending}>
                      <Plus size={19} aria-hidden="true" /> Créer un Hub
                    </button>
                  </div>
                  {accountSession?.enabled && !account && <div className="account-links">
                    <a href="/compte" onClick={(event) => { event.preventDefault(); navigate("/compte"); }}>Se connecter ou créer un compte</a>
                  </div>}
                </form>
                <section className="home-join" aria-label="Hubs disponibles">
                  <div className="hub-list">
                    {hubs.length === 0 ? (
                      <p className="empty-hubs">Aucun Hub disponible.</p>
                    ) : hubs.map((hub) => (
                      <div className="hub-item" key={hub.id}>
                        <div className="hub-info">
                          <strong><HubName hub={hub} /></strong>
                          {"gameStarted" in hub
                            ? <span>Hub Privé{hub.isFriendsOnly && " · Amis"} · {hub.gameFinished ? "Terminée" : hub.gameStarted ? "En partie" : "En attente"}</span>
                            : <span>{hub.isFriendsOnly ? "Hub Amis · " : `${hub.playerCount}/${hub.maxPlayers} joueurs · `}{hubStatusLabels[hub.status]}</span>}
                          {hub.isUnranked && <span>Non classé</span>}
                          {pendingAdmission?.hubId === hub.id && <span role="status">{pendingAdmission.status === "next-round"
                            ? "En attente de la prochaine manche" : pendingAdmission.status === "capacity"
                              ? "En attente d’une place" : "En attente de validation"}</span>}
                        </div>
                        <div className="hub-actions">
                          {!hub.isPrivate && <button type="button" className="preview-button" aria-label={`Aperçu du ${hub.name}`}
                            onClick={() => setPreviewHubId(hub.id)}>Aperçu</button>}
                          {pendingAdmission?.hubId === hub.id
                            ? <button type="button" className="join-button"
                                onClick={() => socket.emit("hub:cancel-admission", { hubId: hub.id })}>Annuler</button>
                            : <button type="button" className="join-button" disabled={offlineModePending || !canJoinHub(hub)}
                                onClick={() => joinHub(hub.id)}>Rejoindre</button>}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>}
              {(tournamentPublicAt !== undefined || account?.tournaments || isAndroid && offlineAvailable) && <TournamentHomeTile snapshot={tournamentSnapshot}
                pending={tournamentPublicAt !== undefined && !tournament.data}
                offline={isAndroid && offlineAvailable} asGuest={!tournamentAccount}
                onOpen={() => navigate(tournamentAccount || isAndroid && offlineAvailable ? tournamentPath : "/compte")} />}
            </div>
          )}
        </div>
        {homeEntry && <footer className="home-footer">
          {accountSession?.enabled && account &&
            <FriendsPanel key={account.id} navigate={navigate} connected={networkReady} directory={friends} />}
          <nav className="home-stats" aria-label="Raccourcis">
            {showAccountShortcuts && <>
              <button type="button" onClick={() => navigate("/mes-stats")}>
                <span>Mes stats</span>
              </button>
              <button type="button" className="home-rewards-tile" aria-label="Médailles"
                aria-description={unseenRewards ? "Nouvelles médailles à consulter" : undefined} onClick={() => navigate("/recompenses")}>
                <span>Médailles</span>{unseenRewards && <RewardDot />}
              </button>
              <button type="button" onClick={() => navigate("/joueurs")}>
                <span>Classement</span>
              </button>
            </>}
            <button type="button" aria-haspopup="dialog" onClick={() => themeDialog.current?.showModal()}>
              <span>Thèmes</span>
            </button>
          </nav>
          {!offlineAvailable && <HomeActivity ready={networkReady && !!homeIdentity} guestToken={guestPresenceToken} />}
          <HomeThemes dialog={themeDialog} theme={theme} onThemeChange={changeTheme} />
        </footer>}
      </main>
    );
  }

  return (
    <PersonalThemeContext.Provider value={theme}>
      <AvatarOwnerContext.Provider value={accountForEditor?.id}>
      <TournamentMedalContext.Provider value={tournamentData?.medals ?? {}}>
      <div className="screen-content" hidden={showTutorial}>{renderScreen()}</div>
      {rewards.toast && <RewardUnlocked badge={rewards.toast} />}
      {showTutorial && deferScreen(<TutorialScreen key={path} section={routeId(path, `${tutorialPath}/`)} navigate={navigate}
        playSound={playSound} completed={tutorialProgress} onChapterComplete={recordTutorialChapter} />)}
      <FriendHubInvitations available={!!account && networkReady && !offlineMode && !offlineTable && !tournamentData?.active && !(currentHub?.gameStarted && !currentHub.gameFinished)}
        onJoin={() => navigate("/")} />
      <GameSettings dialog={settingsDialog} musicVolume={musicVolume} onMusicVolumeChange={changeMusicVolume}
        effectsVolume={effectsVolume} onEffectsVolumeChange={changeEffectsVolume}
        hapticsEnabled={hapticsEnabled} onHapticsChange={changeHapticsEnabled}
        theme={theme} onThemeChange={changeTheme} management={path === tournamentPath ? undefined : management}
        home={path === "/" && !currentHub && !offlineTable}
        onEndGame={offlineTable && legacyOffline ? () => offlineEndGame.current?.() : management ? interrupt : undefined}
        onTutorial={() => navigate(tutorialPath)}
        onLeave={offlineTable && !legacyOffline && offlineScene !== "menu" ? () =>
          requestTableDeparture(() => offlineEndGame.current?.() ?? Promise.resolve(false))
          : currentHub?.gameStarted && networkReady ? requestHubDeparture : undefined}
        onAccount={accountSession?.enabled || accountForEditor ? () => navigate("/compte") : undefined}
        onSignOut={account && !offlineTable && !currentHub?.gameStarted ? async () => {
          const leave = async () => { changeAccount(await leaveAccount()); navigate("/"); };
          if (!avatarGuard.current?.(() => void leave().catch(() => {}))) await leave();
        } : undefined} />
      <dialog ref={leaveTableDialog} className="hub-management game-settings" aria-labelledby="leave-table-title"
        onCancel={(event) => { if (leavingTable) event.preventDefault(); }}
        onClose={() => { leaveTableAction.current = null; }}>
        <InterruptConfirmation titleId="leave-table-title" heading="Quitter la table ?" confirmLabel="Confirmer le départ"
          description="Tu sortiras de la table en cours." pending={leavingTable} error={leaveTableError}
          onCancel={() => leaveTableDialog.current?.close()} onConfirm={() => void confirmTableDeparture()} />
      </dialog>
      </TournamentMedalContext.Provider>
      </AvatarOwnerContext.Provider>
    </PersonalThemeContext.Provider>
  );
}

export default App;
