import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const game = new URL("../src/game/", import.meta.url).href;
const revision = process.argv[2] ?? "7a56898";
const samples = Number(process.argv[3] ?? 96);
if (!Number.isSafeInteger(samples) || samples < 1) throw new Error("Indiquer un nombre positif de graines.");
const old = new Map(["bot.ts", "botScheduler.ts", "botBlindSwap.ts"].map((file) => [file,
  stripTypeScriptTypes(execFileSync("git", ["show", `${revision}:client/src/game/${file}`], { cwd: root, encoding: "utf8" }))]));
registerHooks({
  resolve(spec, context, next) {
    const result = next(spec, context);
    return context.parentURL?.endsWith("?before") && result.url.startsWith(game) && old.has(result.url.slice(game.length))
      ? { ...result, url: `${result.url}?before` } : result;
  },
  load(url, context, next) {
    const source = url.startsWith(game) && url.endsWith("?before") && old.get(url.slice(game.length, -7));
    return source ? { source, format: "module", shortCircuit: true } : next(url, context);
  },
});

const current = await import(`${game}botScheduler.ts`);
const previous = await import(`${game}botScheduler.ts?before`);
const { getBotReactionDelay } = await import(`${game}bot.ts`);
const { createRound } = await import(`${game}createRound.ts`);
const { logDeal, matchEntries } = await import(`${game}matchJournal.ts`);
const { beginPlay, expireTurn } = await import(`${game}turn.ts`);
const { DEFAULT_VARIANTS } = await import(`${game}variants.ts`);
const variants = Object.keys(DEFAULT_VARIANTS);
const levels = ["beginner", "easy", "standard-v2", "standard", "expert"];

