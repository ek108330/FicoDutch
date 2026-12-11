import { useCallback, useEffect, useRef, useState } from "react";
import type { HubPlayer } from "../../../shared/hubTypes";
import { GAME_CONFIG } from "../config/gameConfig";
import type { useHubPeers } from "../network/useHubPeers";
import type { GameState } from "./gameTypes";
import { getRoundLeaders, getRoundResultView } from "./hands";
import { getBotReactionDelay, getBotStep, playBotStep } from "./bot";
import {
  allPlayersMemorized, getMemorizedCards, getOtherMemorizedPositions, memorizeCard, setMemorizationReady,
  type MemorizeRequest,
} from "./memorization";
import { advanceRoundSetup, scheduleNextRound, toggleNextVariant, toggleVariantProposal } from "./roundCycle";
import { roundStartMs } from "../../../shared/roundTiming.json";
import {
  beginPlay, dutchAnnouncementRemaining, expireTurn, getCardMotionView, getTurnView, playTurn, SWAP_SETTLE_MS, TURN_DURATION_MS,
  type TurnAction, type TurnRequest,
} from "./turn";
import type { GameVariants } from "./variants";
import { phaseRank, readRoundPacket, roundPacket, type RoundView, type RoundViewVersion } from "./roundViewSync";

type ReceivedView = { view: RoundView; deadline: number | null; receivedAt: number };
type SentView = RoundViewVersion & { link: string; state: GameState; firstDeadline: number };
export type UpdateHostRound = (hubId: string,
  update: (state: GameState, members: HubPlayer[], anonymous?: boolean) => GameState) => void;

type Options = {
  hubId: string;
  gameNumber: number;
  hostId: string;
  playerId: string;
  members: HubPlayer[];
  firstDeadline: number;
  paused: boolean;
  resultsRound?: number;
  seatingFriends?: boolean;
  practice?: boolean;
  clockVersion: number;
  hostRound: GameState | null;
  extraBotDiscardDelay: boolean;
  updateHostRound: UpdateHostRound;
  onStartNextRound?: (roundNumber: number) => void;
  peers: ReturnType<typeof useHubPeers>;
  now: number;
};

const phaseLength: Record<RoundView["phase"], number> = {
  dealing: roundStartMs + GAME_CONFIG.round.dealingMs,
  memorization: GAME_CONFIG.round.memorizationMs,
  playing: TURN_DURATION_MS,
  results: GAME_CONFIG.round.resultsMs,
};

function getDeadline(state: GameState, firstDeadline: number) {
  if (state.phase === "playing") return state.turn?.deadline ?? null;
  return state.phase === "memorization" ? state.phaseDeadline ?? firstDeadline : state.phaseDeadline;
}

function projectRound(
  state: GameState, viewer: string, now: number, firstDeadline: number, clockVersion: number
): RoundView | null {
  const playerIds = state.players.filter(({ hasLeft }) => !hasLeft).map(({ id }) => id);
  const isPlayingRound = playerIds.includes(viewer);
  const anonymous = state.anonymousProfiles && { anonymousProfiles: state.anonymousProfiles };
  const deadline = getDeadline(state, firstDeadline);
  const base = {
    roundNumber: state.roundNumber,
    clockVersion,
    remainingMs: deadline === null ? null
      : Math.max(0, Math.min(phaseLength[state.phase] + dutchAnnouncementRemaining(state, now), deadline - now)),
    leaderIds: getRoundLeaders(state),
    variants: state.variants,
    isUnranked: state.isUnranked,
    playerIds,
    ...anonymous,
  };
  if (state.phase === "playing") {
    const turn = getTurnView(state, isPlayingRound ? viewer : undefined, now);
    return turn && { ...base, phase: "playing", turn };
  }
  if (state.phase === "results") {
    const result = getRoundResultView(state, isPlayingRound);
    return result && { ...base, phase: "results", result, startingNextRound: state.startingNextRound,
      nextRoundUnranked: state.nextRoundUnranked,
      cardMotion: isPlayingRound ? getCardMotionView(state, now) : null };
  }
  const setup = {
    ...base,
    sixCards: state.variants.sixCards,
    players: state.players.map(({ id, pseudo, cards }) => ({ id, pseudo, cardCount: cards.length })),
  };
  return state.phase === "memorization"
    ? { ...setup, phase: state.phase, memorized: isPlayingRound ? getMemorizedCards(state, viewer) : [],
      observedPositions: getOtherMemorizedPositions(state, viewer) }
    : { ...setup, phase: state.phase };
}

