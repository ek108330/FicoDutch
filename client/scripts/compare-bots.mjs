import { execFileSync } from "node:child_process";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const baseline = process.argv[2] ?? "8dd8005";
const samples = Number(process.argv[3] ?? 64);
if (!Number.isInteger(samples) || samples < 1) throw new Error("Le nombre de graines doit être un entier positif.");
const root = fileURLToPath(new URL("../../", import.meta.url));
const game = new URL("../src/game/", import.meta.url).href;
const revision = execFileSync("git", ["rev-parse", "--verify", `${baseline}^{commit}`], { cwd: root, encoding: "utf8" }).trim();
const oldFiles = new Map(["bot.ts", "botKnowledge.ts", "botStrategy.ts", "botScheduler.ts", "turn.ts", "memorization.ts"].map((name) => [name,
  stripTypeScriptTypes(execFileSync("git", ["show", `${revision}:client/src/game/${name}`], { cwd: root, encoding: "utf8" }))]));

const proxyUrl = `${game}bot.ts?competition`;
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    if (context.parentURL?.startsWith(`${game}botScheduler.ts?competition`) && resolved.url === `${game}bot.ts`) {
      return { ...resolved, url: proxyUrl };
    }
    if (context.parentURL?.endsWith("?before") && resolved.url.startsWith(game) && oldFiles.has(resolved.url.slice(game.length))) {
      return { ...resolved, url: `${resolved.url}?before` };
    }
    return resolved;
  },
  load(url, context, next) {
    if (url === `${game}botScheduler.ts?competition-before`) {
      return { format: "module", shortCircuit: true, source: oldFiles.get("botScheduler.ts") };
    }
    if (url === proxyUrl) return { format: "module", shortCircuit: true, source: `
      import * as before from './bot.ts?before';
      import * as after from './bot.ts';
      const policy = (id) => id === 'after' || id?.startsWith('after-') ? after : before;
      export const getBotTurnDelay = (state, level) => policy(state.currentPlayerId).getBotTurnDelay(state, level);
      export const getBotTurnStep = (state, level, random) => policy(state.currentPlayerId).getBotTurnStep(state, level, random);
      export const getBotReactionCard = (state, bot, level) => policy(bot.id).getBotReactionCard(state, bot, level);
      export const playBotStep = (state, step, now) => policy(step.playerId).playBotStep(state, step, now);
      export const getBotReactionDelay = before.getBotReactionDelay;
    ` };
    if (url.startsWith(game) && url.endsWith("?before")) {
      const source = oldFiles.get(url.slice(game.length, -"?before".length));
      if (source !== undefined) return { format: "module", shortCircuit: true, source };
    }
    return next(url, context);
  },
});

const { getBotReactionDelay } = await import(`${game}bot.ts`);
const { createBotScheduler } = await import(`${game}botScheduler.ts?competition`);
const { createBotScheduler: createBeforeScheduler } = await import(`${game}botScheduler.ts?competition-before`);
const { createRound } = await import(`${game}createRound.ts`);
const { logDeal } = await import(`${game}matchJournal.ts`);
const { beginPlay, expireTurn } = await import(`${game}turn.ts`);
const { expireTurn: expireBefore } = await import(`${game}turn.ts?before`);
const { getCardValue } = await import(`${game}cards.ts`);
const { DEFAULT_VARIANTS } = await import(`${game}variants.ts`);
const { readHand } = await import(`${game}botKnowledge.ts`);
const { matchesDiscard, isDiscardReactionSpent } = await import(`${game}reactions.ts`);

