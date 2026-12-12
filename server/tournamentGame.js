const { randomInt, randomUUID } = require("node:crypto");
const { createRound } = require("../client/src/game/createRound.ts");
const { createBotScheduler } = require("../client/src/game/botScheduler.ts");
const { completedRoundsAfter, logDeal, matchEntries } = require("../client/src/game/matchJournal.ts");
const { allPlayersMemorized, memorizeCard, setMemorizationReady } = require("../client/src/game/memorization.ts");
const { beginPlay, expireTurn, playTurn } = require("../client/src/game/turn.ts");
const { projectRound } = require("../client/src/game/projectRound.ts");
const { resumeGameClock } = require("../client/src/game/gameClock.ts");
const { dealingMs, memorizationMs, roundStartMs } = require("../shared/roundTiming.json");
const { scoreRound } = require("./tournamentRules");

const RECONNECT_MS = 120_000;
const random = () => randomInt(2 ** 32) / 2 ** 32;

function createGame(account, number, bots, config, at) {
  const players = [{ id: account.id, pseudo: account.name, accountId: account.id, totalScore: 0 },
    ...Array.from({ length: bots }, (_, i) => ({ id: randomUUID(), pseudo: `Bot ${i + 1}`, isBot: true, totalScore: 0 }))];
  const game = logDeal(createRound(players, config.variants, null, number, random), at);
  return { game: { ...game, phase: "dealing", phaseDeadline: at + roundStartMs + dealingMs }, clock: 1 };
}

function firstTimer(state, at, config, scheduler) {
  const { game } = state;
  if (game.phase === "playing") {
    const bot = scheduler.plan(game, at, config.difficulty);
    if (bot && bot.at < game.turn.deadline) return bot;
    return { at: game.turn.deadline, take: () => (latest, time) => expireTurn(latest, latest.turn.number, time) };
  }
  if (game.phase === "dealing") return { at: game.phaseDeadline, take: () => (latest, time) => ({
    ...latest, phase: "memorization", phaseDeadline: time + memorizationMs,
  }) };
  if (game.phase === "memorization") return { at: game.phaseDeadline, take: () => (latest, time) => beginPlay(latest, time, random) };
}

function updateGame(saved, command, actor, previousAt, now, config, pausedFor = 0) {
  const scheduler = createBotScheduler(undefined, random, saved.bots && { state: saved.game, timers: saved.bots });
  let state = pausedFor ? { ...saved, clock: saved.clock + 1, game: resumeGameClock(saved.game, pausedFor) } : saved;
  let at = pausedFor ? now : previousAt;
  let timer = firstTimer(state, at, config, scheduler);
  let changed = state !== saved;
  // A recoverable timer delay should not apply any human action ahead of an expired turn.
  for (let count = 0; timer && timer.at <= now && count < 48; count++) {
    at = timer.at;
    const apply = timer.take();
    if (apply) state = { ...state, game: apply(state.game, at) };
    changed = true;
    timer = firstTimer(state, at, config, scheduler);
  }
  const game = state.game;
  let next = game;
  if (command?.roundNumber === game.roundNumber && command.clockVersion === state.clock && (!timer || timer.at > now)) {
    if (command.type === "memorize" && typeof command.revealed === "boolean") {
      next = memorizeCard(game, actor, command.position, now, game.phaseDeadline, command.revealed);
    } else if (command.type === "memorization-ready" && game.phase === "memorization") {
      next = setMemorizationReady(game, actor, command.ready, now, game.phaseDeadline);
      if (allPlayersMemorized(next)) next = beginPlay(next, now, random);
    } else if (command.type === "turn-action") {
      next = playTurn(game, actor, command.turnNumber, command.action, now);
    }
  }
  if (next !== game) {
    changed = true;
    state = { ...state, game: next };
    at = now;
    timer = firstTimer(state, at, config, scheduler);
  }
  return { state: changed ? { ...state, bots: scheduler.snapshot() } : saved, at, due: timer?.at ?? null, accepted: next !== game };
}

function resultFromGame(state, actor, config) {
  const round = completedRoundsAfter(state.game.journal, 0).at(-1);
  if (!round || !state.game.result) throw new Error("Missing authoritative tournament result");
  const reactions = matchEntries(state.game.journal).filter((entry) => entry.kind === "reaction" && entry.playerId === actor).length;
  return { round, reactions, result: scoreRound(round, actor, state.game.result.winnerIds, config) };
}

function roundView(row, now) {
  if (row.status !== "active" || !row.state) return null;
  const { state, account_id: accountId } = row;
  const members = state.game.players.map(({ id, pseudo, isBot }) =>
    ({ id, pseudo, isBot, connected: true, connectionVersion: 1, isHost: false, ...(isBot ? {} : { accountId }) }));
  const pausedAt = row.disconnected_at === null ? null : Number(row.disconnected_at);
  const view = projectRound(state.game, accountId, pausedAt ?? now, state.game.phaseDeadline ?? now, state.clock);
  return { id: row.id, phase: row.phase, number: row.number, version: row.version, members, view, pausedAt };
}

module.exports = { RECONNECT_MS, createGame, updateGame, resultFromGame, roundView };
