const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { mkdtemp, rm } = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { openDatabase } = require("./database");
const { createMatchStore, matchId } = require("./matchStore");

test("l’import hors ligne conserve l’historique, refuse un autre compte et ne crédite aucun RN", async (t) => {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  const store = createMatchStore(db);
  const account = { id: randomUUID(), name: "AliceLocale" };
  await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, 'test')", [account.id, account.name]);
  await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [account.id]);
  const now = Date.now();
  const players = [{ id: randomUUID(), pseudo: account.name }, { id: randomUUID(), pseudo: "Bot local", isBot: true }];
  const scores = players.map(({ id }, index) => ({ id, base: 21 + index, score: 21 + index, left: false }));
  const report = { rounds: 2, awards: {}, players: scores.toReversed().map(({ id }) => ({
    id, rounds: 2, wins: 0, scoreSum: 99, bestScore: 99, rank: 1, total: 99,
  })) };
  const rounds = [1, 2].map((number) => ({ number, announcer: null, emptyHand: null, scores }));
  const result = { id: `${randomUUID()}:1`, ownerId: account.id, startedAt: now - 60_000, endedAt: now,
    status: "finished", players, report, rounds };
  assert.equal(await store.importOffline({ id: randomUUID(), name: "Intrus" }, result, now), false);
  assert.equal(await store.importOffline(account, { ...result, rounds: [{ ...rounds[0], scores: [scores[0]] }, rounds[1]] }, now), false);
  assert.equal(await store.getMatch(result.id, account.id), undefined);
  assert.equal(await store.importOffline(account, result, now), true);
  assert.equal(await store.importOffline(account, result, now), true);
  const stats = await store.getProfile(account.id);
  assert.equal(stats.rating, 50);
  assert.equal(stats.rounds, 2);
  assert.equal(stats.matches, 1);
  const match = await store.getMatch(result.id, account.id);
  const standings = (players) => players.map(({ name, scoreSum, total, rank }) => [name, scoreSum, total, rank]);
  assert.deepEqual(standings(match.players), [["Bot local", 44, 44, 2], [account.name, 42, 42, 1]]);
  assert.deepEqual(standings((await store.getTableSummary(match)).players), standings(match.players));
  assert.deepEqual((await store.listMatches(account.id)).matches.map(({ id }) => id), [result.id]);
  assert.deepEqual(await store.getRatingMovements([result.id]), []);
});

test("un bilan serveur conserve les totaux distincts des points marqués même sans rang officiel", async (t) => {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  const store = createMatchStore(db);
  const host = { id: randomUUID(), pseudo: "Hôte", token: "h".repeat(43) };
  const bot = { id: randomUUID(), pseudo: "Botanic", isBot: true };
  const hub = { id: randomUUID(), gameNumber: 1, players: [host, bot] };
  await store.register(hub, 1_000);
  const id = matchId(hub);
  assert.equal(await store.finish(id, "interrupted", { rounds: 2, players: [
    { id: host.id, rounds: 2, scoreSum: 25, total: 25 },
    { id: bot.id, rounds: 1, scoreSum: 5, total: 13 },
  ] }, 2_000), true);
  const match = await store.getMatch(id, null, host.token);
  const summary = await store.getTableSummary(match);
  for (const archived of [match, summary]) {
    assert.deepEqual(archived.players.map(({ name, scoreSum, total, rank }) => [name, scoreSum, total, rank]), [
      ["Hôte", 25, 25, undefined], ["Botanic", 5, 13, undefined],
    ]);
  }
});

test("les compteurs publics dédupliquent les manches et couvrent les bilans historiques, les invités et les parties en cours", async (t) => {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  const store = createMatchStore(db);
  const now = 2_000_000_000;
  const cutoff = now - 86_400_000;
  const alice = { id: randomUUID(), accountId: randomUUID(), pseudo: "AliceTotal" };
  const bot = { id: randomUUID(), accountId: randomUUID(), pseudo: "BotTotal" };
  const guest = { id: randomUUID(), pseudo: "GuestTotal" };
  for (const [player, isBot] of [[alice, false], [bot, true]]) {
    await db.query("INSERT INTO accounts (id, handle, display_name, password_hash, is_demo_bot) VALUES ($1, $2, $2, 'test', $3)",
      [player.accountId, player.pseudo, isBot]);
  }
  assert.deepEqual(await store.getRoundTotals(now), { rounds24h: 0, roundsTotal: 0 });

  const fixtures = [
    { players: [alice, guest], dates: [cutoff, now - 5, null], rounds: 4, endedAt: now - 1 },
    { players: [guest], dates: [], rounds: 2, endedAt: cutoff - 2 },
    { players: [alice, bot], dates: [now - 3], rounds: 0, endedAt: null },
    { players: [bot], dates: [now - 2], rounds: 19, endedAt: now - 1 },
    { players: [alice], dates: [], rounds: 0, endedAt: now - 1 },
  ];
  for (const { players, dates, rounds, endedAt } of fixtures) {
    const hub = { id: randomUUID(), gameNumber: 1, players };
    const id = matchId(hub);
    await store.register(hub, cutoff - 10);
    if (endedAt !== null) await db.query("UPDATE matches SET ended_at = $2, report = $3 WHERE id = $1", [id, endedAt, { rounds }]);
    for (const [index, at] of dates.entries()) {
      await db.query("INSERT INTO rated_rounds (match_id, number, scores, recorded_at) VALUES ($1, $2, '[]', $3)", [id, index + 1, at]);
    }
  }
  assert.deepEqual(await store.getRoundTotals(now), { rounds24h: 4, roundsTotal: 7 });
});