function acceptRoundView(current: ReceivedView | null, view: RoundView, receivedAt: number): ReceivedView {
  if (current && view.clockVersion < current.view.clockVersion) return current;
  const deadline = view.remainingMs === null
    ? null
    : receivedAt + Math.max(0, Math.min(phaseLength[view.phase] +
      (view.phase === "playing" ? view.turn.dutch?.announcementMs ?? 0 : 0), view.remainingMs));
  if (current?.view.roundNumber === view.roundNumber) {
    const previous = current.view;
    if (phaseRank[previous.phase] > phaseRank[view.phase]) return current;
    let sameStage = previous.phase === view.phase;
    if (previous.phase === "results" && view.phase === "results") {
      sameStage = previous.startingNextRound === view.startingNextRound;
    }
    if (previous.phase === "playing" && view.phase === "playing") {
      if (view.turn.number < previous.turn.number) return current;
      sameStage = view.turn.number === previous.turn.number && view.turn.power?.kind === previous.turn.power?.kind &&
        view.turn.power?.pendingSwap === previous.turn.power?.pendingSwap &&
        view.turn.finalReaction === previous.turn.finalReaction && view.turn.ending === previous.turn.ending;
    }
    if (sameStage && previous.clockVersion === view.clockVersion && current.deadline !== null && deadline !== null) {
      return { view, deadline: Math.min(current.deadline, deadline), receivedAt };
    }
  } else if (current && view.roundNumber < current.view.roundNumber) return current;
  return { view, deadline, receivedAt };
}