function seeded(seed) {
  return () => {
    let bits = seed = (seed + 0x6d2b79f5) | 0;
    bits = Math.imul(bits ^ (bits >>> 15), bits | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
}

const empty = () => ({ seats: 0, wins: 0, score: 0, rank: 0, dutch: 0, dutchWon: 0,
  reactions: 0, penalties: 0, positiveSwaps: 0, powers: {}, remainingCards: 0, decisions: 0, decisionUs: 0 });
function start(ids, mask, index, mode) {
  const seed = Math.imul(index + 11, 0x516493b7) ^ Math.imul(mask + 1, 0x304a5) ^ ids.length;
  const random = seeded(seed);
  const seats = ids.map((_, seat) => ({ id: `seat-${seat}`, pseudo: `Bot ${seat + 1}`, isBot: true, totalScore: 0 }));
  const bySeat = new Map(seats.map(({ id }, index) => [id, ids[(index + indexOffset(ids, mask)) % ids.length]]));
  const levelFor = (id) => bySeat.get(id) ?? ids[0];
  const active = Object.fromEntries(variants.map((key, bit) => [key, Boolean(mask & (1 << bit))]));
  const { createBotScheduler } = mode === "before" ? previous : current;
  return { state: beginPlay(logDeal(createRound(seats, active, null, 1, random), 0), 0, random), time: 0, steps: 0, bySeat,
    difficulty: ids.every((id) => id === ids[0]) ? ids[0] : levelFor, levelFor, decisionTimes: {}, recycle: seeded(seed ^ 0x93af515a),
    clock: createBotScheduler((_, level) => getBotReactionDelay(level, random), random) };
}

function indexOffset(ids, mask) { return mask % ids.length; }

function step(run) {
  const { state, clock, difficulty } = run;
  Math.random = run.recycle;
  const started = performance.now();
  const event = clock.plan(state, run.time, difficulty);
  if (event && event.at < state.turn.deadline) {
    run.time = Math.max(run.time, event.at);
    run.state = event.take()?.(state, run.time) ?? state;
  } else {
    run.time = Math.max(run.time, state.turn.deadline);
    run.state = expireTurn(state, state.turn.number, run.time);
  }
  const level = run.levelFor(state.currentPlayerId);
  (run.decisionTimes[level] ??= []).push((performance.now() - started) * 1_000);
  run.steps++;
}

const playing = (run) => run.state.phase === "playing" && run.steps < 4_000 && run.state.turn.number < 300;
function complete(run, totals, hash) {
  if (run.state.phase !== "results") return 0;
  const journal = matchEntries(run.state.journal);
  if (hash) for (const entry of journal) hash.update(JSON.stringify(entry, (key, value) => key === "recordedAt" ? undefined : value));
  const { result, players } = run.state;
  for (const player of players) {
    const stat = totals[run.levelFor(player.id)] ??= empty();
    const rank = players.filter((other) => other.roundScore < player.roundScore || (player.roundScore === 0 && other.roundScore === 0 &&
      other.cards.length < player.cards.length)).length;
    stat.seats++;
    stat.score += player.roundScore;
    stat.rank += rank + 1;
    stat.remainingCards += player.cards.length;
    if (result.winnerIds.includes(player.id)) stat.wins += 1 / result.winnerIds.length;
    if (result.dutchAnnouncerId === player.id) {
      stat.dutch++;
      stat.dutchWon += Number(!result.dutchPenalty);
    }
  }
  for (const [level, times] of Object.entries(run.decisionTimes)) {
    totals[level].decisions += times.length;
    totals[level].decisionUs += times.reduce((sum, time) => sum + time, 0);
  }
  for (const event of journal) {
    const stat = totals[run.bySeat.get(event.playerId)];
    if (!stat) continue;
    if (event.kind === "reaction") stat.reactions++;
    if (event.kind === "penalty") stat.penalties++;
    if (event.kind === "power") {
      const count = stat.powers[event.power] ??= { start: 0, execute: 0 };
      count[event.stage]++;
    }
    if (event.kind === "swap") {
      const [a, b] = event.cards;
      if (a.playerId === event.playerId && a.card.points > b.card.points || b.playerId === event.playerId && b.card.points > a.card.points) stat.positiveSwaps++;
    }
  }
  return 1;
}

async function series(seats, count, mode = "after", hash = null) {
  const groups = variants.length ** 2;
  let rounds = 0;
  const timings = [];
  const results = Array.from({ length: groups }, () => ({}));
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const from = performance.now();
  const cpu = process.cpuUsage();
  let peakRss = process.memoryUsage.rss();
  let peakHeap = process.memoryUsage().heapUsed;
  for (let index = 0; index < count; index++) {
    const rotated = seats.map((_, seat) => seats[(seat + index) % seats.length]);
    const tables = Array.from({ length: groups }, (_, mask) => start(rotated, mask, index, mode));
    let active = tables;
    let cycles = 0;
    while (active.length) {
      for (const run of active) step(run);
      active = active.filter(playing);
      if (++cycles % 24 === 0) await setImmediate();
    }
    for (const [mask, run] of tables.entries()) {
      rounds += complete(run, results[mask], hash);
      for (const times of Object.values(run.decisionTimes)) timings.push(...times);
    }
    const { rss, heapUsed } = process.memoryUsage();
    peakRss = Math.max(peakRss, rss);
    peakHeap = Math.max(peakHeap, heapUsed);
  }
  const used = process.cpuUsage(cpu);
  lag.disable();
  timings.sort((a, b) => a - b);
  return { rounds, attempts: count * groups, cpuMs: (used.user + used.system) / 1_000, wallMs: performance.now() - from,
    p95Us: timings[Math.floor((timings.length - 1) * 0.95)], p99LoopMs: lag.percentile(99) / 1e6,
    peakRssMiB: peakRss / 1024 ** 2, peakHeapMiB: peakHeap / 1024 ** 2, concurrentTables: groups,
    digest: hash?.digest("hex"), results };
}

const parity = {};
for (const level of levels.filter((level) => level !== "standard-v2")) {
  const seats = Array(5).fill(level);
  parity[level] = {};
  for (const mode of ["before", "after"]) parity[level][mode] = await series(seats, Math.min(24, samples), mode, createHash("sha256"));
}
const comparison = {};
for (const [index, level] of levels.slice(0, -1).entries()) {
  const next = levels[index + 1];
  comparison[`${level}:${next}`] = await series([level, next], samples);
  comparison[`${level}:${next}:4`] = await series([level, next, level, next], Math.ceil(samples / 2));
}
comparison.all = await series(levels, samples);
comparison.six = await series([...levels, "standard-v2"], Math.ceil(samples / 2));
const standardLoad = await series(Array(5).fill("standard-v2"), 24);
console.log(JSON.stringify({ revision, samples, variants, parity, comparison, standardLoad }, null, 2));