function randomSeed(seed) {
  return () => {
    let bits = seed = (seed + 0x6d2b79f5) | 0;
    bits = Math.imul(bits ^ (bits >>> 15), bits | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
}

const keys = Object.keys(DEFAULT_VARIANTS);
const powers = ["look-own", "look-other", "blind-swap", "look-and-swap", "give-card"];
const counters = () => Object.fromEntries(powers.map((power) => [power, 0]));
const metric = () => ({ games: 0, finished: 0, wins: 0, outrightWins: 0, score: 0, turns: 0, virtualMs: 0,
  dutch: 0, dutchSuccess: 0, opens: counters(), uses: counters(), newViews: 0, duplicateViews: 0, reusedViews: 0,
  newViewsByPower: counters(), redundantViewsByPower: counters(), jackSwaps: 0, jackDoubleOwnViews: 0,
  personalSwaps: 0, favourablePersonalSwaps: 0, personalGain: 0, hostileSwaps: 0, favourableHostileSwaps: 0,
  reactionWindows: 0, reactions: 0, reactionErrors: 0, reactionPoints: 0, holds: 0, wakeUs: [] });
const stats = Object.fromEntries(["standard", "expert"].map((level) => [level,
  Object.fromEntries(["before", "after"].map((mode) => [mode, Array.from({ length: 16 }, metric)]))]));
const scoreOf = (player) => player.cards.reduce((sum, card) => sum + getCardValue(card), 0);

function observe(run, before) {
  const { state, id, totals, learned, level } = run;
  const previous = before.players.find((player) => player.id === id);
  if (state.reaction.reference !== before.reaction.reference && state.phase === "playing" && !isDiscardReactionSpent(state)) {
    const discard = state.discardPile.at(-1);
    const player = state.players.find((player) => player.id === id);
    if (discard && readHand(player, player, level === "expert").some((face) => face &&
      matchesDiscard(face.rank, discard.rank, state.variants.plusMinusOne))) totals.reactionWindows++;
  }
  for (let node = state.journal; node && node !== before.journal; node = node.previous) {
    const event = node.entry;
    if (event.playerId !== id) continue;
    if (event.kind === "turn-start") totals.turns++;
    if (event.kind === "power") {
      if (event.stage === "start") totals.opens[event.power]++;
      else totals.uses[event.power]++;
    }
    if (event.kind === "look" && before.turn?.power) {
      const { kind } = before.turn.power;
      if (kind === "look-and-swap") {
        totals.uses[kind]++;
        totals.jackDoubleOwnViews += Number(event.cards.length === 2 && event.cards.every(({ playerId }) => playerId === id));
      }
      for (const { playerId, card } of event.cards) {
        const owner = before.players.find((person) => person.id === playerId);
        const index = owner.cards.findIndex(({ id }) => id === card.id);
        if (index >= 0 && readHand(previous, owner, level === "expert")[index]) {
          totals.duplicateViews++;
          totals.redundantViewsByPower[kind]++;
        } else {
          totals.newViews++;
          totals.newViewsByPower[kind]++;
          learned.add(card.id);
        }
      }
    }
    if (event.kind === "reaction") {
      totals.reactions++;
      totals.reactionPoints += event.card.points;
      totals.reusedViews += Number(learned.delete(event.card.id));
    }
    if (event.kind === "incorrect") totals.reactionErrors++;
    if (event.kind === "replace") {
      totals.reusedViews += Number(learned.delete(event.removed.id));
      const drawn = before.turn?.drawnCard;
      if (drawn && (drawn.rank === "8" || drawn.rank === "9" || drawn.rank === "10" || drawn.rank === "J" || drawn.rank === "JOKER")) totals.holds++;
    }
    if (event.kind === "swap") {
      const [first, second] = event.cards;
      totals.reusedViews += Number(learned.delete(first.card.id)) + Number(learned.delete(second.card.id));
      if (before.turn?.power?.kind === "look-and-swap") {
        totals.uses["look-and-swap"]--;
        totals.jackSwaps++;
      }
      if (first.playerId === id || second.playerId === id) {
        const delta = (first.card.points - second.card.points) * (first.playerId === id ? 1 : -1);
        totals.personalSwaps++;
        totals.personalGain += delta;
        totals.favourablePersonalSwaps += Number(delta > 0);
      } else if (first.playerId !== second.playerId) {
        totals.hostileSwaps++;
        const leader = before.players.filter((player) => player.id !== id).sort((a, b) => scoreOf(a) - scoreOf(b))[0];
        const [target, donor] = first.playerId === leader.id ? [first, second] : [second, first];
        const improvement = donor.card.points - target.card.points;
        totals.favourableHostileSwaps += Number(target.playerId === leader.id && improvement > 0 &&
          scoreOf(before.players.find((player) => player.id === donor.playerId)) - improvement >= scoreOf(leader));
      }
    }
  }
}

function start(level, mode, mask, index, totals, wholeTable) {
  const id = mode === "after" ? "after" : "focal-before";
  const prefix = wholeTable === "after" ? "after" : "before";
  const seats = Array.from({ length: 5 }, (_, seat) => ({ id: seat === (index + mask) % 5 ? id : `${prefix}-${seat}`,
    pseudo: `Bot ${seat + 1}`, isBot: true, totalScore: 0 }));
  const seed = Math.imul(index + 11, 0x516493b7) ^ Math.imul(mask + 1, 0x304a5);
  const random = randomSeed(seed);
  const variants = Object.fromEntries(keys.map((key, bit) => [key, Boolean(mask & (1 << bit))]));
  const state = beginPlay(logDeal(createRound(seats, variants, null, 1, random), 0), 0, random);
  const baselineScheduler = wholeTable === "before";
  const createScheduler = baselineScheduler ? createBeforeScheduler : createBotScheduler;
  return { id, level, baselineScheduler, totals, state, time: 0, steps: 0, learned: new Set(), recycle: randomSeed(seed ^ 0x93af515a),
    scheduler: createScheduler((_, difficulty) => getBotReactionDelay(difficulty, random), random) };
}

function advance(run) {
  const before = run.state;
  Math.random = run.recycle;
  const expire = run.baselineScheduler ? expireBefore : expireTurn;
  const started = performance.now();
  const timer = run.scheduler.plan(before, run.time, run.level);
  if (timer && timer.at < before.turn.deadline) {
    run.time = Math.max(run.time, timer.at);
    run.state = timer.take()?.(before, run.time) ?? before;
  } else {
    run.time = Math.max(run.time, before.turn.deadline);
    run.state = expire(before, before.turn.number, run.time);
  }
  run.totals.wakeUs.push((performance.now() - started) * 1000);
  run.steps++;
  observe(run, before);
}

function finish({ state, totals, id, time }) {
  totals.games++;
  if (state.phase !== "results") return;
  totals.finished++;
  totals.virtualMs += time;
  totals.score += state.players.find((player) => player.id === id).roundScore;
  const result = state.result;
  if (result.winnerIds.includes(id)) {
    totals.wins += 1 / result.winnerIds.length;
    totals.outrightWins += Number(result.winnerIds.length === 1);
  }
  if (result.dutchAnnouncerId === id) {
    totals.dutch++;
    totals.dutchSuccess += Number(!result.dutchPenalty);
  }
}

function percentile(values, position) {
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) * position)];
}

