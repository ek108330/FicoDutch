import { manualDiagnosticsAccountId } from "../../../shared/manualDiagnostics";
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleHelp, Clock3, Pause, Play } from "lucide-react";
import { GAME_CONFIG } from "../config/gameConfig";
import type { Hub, HubOption, HubOptions, HubPlayer } from "../../../shared/hubTypes";
import type { RewardBadge } from "../../../shared/rewardTypes";
import { pauseResumeMs, roundStartMs } from "../../../shared/roundTiming.json";
import { memorizationLimit } from "../game/memorization";
import { anonymousThemeName } from "../game/anonymousProfiles";
import type { CardTarget, GameState } from "../game/gameTypes";
import { useRoundTurn, type UpdateHostRound } from "../game/useRoundTurn";
import { FINAL_REACTION_MS } from "../game/turn";
import { variantsChanged } from "../game/roundCycle";
import type { useHubPeers } from "../network/useHubPeers";
import { useNetworkLatency } from "../network/useNetworkLatency";
import { useTableEmojis } from "../network/useTableEmojis";
import GameTable, { UpcomingTableArt } from "./GameTable";
import TableEmojiPicker from "./TableEmojiPicker";
import CardBlockReportButton from "./CardBlockReportButton";
import { emojis as emojiChoices } from "../../../shared/hubSocial.json";
import { ActionCardGuide, ActiveVariants } from "./TableGuide";
import { useCardFeedback } from "./useCardFeedback";
import type { PlayAudioCue, PlayGameSound } from "./useGameAudio";
import type { PlayHaptic } from "./useGameHaptics";
import { TurnPanel, TurnPiles } from "./TurnControls";
import RoundResults from "./RoundResults";
import PerimeterClock from "./PerimeterClock";
import { CardBackMark } from "./PlayingCard";
import { tablePlayerName } from "./playerAvatarConfig";
import { hubPlayerName, usePersonalTheme } from "../config/personalTheme";
import LobbyChat from "./LobbyChat";
import { HubInvitePanel, type FriendDirectory } from "./FriendsPanel";
import type { HubManagementOptions } from "./HubManagement";

type RoundScreenProps = {
  hubId: string;
  gameNumber?: number;
  guideKey?: string;
  guideDefault?: boolean;
  hostId: string;
  playerId: string;
  deadline: number;
  members: HubPlayer[];
  botDifficulty?: Hub["botDifficulty"];
  botDifficultyLabel?: string;
  roundOptions?: HubOptions;
  onToggleRoundOption?: (option: HubOption, roundNumber: number) => void;
  roundRating: Hub["roundRating"];
  gameFinished: boolean;
  hostRound: GameState | null;
  peers: ReturnType<typeof useHubPeers>;
  updateHostRound: UpdateHostRound;
  onStartNextRound?: (roundNumber: number) => void;
  nextRoundLocked?: boolean;
  onRestart: (endThreshold: Hub["endThreshold"]) => void;
  onLeave: () => void;
  onInterrupt?: () => void;
  restarting: boolean;
  restartDeadline?: number;
  restartVariants?: Hub["variants"];
  resultsRound?: number;
  seatingFriends?: boolean;
  friendDirectory?: FriendDirectory;
  settings: ReactNode;
  management?: HubManagementOptions;
  playSound: PlayGameSound;
  playCue?: PlayAudioCue;
  vibrate?: PlayHaptic;
  onScoresVisible?: (round: number | null) => void;
  rewards?: RewardBadge[];
  connected: boolean;
  clockVersion: number;
  pause: { reason: "host" | "transfer" | "local" | "manual"; deadline?: number; startedAt?: number } | null;
  onTogglePause?: () => void;
  practice?: boolean;
  remoteEngine?: boolean;
  gameUiVersion?: 2;
  tournamentLabel?: string;
  tournamentAbandon?: ReactNode;
};

type Memorization = { roundNumber: number; chosen: number[]; visible: number[] };
const emptySelection: Memorization = { roundNumber: 0, chosen: [], visible: [] };
const guidePreference = "ficodutch-current-game-help";

