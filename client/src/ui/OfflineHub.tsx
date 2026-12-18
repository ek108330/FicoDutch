import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { BOT_DIFFICULTIES, DEFAULT_BOT_DIFFICULTY } from "../../../shared/botDifficulty";
import { themes } from "../../../shared/botThemes.json";
import { dealingMs, roundStartMs } from "../../../shared/roundTiming.json";
import type { Hub, HubOptions } from "../../../shared/hubTypes";
import { createRound } from "../game/createRound";
import { scheduleNextRound } from "../game/roundCycle";
import { shiftGameClock } from "../game/gameClock";
import { deserializeGame, serializeGame } from "../game/gamePersistence";
import { completedRoundsAfter, logDeal } from "../game/matchJournal";
import { matchStatistics } from "../game/matchStatistics";
import type { GameState } from "../game/gameTypes";
import type { UpdateHostRound } from "../game/useRoundTurn";
import { dealAnonymousProfiles } from "../game/anonymousProfiles";
import { closeOfflineTable, saveOfflineTable, type OfflineResult, type OfflineTable } from "../network/offlineGames";
import { usePersonalTheme } from "../config/personalTheme";
import HubLobby from "./HubLobby";
import HomeLogo from "./HomeLogo";
import RoundScreen from "./RoundScreen";
import type { PlayAudioCue, PlayGameSound } from "./useGameAudio";
import type { PlayHaptic } from "./useGameHaptics";

const localPeers = {
  hostConnected: true, connectedPeers: [], relayedPeers: [], send: () => false,
  subscribe: () => () => {},
};

function restoreGame(table: OfflineTable) {
  if (!table.game) return null;
  return shiftGameClock(deserializeGame(table.game), performance.now() - (table.savedClock ?? 0));
}

function startGame(hub: Hub, clock: number) {
  const initial = createRound(hub.players.map(({ id, accountId, pseudo, isBot }) =>
    ({ id, accountId, pseudo, isBot, totalScore: 0 })), hub.variants, hub.endThreshold, 1, Math.random, true);
  return logDeal({ ...initial, matchId: `${hub.id}:${hub.gameNumber}`, isUnranked: hub.isUnranked,
    phase: "dealing", phaseDeadline: clock + roundStartMs + dealingMs,
    ...(hub.isAnonymous && { anonymousProfiles: dealAnonymousProfiles(initial.players) }) }, clock);
}

function applyOptions(hub: Hub, options?: HubOptions): Hub {
  if (!options) return hub;
  const { isPrivate, isFriendsOnly, isAnonymous, isUnranked, botDifficulty } = options;
  return {
    ...hub,
    isPrivate: isPrivate === undefined ? hub.isPrivate : isPrivate || undefined,
    isFriendsOnly: isFriendsOnly === undefined ? hub.isFriendsOnly : isFriendsOnly || undefined,
    isAnonymous: isAnonymous === undefined ? hub.isAnonymous : isAnonymous || undefined,
    isUnranked: isUnranked === undefined ? hub.isUnranked : isUnranked || undefined,
    botDifficulty: botDifficulty ?? hub.botDifficulty,
  };
}

type Props = {
  initial: OfflineTable;
  online: boolean;
  settings: ReactNode;
  navigate: (path: string) => void;
  onClose: () => void;
  onScene: (scene: "menu" | "game" | "score") => void;
  publish: (table: OfflineTable, signal: AbortSignal) => Promise<((latest: GameState | null) => void) | undefined>;
  onLegacyGame: (legacy: boolean) => void;
  endGameRef: RefObject<(() => Promise<boolean>) | null>;
  onRequestLeave: (action: () => Promise<boolean>) => void;
  playSound: PlayGameSound;
  playCue: PlayAudioCue;
  vibrate: PlayHaptic;
};