async function batch(level, mode, index, wholeTable = false) {
  let active = Array.from({ length: 16 }, (_, mask) => start(level, mode, mask, index,
    wholeTable ? metric() : stats[level][mode][mask], wholeTable));
  let wakes = 0;
  let completed = 0;
  const times = [];
  while (active.length) {
    for (const run of active) advance(run);
    wakes += active.length;
    for (const run of active) {
      if (run.state.phase === "playing" && run.steps < 4_000 && run.state.turn.number < 300) continue;
      finish(run);
      completed += Number(run.state.phase === "results");
      if (wholeTable) times.push(...run.totals.wakeUs);
    }
    active = active.filter((run) => run.state.phase === "playing" && run.steps < 4_000 && run.state.turn.number < 300);
    if (wakes % 128 < active.length) await setImmediate();
  }
  return { wakes, completed, times };
}

const memory = () => Object.fromEntries(Object.entries(process.memoryUsage()).filter(([key]) => key === "rss" || key === "heapUsed")
  .map(([key, bytes]) => [key, bytes / 1024 ** 2]));
const load = {};
for (const mode of ["before", "after"]) {
  await batch("expert", mode, 20_001, mode);
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const initial = memory();
  const started = performance.now();
  const cpu = process.cpuUsage();
  let wakes = 0;
  let completed = 0;
  const times = [];
  const peak = { ...initial };
  const runs = 12;
  for (let index = 0; index < runs; index++) {
    const batchResult = await batch("expert", mode, index, mode);
    wakes += batchResult.wakes;
    completed += batchResult.completed;
    times.push(...batchResult.times);
    const snapshot = memory();
    for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], snapshot[key]);
  }
  const usage = process.cpuUsage(cpu);
  lag.disable();
  load[mode] = { tables: 16, games: runs * 16, completed, wakes, wallMs: performance.now() - started,
    cpuMs: (usage.user + usage.system) / 1000, wakeP95Us: percentile(times, 0.95), wakeP99Us: percentile(times, 0.99),
    eventLoopP99Ms: lag.percentile(99) / 1e6, initialMiB: initial, peakMiB: peak };
}
for (const level of ["standard", "expert"]) {
  for (let index = 0; index < samples; index++) {
    for (const mode of index % 2 ? ["after", "before"] : ["before", "after"]) await batch(level, mode, index);
  }
}

const results = Object.fromEntries(Object.entries(stats).map(([level, modes]) => [level,
  Object.fromEntries(Object.entries(modes).map(([mode, variants]) => [mode, variants.map(({ wakeUs, ...data }, mask) =>
    ({ mask, ...data, wakeP95Us: percentile(wakeUs, 0.95) }))]))]));
console.log(JSON.stringify({ revision, seats: 5, samplesPerCombination: samples, variantBitOrder: keys,
  competitionUsesCurrentScheduler: true, load, results }, null, 2));