test("les bilans sont durables, réservés aux participants et appliqués une seule fois par compte", async (t) => {
  const scratch = resolve(tmpdir());
  const directory = await mkdtemp(join(scratch, "ficodutch-test-"));
  let db = await openDatabase({ local: directory });
  t.after(async () => {
    await db.close();
    if (dirname(resolve(directory)) === scratch) await rm(directory, { recursive: true, force: true });
  });
  const players = ["Alice", "Bobby"].map((pseudo) => ({ id: randomUUID(), accountId: randomUUID(), pseudo }));
  for (const { accountId, pseudo } of players) {
    await db.query("INSERT INTO accounts VALUES ($1, $2, $2, 'test')", [accountId, pseudo]);
    await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [accountId]);
  }
  let store = createMatchStore(db);
  const hub = { id: randomUUID(), gameNumber: 1, players };
  const id = matchId(hub);
  const historical = [{ engine: "expert", label: "Bot expert", game: 1, round: 1 }];
  await store.register(hub, Date.now() - 60_000, historical);
  assert.equal(await store.hasSeat(id, players[1].accountId), true);
  const reactionDate = Date.now() - 3_000;
  const stats = {
    rounds: 1,
    players: players.map(({ id: seat }, index) => ({
      id: seat, name: "Ignored", rounds: 1, wins: index === 0 ? 1 : 0, scoreSum: 41 + index, bestScore: 41 + index,
      rank: index + 1, total: 41 + index, eligible: true, reactions: 4,
      reactionTimings: (index === 0 ? [470, 800] : [310, 700]).map((durationMs) => ({ durationMs, date: reactionDate })),
    })),
    awards: { roisNoirs: [{ players: [players[0].id], value: 1 }],
      pire: [{ players: [players[0].id], value: 13,
        exchange: { opponentId: players[1].id, given: "clubs-K", received: "hearts-K" } }] },
  };
  const firstResult = { number: 1, announcer: null, emptyHand: null,
    scores: players.map(({ id: seat }, index) => ({ id: seat, base: 41 + index, score: 41 + index, left: false })) };
  assert.equal((await store.recordRounds(id, [firstResult])).through, 1);
  assert.equal((await store.getProfile(players[0].accountId)).rating, 52);
  assert.deepEqual(await store.recordRounds(id, [firstResult]), { through: 1, results: [], rewards: { updated: [], unlocked: [] } });
  assert.equal(await store.finish(id, "finished", stats), true);
  assert.equal(await store.finish(id, "interrupted", null), true);
  const read = await store.getMatch(id, players[0].accountId);
  assert.equal(read.status, "finished");
  assert.deepEqual(read.botDifficulties, historical);
  assert.equal(read.players[0].name, "Alice");
  assert.equal(read.players[0].reactionTimings, undefined);
  assert.deepEqual(read.awards.pire, stats.awards.pire);
  assert.deepEqual(read, await store.getMatch(id, players[1].accountId));
  assert.equal(await store.getMatch(id, randomUUID()), undefined);
  let profile = await store.getProfile(players[0].accountId);
  assert.equal(profile.rating, 52);
  assert.equal(profile.finished, 1);
  assert.deepEqual(profile.fastestReaction, { durationMs: 470, date: reactionDate, dateIsMatchEnd: false, topPercent: 100 });
  assert.equal((await store.getProfile(players[1].accountId)).fastestReaction.topPercent, 50);
  assert.equal(profile.rivals[0].wins, 1);
  assert.equal(profile.encounters[0].opponents[0].name, "Bobby");
  assert.equal(profile.encounters[0].opponents[0].outcome, 1);
  await db.query("UPDATE accounts SET display_name = 'Alice22' WHERE id = $1", [players[0].accountId]);
  await db.close();
  db = await openDatabase({ local: directory });
  store = createMatchStore(db);
  const second = matchId({ ...hub, gameNumber: 2 });
  const current = [{ engine: "standard-v2", label: "Bot standard", game: 2, round: 1 }];
  await store.register({ ...hub, gameNumber: 2 }, Date.now(), current);
  const legacy = { ...stats, players: stats.players.map(({ reactionTimings: _timings, ...player }) => player),
    awards: { ...stats.awards, luckyLuke: [{ players: [players[0].id], value: 250 }] } };
  const table = { ...legacy, rounds: 2, awards: { shuriken: [{ players: [players[0].id], value: 8 }] } };
  assert.equal(await store.checkpoint(second, 18, legacy, table, current), true);
  assert.equal(await store.checkpoint(second, 15, { ...legacy, rounds: 0 }), true);
  await store.finish(second, "interrupted", null);
  const recovered = await store.getMatch(second, players[0].accountId);
  assert.equal(recovered.partial, true);
  assert.deepEqual(recovered.botDifficulties, current);
  assert.equal(recovered.rounds, 1);
  assert.ok(recovered.players.every(({ rank }) => rank === undefined));
  assert.deepEqual(recovered.awards, { luckyLuke: legacy.awards.luckyLuke });
  profile = await store.getProfile(players[0].accountId);
  assert.equal(profile.name, "Alice22");
  assert.equal(profile.rating, 52);
  assert.deepEqual(profile.ratings.map(({ rating }) => rating), [52]);
  assert.equal(profile.finished, 1);
  assert.equal(profile.interrupted, 1);
  assert.equal(profile.reactions, 8);
  assert.deepEqual(profile.fastestReaction, { durationMs: 250, date: recovered.endedAt, dateIsMatchEnd: true, topPercent: 50 });
  assert.equal(profile.victories, 1);
  assert.equal((await store.listMatches(players[0].accountId)).matches.length, 2);
  const summary = await store.getTableSummary(recovered);
  assert.equal(summary.status, "interrupted");
  assert.equal(summary.rounds, 2);
  assert.deepEqual(summary.botDifficulties, [...historical, ...current]);
  assert.equal(summary.awards.shuriken[0].value, 8);
  assert.equal(summary.players[0].rank, 1);
  assert.deepEqual(summary.ratingMovements.map(({ name, delta }) => [name, delta]), [["Alice22", 2], ["Bobby", -2]]);
  assert.deepEqual(await store.getRatingMovements([second]), []);
  assert.equal(await store.getMatch(second, randomUUID()), undefined);
  assert.deepEqual((await store.listPlayers("alice")).players.map(({ name }) => name), ["Alice22"]);
  const ranking = (await store.listPlayers("")).players;
  assert.deepEqual(ranking.map(({ name, rating }) => [name, rating]), [["Alice22", 52], ["Bobby", 48]]);
  assert.deepEqual((await store.listPlayers("", ranking[0])).players, [ranking[1]]);

  const bot = { id: randomUUID(), accountId: randomUUID(), pseudo: "BotChrono", isBot: true };
  const botHub = { id: randomUUID(), gameNumber: 1, players: [bot] };
  const botDate = Date.now();
  await store.register(botHub, botDate - 5_000);
  await store.finish(matchId(botHub), "interrupted", {
    rounds: 0,
    players: [{ id: bot.id, reactions: 2, reactionTimings: [200, 240].map((durationMs) => ({ durationMs, date: botDate })) }],
    awards: { luckyLuke: [{ players: [bot.id], value: 200 }] },
  }, botDate + 1_000);
  assert.equal(await store.getProfile(bot.accountId), null);
  assert.equal((await store.getProfile(players[0].accountId)).fastestReaction.topPercent, 50);
  await db.query("DELETE FROM reaction_timings WHERE match_id = $1", [second]);
  const schema = readFileSync(join(__dirname, "schema.sql"), "utf8");
  await db.migrate(schema);
  await db.migrate(schema);
  assert.deepEqual((await db.query("SELECT * FROM reaction_timings WHERE match_id = $1", [matchId(botHub)])).rows, []);
});