export default function OfflineHub({ initial, online, settings, navigate, onClose, onScene, publish, onLegacyGame, endGameRef, onRequestLeave, playSound, playCue, vibrate }: Props) {
  const theme = usePersonalTheme();
  const [hub, setHub] = useState(initial.hub);
  const [game, setGame] = useState(() => restoreGame(initial));
  const [pausedAt, setPausedAt] = useState<number>();
  const [storageError, setStorageError] = useState(false);
  const busy = useRef(false);
  const stateRef = useRef(game);
  const roundBotDifficulty = useRef(initial.roundBotDifficulty ?? (game && game.phase !== "results" ? initial.hub.botDifficulty : undefined));
  const playedBotDifficulty = useRef(initial.playedBotDifficulty);
  const gameStarted = !!game;
  const atResults = game?.phase === "results";
  const finished = !!game?.result?.gameWinnerIds.length;
  const owner = initial.owner;

  const update: UpdateHostRound = useCallback((_id, transition) => {
    const current = stateRef.current;
    if (!current || busy.current) return;
    const next = transition(current, hub.players, hub.isAnonymous);
    if (next === current) return;
    if (next.roundNumber !== current.roundNumber) roundBotDifficulty.current = hub.botDifficulty ?? DEFAULT_BOT_DIFFICULTY;
    if (next.phase === "results" && current.phase !== "results" && roundBotDifficulty.current) {
      playedBotDifficulty.current = { round: next.roundNumber, engine: roundBotDifficulty.current };
    }
    stateRef.current = next;
    setGame(next);
  }, [hub.botDifficulty, hub.isAnonymous, hub.players]);

  function snapshot(nextHub: Hub, next: GameState | null, clock = pausedAt ?? performance.now()): OfflineTable {
    return { hub: nextHub, owner, localOnly: initial.localOnly, ...(next && { game: serializeGame(next), savedClock: clock,
      roundBotDifficulty: roundBotDifficulty.current, playedBotDifficulty: playedBotDifficulty.current }) };
  }

  const resultFor = useCallback((state: GameState | null): OfflineResult | undefined => {
    if (!state?.matchId) return;
    const rounds = completedRoundsAfter(state.journal, 0);
    if (!rounds.length) return;
    const status = state.result?.gameWinnerIds.length && !state.isUnranked ? "finished" : "interrupted";
    return { id: state.matchId, ownerId: owner.accountId, startedAt: hub.createdAt, endedAt: Date.now(),
      players: hub.players.map(({ id, pseudo, isBot }) => ({ id, pseudo, isBot })), status, rounds,
      lastRoundBotDifficulty: playedBotDifficulty.current?.engine,
      report: matchStatistics(state.journal, status) };
  }, [hub.createdAt, hub.players, owner.accountId]);

  useEffect(() => {
    if (busy.current) return;
    const table = { hub, owner, localOnly: initial.localOnly, ...(game && { game: serializeGame(game), savedClock: pausedAt ?? performance.now(),
      roundBotDifficulty: roundBotDifficulty.current, playedBotDifficulty: playedBotDifficulty.current }) };
    const result = finished ? resultFor(game) : undefined;
    void (result ? closeOfflineTable(table, result) : saveOfflineTable(table))
      .then(() => {
        setStorageError(false);
        if (result) window.dispatchEvent(new Event("ficodutch:offline-results"));
      }, () => setStorageError(true));
  }, [finished, game, hub, initial.localOnly, owner, pausedAt, resultFor]);

  useEffect(() => onScene(gameStarted ? atResults ? "score" : "game" : "menu"), [atResults, gameStarted, onScene]);

  const publishOnline = useEffectEvent(async (signal: AbortSignal) => {
    if (busy.current || stateRef.current?.startingNextRound || finished) return;
    const accept = await publish(snapshot(hub, stateRef.current), signal);
    if (!accept || signal.aborted || busy.current) return;
    busy.current = true;
    try { await closeOfflineTable(); }
    catch { setStorageError(true); }
    accept(stateRef.current);
  });
  const changingRound = !!game?.startingNextRound;
  useEffect(() => {
    if (!online || initial.localOnly || changingRound || finished) return;
    const controller = new AbortController();
    queueMicrotask(() => { if (!controller.signal.aborted) void publishOnline(controller.signal); });
    return () => controller.abort();
  }, [online, initial.localOnly, changingRound, finished]);

  function togglePause() {
    const now = performance.now();
    if (pausedAt === undefined) setPausedAt(now);
    else {
      update(hub.id, (current) => shiftGameClock(current, now - pausedAt));
      setPausedAt(undefined);
    }
  }

  function addBot() {
    setHub((current) => {
      if (current.players.length >= current.maxPlayers) return current;
      const botIndex = Array.from({ length: 5 }, (_, i) => i + 1)
        .find((i) => !current.players.some((player) => player.botIndex === i))!;
      const namePool: string[] | undefined = Object.hasOwn(themes, theme) ? themes[theme as keyof typeof themes] : undefined;
      const pseudo = namePool?.find((name) => current.players.every((player) => player.pseudo !== name)) ?? `Bot ${botIndex}`;
      return { ...current, players: [...current.players, { id: crypto.randomUUID(), pseudo, botIndex, isBot: true,
        isHost: false, connected: true, connectionVersion: 1 }] };
    });
  }

  function settingsForNext(options: HubOptions) {
    setHub((current) => applyOptions(current, options));
  }

  function cycleDifficulty() {
    const difficulty = hub.botDifficulty ?? DEFAULT_BOT_DIFFICULTY;
    settingsForNext({ botDifficulty: BOT_DIFFICULTIES[(BOT_DIFFICULTIES.indexOf(difficulty) + 1) % BOT_DIFFICULTIES.length] });
  }

  function begin(nextHub: Hub) {
    const clock = performance.now();
    const state = startGame(nextHub, clock);
    setHub({ ...nextHub, gameUiVersion: 2 });
    stateRef.current = state;
    roundBotDifficulty.current = nextHub.botDifficulty ?? DEFAULT_BOT_DIFFICULTY;
    playedBotDifficulty.current = undefined;
    setGame(state);
    setPausedAt(undefined);
  }

  async function close(restart?: { threshold: Hub["endThreshold"] }) {
    if (busy.current) return false;
    busy.current = true;
    const state = stateRef.current;
    const result = resultFor(state);
    const nextHub = restart && { ...hub, gameNumber: hub.gameNumber + 1, createdAt: Date.now(), endThreshold: restart.threshold,
      variants: state?.result?.nextVariants ?? hub.variants, clockVersion: hub.clockVersion + 1 };
    try {
      await closeOfflineTable(nextHub ? snapshot(nextHub, null) : undefined, result);
      window.dispatchEvent(new Event("ficodutch:offline-results"));
      if (nextHub) begin(nextHub);
      else onClose();
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
    finally { busy.current = false; }
  }

  const endLocalGame = useEffectEvent(() => close());
  useEffect(() => {
    onLegacyGame(!!gameStarted && hub.gameUiVersion !== 2);
    endGameRef.current = () => endLocalGame();
    return () => { endGameRef.current = null; };
  }, [endGameRef, gameStarted, hub.gameUiVersion, onLegacyGame]);

  const storageNotice = storageError && <p className="home-notice" role="alert">Impossible d’enregistrer la table sur cet appareil.</p>;
  if (game) {
    const inGameSettings = <>{settings}{storageNotice}</>;
    return <RoundScreen gameUiVersion={hub.gameUiVersion} key={hub.gameNumber} hubId={hub.id} gameNumber={hub.gameNumber} hostId={owner.id} playerId={owner.id}
      deadline={game.phaseDeadline ?? 0} members={hub.players} botDifficulty={hub.botDifficulty}
      roundOptions={hub} onToggleRoundOption={(option) => {
        if (option === "botDifficulty") cycleDifficulty();
        else settingsForNext({ [option]: !hub[option] });
      }} roundRating={undefined} gameFinished={finished} hostRound={game} peers={localPeers} updateHostRound={update}
      onRestart={(threshold) => { void close({ threshold }); }}
      onLeave={() => onRequestLeave(() => close())} restarting={false}
      onInterrupt={hub.gameUiVersion === 2 ? undefined : () => { void close(); }} onTogglePause={togglePause} resultsRound={atResults ? game.roundNumber : undefined}
      settings={inGameSettings} playSound={playSound} playCue={playCue} vibrate={vibrate} connected clockVersion={hub.clockVersion}
      pause={pausedAt === undefined ? null : { reason: "manual", startedAt: pausedAt }} practice
      onStartNextRound={(number) => update(hub.id, (state) => scheduleNextRound(state, number, performance.now(), !!hub.isUnranked))} />;
  }

  return <main className="home-page" data-theme={theme} data-hub-lobby>
    <header className="top-bar home-top-bar"><div className="brand"><HomeLogo /></div>{settings}</header>
    <div className="home-content">
      {!online && <p className="home-notice" role="status">Hors ligne</p>}
      {storageNotice}
      <HubLobby hub={hub} playerId={owner.id} connected isHost awaitingPeers={false} usingRelay={false} offline
        canStart={hub.players.length >= 2} navigate={navigate} onStart={() => begin({ ...hub, gameStarted: true })}
        onLeave={() => { void close(); }} onAddBot={addBot} onUpdate={(variants, endThreshold, options) => {
          setHub((current) => applyOptions({ ...current, variants, endThreshold }, options));
        }} onCycleBotDifficulty={cycleDifficulty} onRemove={(id) => {
          setHub((current) => ({ ...current, players: current.players.filter((player) => player.id !== id || !player.isBot) }));
        }} onDecision={() => {}} />
    </div>
  </main>;
}