export function useRoundTurn({
  hubId, gameNumber, hostId, playerId, members, firstDeadline, paused, resultsRound, seatingFriends, practice,
  clockVersion, hostRound, extraBotDiscardDelay, updateHostRound, onStartNextRound, peers, now,
}: Options) {
  const { connectedPeers, hostConnected, relayedPeers, send } = peers;
  const [received, setReceived] = useState<ReceivedView | null>(null);
  const [needsSnapshot, setNeedsSnapshot] = useState(false);
  const sentViews = useRef(new Map<string, SentView>());
  const incoming = useRef<{ link: string; version: RoundViewVersion } | null>(null);
  const botReactions = useRef({ round: 0, reference: 0, delays: new Map<string, number>() });
  const isHost = playerId === hostId;
  const ownVersion = members.find(({ id }) => id === playerId)?.connectionVersion;
  const hostVersion = members.find(({ id }) => id === hostId)?.connectionVersion;
  const receiveLink = `${gameNumber}/${hostId}/${hostVersion}/${ownVersion}`;
  const enoughPlayers = members.filter(({ connected }) => connected).length >= GAME_CONFIG.players.min;
  const hostDeadline = hostRound ? getDeadline(hostRound, firstDeadline) : null;
  const hostRoundNumber = hostRound?.roundNumber;
  const hostPhase = hostRound?.phase;
  const hostTurnNumber = hostRound?.turn?.number;

  const sendView = useCallback((id: string, full = false) => {
    const member = members.find((entry) => entry.id === id);
    if (!isHost || !hostRound || paused || !member?.connected || member.isBot) return;
    const link = `${ownVersion}/${member.connectionVersion}/${relayedPeers.includes(id)}`;
    const previous = sentViews.current.get(id);
    const base = !full && previous?.link === link ? previous : undefined;
    if (base?.state === hostRound && base.firstDeadline === firstDeadline && base.view.clockVersion === clockVersion) return;
    const view = projectRound(hostRound, id, performance.now(), firstDeadline, clockVersion);
    if (!view) return;
    const sequence = (previous?.sequence ?? 0) + 1;
    if (send(id, roundPacket(gameNumber, sequence, view, base))) {
      sentViews.current.set(id, { link, sequence, view, state: hostRound, firstDeadline });
    } else if (previous) {
      sentViews.current.set(id, { ...previous, link: "" });
    }
  }, [clockVersion, firstDeadline, gameNumber, hostRound, isHost, members, ownVersion, paused, relayedPeers, send]);

  useEffect(() => {
    for (const [id, baseline] of sentViews.current) {
      if (!members.some((member) => member.id === id)) sentViews.current.delete(id);
      else if (baseline.link && !connectedPeers.includes(id)) sentViews.current.set(id, { ...baseline, link: "" });
    }
    for (const { id } of members) {
      if (connectedPeers.includes(id)) sendView(id);
    }
  }, [connectedPeers, members, sendView]);

  useEffect(() => {
    if (!needsSnapshot || paused || isHost || !hostConnected) return;
    const request = () => send(hostId, { type: "round-sync", game: gameNumber });
    request();
    const timer = window.setInterval(request, 1_000);
    return () => window.clearInterval(timer);
  }, [gameNumber, hostConnected, hostId, isHost, needsSnapshot, paused, send]);

  useEffect(() => {
    if (!isHost || paused || !hostRound) return;
    const reactions = botReactions.current;
    if (reactions.round !== hostRound.roundNumber || reactions.reference !== hostRound.reaction.reference) {
      reactions.round = hostRound.roundNumber;
      reactions.reference = hostRound.reaction.reference;
      reactions.delays.clear();
    }
    const time = performance.now();
    const announcementPause = dutchAnnouncementRemaining(hostRound, time);
    const step = getBotStep(hostRound, time + announcementPause, (id) => {
      const existing = reactions.delays.get(id);
      if (existing !== undefined) return existing;
      const delay = getBotReactionDelay();
      reactions.delays.set(id, delay);
      return delay;
    }, extraBotDiscardDelay);
    if (!step) return;
    const motionEnd = step.action.kind !== "reaction" && hostRound.cardMotion?.move.kind === "swap"
      ? hostRound.cardMotion.at + SWAP_SETTLE_MS : 0;
    const delay = Math.ceil(Math.max(announcementPause + step.delay, motionEnd - time));
    const timer = window.setTimeout(() => updateHostRound(hubId, (state) =>
      state === hostRound ? playBotStep(state, step, performance.now()) : state
    ), delay);
    return () => window.clearTimeout(timer);
  }, [extraBotDiscardDelay, hostRound, hubId, isHost, paused, updateHostRound]);

  useEffect(() => {
    if (isHost && !paused && hostRound && allPlayersMemorized(hostRound)) {
      updateHostRound(hubId, (state) => allPlayersMemorized(state) ? beginPlay(state, performance.now()) : state);
    }
  }, [hostRound, hubId, isHost, paused, updateHostRound]);

  useEffect(() => {
    if (paused || hostDeadline === null || !Number.isFinite(hostDeadline) || hostRoundNumber === undefined || !hostPhase) return;
    if (hostPhase === "results" && !hostRound?.startingNextRound) return;
    const roundNumber = hostRoundNumber;
    const phase = hostPhase;
    const deadline = hostDeadline;
    let timer: number;
    function tick() {
      const time = performance.now();
      if (time < deadline) {
        timer = window.setTimeout(tick, Math.ceil(deadline - time));
        return;
      }
      updateHostRound(hubId, (state, currentMembers, anonymous) => {
        if (state.roundNumber !== roundNumber || state.phase !== phase ||
            getDeadline(state, firstDeadline) !== deadline) return state;
        if (phase === "playing" && hostTurnNumber !== undefined) return expireTurn(state, hostTurnNumber, time);
        if (phase === "memorization") return beginPlay(state, time);
        return advanceRoundSetup(state, roundNumber, currentMembers, time, anonymous);
      });
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [firstDeadline, hostDeadline, hostPhase, hostRound?.startingNextRound, hostRoundNumber, hostTurnNumber, hubId, members, paused, updateHostRound]);

  const receive = useCallback((senderId: string, message: { type: unknown }) => {
    if (isHost && message.type === "round-sync") {
      if ("game" in message && message.game === gameNumber) sendView(senderId, true);
    } else if (!paused && isHost && message.type === "variant-proposal") {
      const request = message as { roundNumber?: unknown; variant?: unknown; enabled?: unknown; clockVersion?: unknown };
      if (request.clockVersion !== clockVersion || typeof request.variant !== "string" ||
          typeof request.roundNumber !== "number" || typeof request.enabled !== "boolean") return;
      const { roundNumber, variant, enabled } = request;
      updateHostRound(hubId, (state, currentMembers) => currentMembers.some(({ id, connected }) => id === senderId && connected)
        ? toggleVariantProposal(state, roundNumber, senderId, variant as keyof GameVariants, enabled) : state);
    } else if (!paused && !seatingFriends && isHost && message.type === "start-next-round") {
      const request = message as { roundNumber?: unknown; clockVersion?: unknown };
      if (request.clockVersion !== clockVersion || typeof request.roundNumber !== "number" || request.roundNumber !== resultsRound) return;
      if (hostRound && (hostRound.phaseDeadline === null || performance.now() >= hostRound.phaseDeadline) &&
          enoughPlayers && members.some(({ id, connected, isBot }) => id === senderId && connected && !isBot) &&
          hostRound.players.some(({ id, hasLeft }) => id === senderId && !hasLeft)) onStartNextRound?.(request.roundNumber);
    } else if (!paused && isHost && message.type === "memorize") {
      const request = message as Partial<MemorizeRequest>;
      if (request.clockVersion !== clockVersion) return;
      updateHostRound(hubId, (state, currentMembers) => state.roundNumber === request.roundNumber &&
        currentMembers.some(({ id, connected }) => id === senderId && connected)
        ? memorizeCard(state, senderId, request.position, performance.now(), state.phaseDeadline ?? firstDeadline, request.revealed) : state
      );
    } else if (!paused && isHost && message.type === "memorization-ready") {
      const request = message as { clockVersion?: unknown; roundNumber?: unknown; ready?: unknown };
      if (request.clockVersion !== clockVersion) return;
      updateHostRound(hubId, (state, currentMembers) => state.roundNumber === request.roundNumber &&
        currentMembers.some(({ id, connected }) => id === senderId && connected)
        ? setMemorizationReady(state, senderId, request.ready, performance.now(), state.phaseDeadline ?? firstDeadline) : state);
    } else if (!paused && isHost && message.type === "turn-action") {
      const request = message as Partial<TurnRequest>;
      if (request.clockVersion !== clockVersion) return;
      updateHostRound(hubId, (state, currentMembers) => state.roundNumber === request.roundNumber &&
        currentMembers.some(({ id, connected }) => id === senderId && connected)
        ? playTurn(state, senderId, request.turnNumber, request.action, performance.now()) : state
      );
    } else if (!isHost && senderId === hostId && (message.type === "round-view" || message.type === "round-delta")) {
      const base = incoming.current?.link === receiveLink ? incoming.current.version : undefined;
      const next = readRoundPacket(message, gameNumber, base);
      if (next === undefined) return;
      const receivedAt = performance.now();
      if (next === null) {
        setNeedsSnapshot(true);
        return;
      }
      if (next.view.clockVersion < clockVersion) return;
      incoming.current = { link: receiveLink, version: next };
      if (message.type === "round-view") setNeedsSnapshot(false);
      setReceived((current) => acceptRoundView(current, next.view, receivedAt));
    }
  }, [clockVersion, enoughPlayers, firstDeadline, gameNumber, hostId, hostRound, hubId, isHost, members, onStartNextRound,
    paused, receiveLink, resultsRound, seatingFriends, sendView, updateHostRound]);

  const scene = isHost
    ? hostRound && projectRound(hostRound, playerId, now, firstDeadline, clockVersion)
    : received?.view ?? null;
  const deadline = isHost ? hostDeadline : received?.deadline ?? null;
  const view = scene?.phase === "playing" ? scene.turn : null;
  const dutch = view?.dutch;
  const announcementMs = Math.max(0, (dutch?.announcementMs ?? 0) - (isHost ? 0 : Math.max(0, now - (received?.receivedAt ?? now))));
  const remaining = scene ? Math.max(0, Math.min(phaseLength[scene.phase], (deadline ?? now) - now - announcementMs)) : 0;
  const announcement = announcementMs > 0 ? view?.players.find(({ id }) => id === dutch?.announcerId) : undefined;
  const waitingForClock = !isHost && (needsSnapshot || !received || clockVersion > received.view.clockVersion);
  const spectating = !!scene && !scene.playerIds.includes(playerId);
  const canAct = !spectating && !paused && announcementMs === 0 && !waitingForClock && remaining > 0 && (isHost || hostConnected);
  const canPlay = canAct && view?.playerId === playerId && !view.finalReaction && !view.ending;
  const canAnnounceDutch = canAct && !!view?.canAnnounceDutch;
  const canReact = !spectating && !paused && announcementMs === 0 && !waitingForClock && !!view?.reaction.canAttempt &&
    (!view.finalReaction || remaining > 0) && (isHost || hostConnected);
  const startingNext = scene?.phase === "results" && !!scene.startingNextRound;
  const showStartNext = !spectating && (isHost || remaining <= 0 || startingNext) &&
    scene?.phase === "results" && !scene.result.gameWinnerIds.length;
  const canStartNext = showStartNext && !paused && !seatingFriends && !waitingForClock && enoughPlayers && !startingNext &&
    (practice || resultsRound === scene?.roundNumber) && (isHost || hostConnected);
  const roundNumber = scene?.roundNumber ?? 0;
  const finalMotion = scene?.phase === "results" && scene.cardMotion &&
    (isHost || (received?.receivedAt ?? 0) + scene.cardMotion.remainingMs > now) ? scene.cardMotion : null;

  function memorize(position: number, revealed: boolean) {
    const time = performance.now();
    if (spectating || paused || waitingForClock || scene?.phase !== "memorization" || deadline === null || time >= deadline) return false;
    if (!isHost) {
      const request: MemorizeRequest = { type: "memorize", roundNumber, clockVersion, position, revealed };
      return send(hostId, request);
    }
    updateHostRound(hubId, (state) => state.roundNumber === roundNumber
      ? memorizeCard(state, playerId, position, time, state.phaseDeadline ?? firstDeadline, revealed) : state
    );
    return true;
  }

  function confirmMemorization(ready: boolean) {
    const time = performance.now();
    if (spectating || paused || waitingForClock || scene?.phase !== "memorization" || deadline === null || time >= deadline) return false;
    if (!isHost) return send(hostId, { type: "memorization-ready", roundNumber, clockVersion, ready });
    updateHostRound(hubId, (state) => state.roundNumber === roundNumber
      ? setMemorizationReady(state, playerId, ready, time, state.phaseDeadline ?? firstDeadline) : state);
    return true;
  }

  function dispatch(action: TurnAction) {
    if (!view) return;
    if (isHost) {
      updateHostRound(hubId, (state) => state.roundNumber === roundNumber
        ? playTurn(state, playerId, view.number, action, performance.now()) : state
      );
    } else {
      const request: TurnRequest = { type: "turn-action", roundNumber, clockVersion, turnNumber: view.number, action };
      send(hostId, request);
    }
  }

  function act(action: TurnAction) {
    if (!(action.kind === "dutch-intent" ? canAnnounceDutch : canPlay) || deadline === null || performance.now() >= deadline) return;
    dispatch(action);
  }

  function react(position: number) {
    if (!canReact || !view || view.reaction.blockedPositions?.includes(position)) return;
    const player = view.players.find(({ id }) => id === playerId);
    if (player) dispatch({ kind: "reaction", position, reference: view.reaction.reference, handVersion: player.handVersion });
  }

  function toggleVariant(key: keyof GameVariants) {
    if (!paused && isHost) updateHostRound(hubId, (state) => toggleNextVariant(state, roundNumber, key));
  }

  function proposeVariant(variant: keyof GameVariants) {
    if (paused || isHost || scene?.phase !== "results") return;
    send(hostId, { type: "variant-proposal", roundNumber, variant, enabled: !scene.result.nextVariants[variant], clockVersion });
  }

  function startNext() {
    if (!canStartNext) return;
    if (!isHost) {
      send(hostId, { type: "start-next-round", roundNumber, clockVersion });
      return;
    }
    if (onStartNextRound) {
      onStartNextRound(roundNumber);
      return;
    }
    updateHostRound(hubId, (state, currentMembers) =>
      currentMembers.filter(({ connected }) => connected).length >= GAME_CONFIG.players.min
        ? scheduleNextRound(state, roundNumber, performance.now()) : state);
  }

  return { scene, deadline, view, finalMotion, announcement, remaining, canPlay, canAnnounceDutch, canReact, receive, memorize, confirmMemorization, act, react,
    canStartNext, showStartNext, startingNext, toggleVariant, proposeVariant, startNext, waitingForClock, spectating };
}