function readGuide(key: string | undefined, defaultValue: boolean) {
  if (!key) return defaultValue;
  try {
    const saved = JSON.parse(sessionStorage.getItem(guidePreference) ?? "null");
    if (saved?.key === key && typeof saved.shown === "boolean") return saved.shown;
  } catch {}
  return defaultValue;
}

export default function RoundScreen({
  hubId, gameNumber = 1, guideKey, guideDefault = false, hostId, playerId, deadline: firstDeadline, members, botDifficulty, botDifficultyLabel, roundOptions, onToggleRoundOption,
  roundRating, gameFinished, hostRound,
  peers, updateHostRound, onStartNextRound, nextRoundLocked, onRestart, onLeave, onInterrupt, restarting, restartDeadline, restartVariants, resultsRound, seatingFriends,
  friendDirectory, settings, management, playSound, playCue, vibrate, onScoresVisible, rewards, connected, clockVersion, pause, onTogglePause, practice, gameUiVersion, tournamentLabel, tournamentAbandon, remoteEngine,
}: RoundScreenProps) {
  const { hostConnected, send, subscribe } = peers;
  const theme = usePersonalTheme();
  const membersById = useMemo(() => new Map(members.map((member) => [member.id, member])), [members]);
  const [now, setNow] = useState(() => performance.now());
  const [memory, setMemory] = useState<Memorization>(emptySelection);
  const [guide, setGuide] = useState(() => ({ key: guideKey, shown: readGuide(guideKey, guideDefault) }));
  if (guide.key !== guideKey) setGuide({ key: guideKey, shown: readGuide(guideKey, guideDefault) });
  const showCardGuide = guide.shown;
  useEffect(() => {
    if (guide.key) {
      try { sessionStorage.setItem(guidePreference, JSON.stringify(guide)); } catch {}
    }
  }, [guide]);
  function toggleCardGuide() {
    setGuide({ key: guideKey, shown: !showCardGuide });
  }
  const cardGuideId = useId();
  const startTitleId = useId();
  const visibleMemory = useRef(0);
  const heardDutch = useRef<string>(null);
  const heardTurn = useRef<string>(null);
  const scoredRound = useRef(0);
  const paused = pause !== null;
  const manualPause = pause?.reason === "manual" ? pause : null;
  const turn = useRoundTurn({ hubId, gameNumber, hostId, playerId, members, firstDeadline, gameFinished,
    hostRound, botDifficulty, peers, updateHostRound, onStartNextRound,
    now: manualPause?.startedAt ?? now, paused, resultsRound, seatingFriends, practice, clockVersion, remoteEngine });
  const { scene, deadline, spectating, receive: receiveTurn } = turn;
  const phase = scene?.phase;
  const latency = useNetworkLatency(connected && !practice && !!phase && phase !== "results");
  const roundNumber = scene?.roundNumber ?? 0;
  const sharedAnonymousProfiles = scene?.anonymousProfiles;
  const anonymousProfiles = useMemo(() => {
    if (!sharedAnonymousProfiles || theme === "standard") return sharedAnonymousProfiles;
    return Object.fromEntries(Object.entries(sharedAnonymousProfiles).map(([id, profile]) =>
      [id, { ...profile, pseudo: anonymousThemeName(theme, profile.pseudo) }]));
  }, [sharedAnonymousProfiles, theme]);
  const memorized = scene?.phase === "memorization" ? scene.memorized : [];
  const localMemory = memory.roundNumber === roundNumber ? memory
    : { ...emptySelection, visible: memorized.filter(({ revealed }) => revealed).map(({ position }) => position) };
  const chosen = [...new Set([...memorized.map(({ position }) => position), ...localMemory.chosen])];
  const revealed = memorized.filter(({ position }) => localMemory.visible.includes(position));
  const limit = memorizationLimit(scene?.phase === "memorization" && scene.sixCards);
  const memorizing = phase === "memorization" && turn.remaining > 0;
  const connectionReady = remoteEngine || playerId !== hostId ? hostConnected : !!hostRound;
  const canSelect = !spectating && !paused && !turn.waitingForClock && memorizing && connectionReady;
  const finished = !paused && scene?.phase === "results" && !!scene.result.gameWinnerIds.length;
  const ticking = !finished || !!turn.finalMotion || restartDeadline !== undefined;
  const emojisEnabled = (!practice || !!tournamentLabel) && !paused && !turn.waitingForClock && connectionReady && connected &&
    (phase === "memorization" || phase === "playing");
  const feedback = useCardFeedback(
    !paused && !turn.waitingForClock && connectionReady ? turn.view : null, roundNumber, clockVersion, playSound,
    spectating ? undefined : playerId, vibrate,
  );
  const announcement = !paused && !turn.waitingForClock && connectionReady ? turn.announcement : undefined;
  const announcementId = announcement ? `${roundNumber}:${announcement.id}` : null;
  const localTurn = turn.canPlay && turn.view ? `${roundNumber}:${turn.view.number}` : null;
  useEffect(() => {
    if (!localTurn || heardTurn.current === localTurn) return;
    heardTurn.current = localTurn;
    playSound("turn");
    vibrate?.(18);
  }, [localTurn, playSound, vibrate]);
  useEffect(() => {
    if (!announcementId || heardDutch.current === announcementId) return;
    heardDutch.current = announcementId;
    playSound("dutch");
    if (announcement?.id === playerId) vibrate?.(28);
  }, [announcementId, announcement?.id, playerId, playSound, vibrate]);
  const soundEmoji = useCallback(() => playSound("emoji"), [playSound]);
  const { choose: chooseEmoji, receive: receiveEmoji, visible: tableEmojis } = useTableEmojis({
    playerId, hostId: tournamentLabel ? playerId : hostId, roundNumber, clockVersion, enabled: emojisEnabled, now, members, send, onShow: soundEmoji,
  });

  function displayName(id: string, pseudo: string) {
    const member = membersById.get(id);
    if (anonymousProfiles) return anonymousProfiles[id]?.pseudo ?? pseudo;
    return member?.isBot ? hubPlayerName(theme, member) : tablePlayerName(pseudo, member?.accountId);
  }

  const waitingMembers = scene ? members.filter(({ id, connected }) => id !== playerId && connected && !scene.playerIds.includes(id)) : [];
  function waitingEmoji(id: string, name: string) {
    const reaction = tableEmojis.get(id);
    if (!reaction) return null;
    const { label, symbol } = emojiChoices[reaction.emoji];
    return <span className="waiting-emoji" role="status" aria-label={`${name} · ${label}`}>{symbol}</span>;
  }
  const waitingNotice = waitingMembers.length > 0 && <aside className="table-waiting" aria-label="Joueurs en attente">
    <Clock3 size={14} aria-hidden="true" />
    <span>{phase === "results" ? "En attente de la prochaine manche" : "En attente"} · {waitingMembers.map(({ id, pseudo }, index) => {
      const name = anonymousProfiles ? anonymousProfiles[id]?.pseudo ?? `Joueur ${index + 1}` : pseudo;
      return <span key={id}>{index > 0 && ", "}{name}{waitingEmoji(id, name)}</span>;
    })}</span>
  </aside>;
  const nextRoundVariants = scene?.phase === "results" && scene.variants &&
    variantsChanged(scene.variants, scene.result.nextVariants)
    ? scene.result.nextVariants : undefined;
  const startVariants = restartDeadline === undefined ? nextRoundVariants : restartVariants;
  const countdown = paused ? undefined : restartDeadline === undefined
    ? turn.startingNext ? Math.min(roundStartMs, turn.remaining) : undefined
    : Math.max(0, Math.min(roundStartMs, restartDeadline - now));
  const firstCountdown = phase === "dealing" ? Math.max(0, turn.remaining - GAME_CONFIG.round.dealingMs) : 0;
  const firstStartVisible = !paused && connectionReady && !turn.waitingForClock && firstCountdown > 0;
  const scoresVisible = !paused && phase === "results" && !turn.finalMotion && !turn.waitingForClock && connectionReady;
  const localResult = scene?.phase === "results" && scoresVisible && !spectating && countdown === undefined ? scene.result : null;
  const roundCue = localResult?.winnerIds.includes(playerId) ? "round-win"
    : localResult?.dutchAnnouncerId === playerId ? "dutch-loss" : null;
  const startCueDeadline = firstStartVisible && deadline !== null ? deadline - GAME_CONFIG.round.dealingMs
    : scoresVisible && countdown !== undefined ? restartDeadline ?? deadline : null;
  const endCueDeadline = !paused && connectionReady && !turn.waitingForClock &&
    turn.view?.finalReaction && !turn.announcement ? deadline : null;
  const startCueActive = startCueDeadline !== null && startCueDeadline - now <= roundStartMs;
  const endCueActive = endCueDeadline !== null;
  const startCueOffset = useEffectEvent(() =>
    startCueDeadline === null ? Infinity : Math.max(0, (roundStartMs + performance.now() - startCueDeadline) / 1000));
  const endCueOffset = useEffectEvent(() =>
    endCueDeadline === null ? Infinity : Math.max(0, (FINAL_REACTION_MS + performance.now() - endCueDeadline) / 1000));
  const vibrateWin = useEffectEvent(() => vibrate?.(38));
  const chat = !practice && <LobbyChat key={hubId} hubId={hubId} playerId={playerId}
    connected={connected && (paused || resultsRound === roundNumber || gameFinished)} playerNames={anonymousProfiles} players={members} />;
  const pauseChat = chat && <div className="pause-chat">{chat}</div>;

  useEffect(() => {
    if (!scoresVisible) return;
    onScoresVisible?.(roundNumber);
    return () => onScoresVisible?.(null);
  }, [onScoresVisible, roundNumber, scoresVisible]);

  useEffect(() => {
    if (!roundCue || scoredRound.current === roundNumber) return;
    scoredRound.current = roundNumber;
    if (roundCue === "round-win") vibrateWin();
    return playCue?.(roundCue);
  }, [playCue, roundCue, roundNumber]);

  useEffect(() => {
    if (startCueActive) return playCue?.("countdown-start", () => startCueOffset());
  }, [playCue, startCueActive]);

  useEffect(() => {
    if (endCueActive) return playCue?.("countdown-end", () => endCueOffset());
  }, [endCueActive, playCue]);

  useEffect(() => {
    const count = canSelect ? revealed.length : 0;
    if (canSelect && visibleMemory.current !== count) playSound("flip");
    visibleMemory.current = count;
  }, [canSelect, playSound, revealed.length]);

  useEffect(() => {
    if (!ticking) return;
    const interval = window.setInterval(() => setNow(performance.now()), 125);
    return () => window.clearInterval(interval);
  }, [ticking]);

  useEffect(() => subscribe((senderId, data) => {
    if (!data || typeof data !== "object" || !("type" in data)) return;
    if (data.type === "table-emoji" || data.type === "table-emoji-request") {
      receiveEmoji(senderId, data);
    } else {
      receiveTurn(senderId, data);
    }
  }), [receiveEmoji, receiveTurn, subscribe]);

  useEffect(() => {
    if (!paused && playerId !== hostId && hostConnected) send(hostId, { type: "round-sync", game: gameNumber });
  }, [gameNumber, hostConnected, hostId, paused, playerId, send]);

  function toggle(position: number) {
    if (!canSelect || deadline === null || performance.now() >= deadline) return;
    const { visible } = localMemory;
    const known = memorized.some((card) => card.position === position);
    if (visible.includes(position)) {
      if (!known || !turn.memorize(position, false)) return;
      const remaining = visible.filter((card) => card !== position);
      setMemory({ roundNumber, chosen, visible: remaining });
      if (remaining.length === 0 && memorized.length === limit) turn.confirmMemorization(true);
      return;
    }
    if (!chosen.includes(position) && chosen.length >= limit) return;
    if (!turn.memorize(position, true)) return;
    setMemory({ roundNumber, chosen: chosen.includes(position) ? chosen : [...chosen, position], visible: [...visible, position] });
  }

  const modern = gameUiVersion === 2;
  const pauseLabel = manualPause ? "Reprendre la partie" : "Mettre la partie en pause";
  const guideVisible = phase === "playing" && showCardGuide && !paused;
  const reportTurn = membersById.get(playerId)?.accountId === manualDiagnosticsAccountId &&
    (!practice || tournamentLabel) && !spectating && !paused ? turn.view : null;
  const invitations = !practice && !spectating && !membersById.get(playerId)?.isBot && friendDirectory &&
    <HubInvitePanel hubId={hubId} directory={friendDirectory} members={members} connected={connected} />;
  const toolbar = <div className="table-options">
    {tournamentAbandon ? <div className="tournament-toolbar-left">{tournamentAbandon}</div> :
      scene?.variants && !finished && <ActiveVariants variants={scene.variants} />}
    <div className="table-toolbar-center">
      {(!practice || tournamentLabel) && (emojisEnabled || manualPause || phase === "dealing") &&
        <TableEmojiPicker key={emojisEnabled ? "emoji-ready" : "emoji-disabled"} disabled={!emojisEnabled} onChoose={chooseEmoji} />}
      {reportTurn && scene && <CardBlockReportButton tournament={!!tournamentLabel} report={{
        hubId, round: roundNumber, turn: reportTurn.number, clockVersion: scene.clockVersion,
        activePlayerId: reportTurn.playerId, hasDrawn: reportTurn.hasDrawn, power: reportTurn.power?.kind ?? null,
        remainingMs: Math.round(turn.remaining), discardReference: reportTurn.reaction.reference,
        handVersion: reportTurn.players.find(({ id }) => id === playerId)?.handVersion ?? 0,
        canPlay: turn.canPlay, canReact: turn.canReact, reactionSpent: reportTurn.reaction.spent,
        blockedCards: reportTurn.reaction.blockedPositions?.length ?? 0,
        connection: playerId === hostId ? "host" : !hostConnected ? "unavailable" :
          peers.relayedPeers.includes(hostId) ? "relay" : "direct",
      }} />}
    </div>
    <div className="table-toolbar-actions">
      {phase === "playing" && <button type="button" className="table-guide-trigger"
        aria-label="Aide des cartes action" title="Aide des cartes action" aria-pressed={guideVisible}
        aria-controls={guideVisible ? cardGuideId : undefined} disabled={paused} onClick={toggleCardGuide}>
        <CircleHelp aria-hidden="true" />
      </button>}
      {onTogglePause && (manualPause || (phase && phase !== "results")) &&
        <button type="button" className="pause-trigger" aria-label={pauseLabel} title={pauseLabel}
          disabled={manualPause?.deadline !== undefined} onClick={onTogglePause}>
          {manualPause ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        </button>}
      {invitations}
      {!(modern && manualPause) && settings}
    </div>
  </div>;

  const pauseRemaining = manualPause?.deadline === undefined ? null : Math.max(0, manualPause.deadline - now);
  const pauseOverlay = manualPause && <div className="table-pause-overlay">
    <section className="table-pause-panel" aria-labelledby="table-pause-title">
      {modern && settings}
      <h1 id="table-pause-title" aria-live="polite">{pauseRemaining === null ? "Partie en pause" : "Reprise de la partie"}</h1>
      {pauseRemaining !== null && <>
        <PerimeterClock remaining={pauseRemaining} duration={pauseResumeMs} label="Reprise dans" />
        <strong className="pause-countdown-number" aria-hidden="true">
          {Math.ceil(Math.max(1, Math.min(pauseResumeMs, pauseRemaining)) / 1_000)}
        </strong>
      </>}
      {pauseChat}
    </section>
  </div>;

  if (manualPause && (!scene || turn.waitingForClock || phase === "results" || !connectionReady)) {
    return <main className="game-screen table-screen">{pauseOverlay}{toolbar}</main>;
  }

  if (!scene || (scene.phase !== "results" && ((!manualPause && pause) || turn.waitingForClock || !connectionReady))) {
    const transfer = pause?.reason === "transfer";
    const hostPaused = pause?.reason === "host" || transfer;
    return (
      <main className="game-screen">
        {!(modern && hostPaused) && <div className="game-actions">{settings}</div>}
        <section className="round-results" aria-labelledby="pause-title">
          {hostPaused && pause.deadline !== undefined && <PerimeterClock remaining={pause.deadline - now}
            duration={GAME_CONFIG.network.reconnectGracePeriodSeconds * 1_000} label="Délai de reprise" radius={15} />}
          {modern && hostPaused && settings}
          <h1 id="pause-title">{transfer ? "Transfert de la table" : hostPaused ? "Partie en pause" : "Reconnexion à la table"}</h1>
          <p role="status">{transfer ? "Le nouvel hôte reprend la partie." : hostPaused ? "En attente du retour de l’hôte." : "Ta place est conservée."}</p>
          {hostPaused && pauseChat}
        </section>
      </main>
    );
  }

  const initialVariants = firstStartVisible && scene.variants && Object.values(scene.variants).some(Boolean)
    ? scene.variants : undefined;
  const announcedVariants = initialVariants ?? (scene.phase === "results" && !turn.waitingForClock && connectionReady ? startVariants : undefined);
  const announcedUnranked = firstStartVisible ? scene.isUnranked : scene.phase === "results" && !turn.waitingForClock && connectionReady &&
    (restartDeadline === undefined ? scene.nextRoundUnranked : roundOptions?.isUnranked);
  const announcementRemaining = firstStartVisible ? firstCountdown : countdown;
  if ((announcedVariants || announcedUnranked) && announcementRemaining !== undefined) {
    const startLabel = firstStartVisible ? "Début de la partie dans"
      : restartDeadline === undefined ? "Manche suivante dans" : "Nouvelle partie dans";
    const hasActiveVariants = announcedVariants && Object.values(announcedVariants).some(Boolean);
    const announcedRound = firstStartVisible ? roundNumber : restartDeadline === undefined ? roundNumber + 1 : 1;
    return (
      <main className="game-screen table-screen">
        {tournamentLabel && toolbar}
        <GameTable localPlayerId={playerId} roundNumber={announcedRound} tournamentLabel={tournamentLabel}
          members={membersById} anonymousProfiles={anonymousProfiles} playSound={playSound} controls={null} piles={null}
          players={members.map(({ id, pseudo }) => ({
            id, pseudo: anonymousProfiles ? anonymousProfiles[id]?.pseudo ?? "Joueur anonyme" : pseudo, cardCount: 0,
          }))}
          overlay={<section className="table-start-panel" aria-labelledby={startTitleId}>
            <PerimeterClock remaining={announcementRemaining} duration={roundStartMs} label={startLabel} radius={15} />
            <header>
              <h1 id={startTitleId}>{announcedUnranked ? "Partie non classée" : hasActiveVariants ? "Variantes actives" : "Aucune variante active"}</h1>
              <strong aria-hidden="true">{Math.max(1, Math.ceil(announcementRemaining / 1_000))}</strong>
            </header>
            {announcedVariants && <ActiveVariants variants={announcedVariants} announcement />}
          </section>} />
      </main>
    );
  }

  if (firstStartVisible) {
    return <main className="game-screen">
      <UpcomingTableArt roundNumber={roundNumber} />
      <div className="game-actions">{settings}</div>
      <section className="table-pause-panel first-game-countdown" aria-labelledby="first-game-title">
        <h1 id="first-game-title">La partie va commencer</h1>
        <PerimeterClock remaining={firstCountdown} duration={roundStartMs} label="Début de la partie dans" />
        <strong className="pause-countdown-number" aria-hidden="true">{Math.ceil(firstCountdown / 1_000)}</strong>
      </section>
    </main>;
  }

  if (scene.phase === "results") {
    if (turn.finalMotion && !paused && connectionReady) {
      return (
        <main className="game-screen table-screen">
          <GameTable localPlayerId={playerId} roundNumber={roundNumber} members={membersById} isUnranked={scene.isUnranked} tournamentLabel={tournamentLabel}
            anonymousProfiles={anonymousProfiles} cardMotion={turn.finalMotion}
            playSound={playSound} leaderIds={modern && tournamentLabel ? undefined : scene.leaderIds}
            players={scene.result.players.map(({ id, pseudo, cards, handLayout }) => ({ id, pseudo, cardCount: cards.length, handLayout }))}
            waitingNotice={waitingNotice}
            controls={<section className="round-panel"><strong>Manche {roundNumber}</strong></section>} />
          {toolbar}
        </main>
      );
    }
    return <>
      <RoundResults gameUiVersion={gameUiVersion}
        key={roundNumber}
        result={scene.result}
        isUnranked={scene.isUnranked}
        chat={chat}
        rewards={scene.isUnranked ? undefined : rewards?.filter((badge) => badge.round?.number === roundNumber)}
        settings={<>
          {invitations}
          {settings}
        </>}
        members={membersById}
        management={!paused && !restarting && countdown === undefined ? management : undefined}
        roundNumber={roundNumber}
        ratingDeltas={!scene.isUnranked && roundRating?.number === roundNumber ? roundRating.deltas : undefined}
        anonymousProfiles={anonymousProfiles}
        remaining={turn.remaining}
        waitingForNextRound={spectating}
        isHost={playerId === hostId}
        canEditVariants={!paused && playerId === hostId && !restarting && countdown === undefined}
        options={roundOptions}
        hostHasAccount={!!membersById.get(hostId)?.accountId}
        onToggleOption={!paused && playerId === hostId && resultsRound === roundNumber && !restarting && !nextRoundLocked && countdown === undefined && onToggleRoundOption
          ? (option) => onToggleRoundOption(option, roundNumber) : undefined}
        canStartNext={turn.canStartNext && !nextRoundLocked}
        showStartNext={turn.showStartNext}
        soloContinuation={turn.soloContinuation && !nextRoundLocked && connectionReady}
        onLeave={!tournamentLabel ? onLeave : undefined}
        waitingNotice={waitingNotice}
        countdown={countdown}
        playerId={playerId}
        proposalPlayerName={(id) => {
          const member = membersById.get(id);
          if (anonymousProfiles) return anonymousProfiles[id]?.pseudo ?? "Joueur anonyme";
          return member?.pseudo ?? scene.result.players.find((player) => player.id === id)?.pseudo ?? "Joueur parti";
        }}
        proposeVariant={practice || paused || countdown !== undefined ? undefined : turn.proposeVariant}
        toggleVariant={turn.toggleVariant}
        startNext={turn.startNext}
        onRestart={onRestart}
        onInterrupt={onInterrupt}
        gameFinished={gameFinished}
        canRestart={!paused && gameFinished && !seatingFriends && !restarting && countdown === undefined &&
          members.filter(({ connected }) => connected).length >= GAME_CONFIG.players.min}
      />
      {countdown !== undefined && <UpcomingTableArt roundNumber={restartDeadline === undefined ? roundNumber + 1 : 1} />}
    </>;
  }

  const memorization = canSelect ? { revealed, chosen, limit, toggle } : undefined;
  const turnControls = turn.view ? { view: turn.view, canPlay: turn.canPlay, act: turn.act } : null;
  const power = turnControls?.view.power;
  const localHand = turnControls?.view.players.find(({ id }) => id === playerId);
  const replacementScope = turnControls?.canPlay && !power && turnControls.view.hasDrawn && localHand
    ? [roundNumber, clockVersion, turnControls.view.number, localHand.handVersion].join(":") : undefined;
  const reaction = turnControls && localHand && turn.canReact ? {
    scope: [roundNumber, clockVersion, turnControls.view.reaction.reference, localHand.handVersion].join(":"),
    play: turn.react,
    spent: turnControls.view.reaction.spent,
    blockedPositions: turnControls.view.reaction.blockedPositions,
  } : undefined;
  const powerControls = turnControls?.canPlay && power?.selection
    ? {
        kind: power.kind,
        selection: power.selection,
        chooseCard: (target: CardTarget) => {
          const hand = turnControls.view.players.find(({ id }) => id === target.playerId);
          if (hand) turn.act({ kind: "power-card", target, handVersion: hand.handVersion });
        },
        choosePlayer: (id: string) => turn.act({ kind: "power-player", playerId: id }),
        hideCard: () => turn.act({ kind: "power-hide" }),
      }
    : undefined;

  return (
    <main className="game-screen table-screen" data-spectating={spectating || undefined}>
      {spectating && <header className="spectator-banner">
        <Clock3 size={18} aria-hidden="true" />
        <h1>En attente de la prochaine manche</h1>
        {waitingEmoji(playerId, "Toi")}
        <button type="button" className="leave-table-button" onClick={onLeave}>Quitter</button>
      </header>}
      <GameTable
        latency={latency}
        isUnranked={scene.isUnranked}
        tournamentLabel={tournamentLabel}
        localPlayerId={playerId}
        roundNumber={roundNumber}
        members={membersById}
        anonymousProfiles={anonymousProfiles}
        waitingNotice={waitingNotice}
        playSound={playSound}
        players={scene.phase === "playing" ? scene.turn.players : scene.players}
        memorization={memorization}
        observedPositions={scene.phase === "memorization" ? scene.observedPositions : undefined}
        dealingUntil={phase === "dealing" ? deadline ?? undefined : undefined}
        leaderIds={modern && tournamentLabel ? undefined : scene.leaderIds}
        activePlayerId={turnControls?.view.playerId}
        opponentClock={!spectating && turnControls && turnControls.view.playerId !== playerId &&
          !turnControls.view.finalReaction && !turnControls.view.ending && !power?.lookTarget && !power?.pendingSwap
          ? { turn: turnControls.view.number, remaining: turn.remaining } : undefined}
        protectedPlayerId={turnControls?.view.dutch?.announcerId}
        dutchControl={turnControls && turn.canAnnounceDutch ? {
          armed: turnControls.view.dutchArmed,
          toggle: () => turn.act({ kind: "dutch-intent", enabled: !turnControls.view.dutchArmed }),
        } : undefined}
        look={power?.lookTarget && turn.remaining > 0 ? { target: power.lookTarget, remaining: turn.remaining } : undefined}
        power={powerControls}
        exchangeTargets={power?.exchangeTargets}
        tableEmojis={emojisEnabled ? tableEmojis : undefined}
        handGuide={guideVisible ? <ActionCardGuide id={cardGuideId} difficulty={members.some(({ isBot }) => isBot) ? botDifficulty : undefined}
          difficultyLabel={botDifficultyLabel} /> : undefined}
        reaction={reaction}
        cardMotion={turn.view?.cardMotion}
        drawnCard={turnControls?.canPlay ? turnControls.view.drawnCard ?? undefined : undefined}
        onDiscardDrawn={turnControls?.canPlay && turnControls.view.hasDrawn ? () => turn.act({ kind: "discard" }) : undefined}
        opponentDrawingId={turn.view?.hasDrawn && (spectating || turn.view.playerId !== playerId)
          ? turn.view.playerId : undefined}
        onReplace={turnControls?.canPlay && !power && turnControls.view.hasDrawn && localHand
          ? (position) => turn.act({ kind: "replace", position, handVersion: localHand.handVersion })
          : undefined}
        replacementScope={replacementScope}
        piles={turnControls ? null : phase === "dealing" ? (
          <section className="table-piles" aria-label="Distribution des cartes">
            <span className="pile-card deck-slot pile-backed deal-deck" data-stacked="true" aria-hidden="true"><CardBackMark /></span>
          </section>
        ) : undefined}
        controls={
          turnControls ? (
            <TurnPanel
              {...turnControls}
              spectating={spectating}
              displayName={displayName}
              dutchAnnouncement={announcement && displayName(announcement.id, announcement.pseudo)}
              remaining={turn.remaining}
              piles={<TurnPiles {...turnControls} spectating={spectating} feedback={feedback} onGiftSlide={() => playSound("slide")} />}
            />
          ) : phase === "dealing" ? null : (
            <section className="round-panel memorization-panel" aria-label="Mémorisation">
              <PerimeterClock remaining={turn.remaining} duration={GAME_CONFIG.round.memorizationMs}
                label="Temps de mémorisation" />
              <strong>Mémorisation</strong>
            </section>
          )
        }
      />
      {pauseOverlay}
      {toolbar}
    </main>
  );
}