test("un ancien bilan reconstitue le score des participants absents de la dernière partie", async (t) => {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  const store = createMatchStore(db);
  const [host, departed, newcomer] = ["Hôte", "Parti", "Arrivé"].map((pseudo, index) =>
    ({ id: randomUUID(), pseudo, token: String(index).repeat(43) }));
  const first = { id: randomUUID(), gameNumber: 1, players: [host, departed] };
  const second = { ...first, gameNumber: 2, players: [host, newcomer] };
  await store.register(first, 1_000);
  await store.finish(matchId(first), "finished", { rounds: 1, players: [
    { id: host.id, rounds: 1, wins: 1, scoreSum: 9, rank: 1, total: 9 },
    { id: departed.id, rounds: 1, wins: 0, scoreSum: 18, rank: 2, total: 18 },
  ] }, 2_000);
  await store.register(second, 3_000);
  await store.finish(matchId(second), "finished", { rounds: 1, players: [
    { id: host.id, rounds: 1, wins: 0, scoreSum: 15, rank: 2, total: 15 },
    { id: newcomer.id, rounds: 1, wins: 1, scoreSum: 7, rank: 1, total: 7 },
  ] }, 4_000);
  const match = await store.getMatch(matchId(second), null, host.token);
  const summary = await store.getTableSummary(match);
  assert.equal(summary.scopeIncomplete, true);
  assert.deepEqual(summary.players.map(({ name, rounds, wins, scoreSum, rank }) => [name, rounds, wins, scoreSum, rank]), [
    ["Hôte", 2, 1, 24, 2], ["Arrivé", 1, 1, 7, 1], ["Parti", 1, 0, 18, undefined],
  ]);
});
