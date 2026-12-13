const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { openDatabase } = require("./database");
const { createMatchStore, matchId } = require("./matchStore");
const { retireBotAccounts } = require("./retireBotAccounts");

const seat = (name, isBot = false) => ({ id: randomUUID(), accountId: randomUUID(), pseudo: name, isBot });

async function insertAccount(db, player, rating, legacyBot = false) {
  await db.query("INSERT INTO accounts (id, handle, display_name, password_hash, is_demo_bot, registered_at) VALUES ($1,$2,$2,'test',$3,NULL)",
    [player.accountId, player.pseudo, legacyBot]);
  await db.query("INSERT INTO player_stats (account_id, rn) VALUES ($1,$2)", [player.accountId, rating]);
}

test("la migration conserve les adversaires, les bilans et tout le RN historique des humains", async (t) => {
  const db = await openDatabase({ local: "memory://", url: "" });
  t.after(() => db.close());
  await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
  const player = seat("Alice");
  const bot = seat("NomPermanent", true);
  const id = matchId({ id: randomUUID(), gameNumber: 1 });
  const now = Date.now();
  await insertAccount(db, player, 52.75);
  await insertAccount(db, bot, 47.25, true);
  const oldPlayers = [
    { id: bot.id, accountId: bot.accountId, name: "Kiki", rank: 1, total: 0 },
    { id: player.id, accountId: player.accountId, name: player.pseudo, rank: 2, total: 8 },
  ];
  const report = { status: "finished", partial: false, rounds: 1, players: oldPlayers, awards: {}, table: { players: oldPlayers } };
  await db.query("INSERT INTO matches (id, started_at, ended_at, checkpoint_at, report) VALUES ($1,$2,$3,$3,$4)", [id, now - 60_000, now, report]);
  for (const entry of oldPlayers) {
    await db.query("INSERT INTO match_seats (match_id, seat_id, account_id, name, starting) VALUES ($1,$2,$3,$4,true)",
      [id, entry.id, entry.accountId, entry.name]);
  }
  await db.query("INSERT INTO rated_rounds (match_id, number, scores, display_names) VALUES ($1,1,$2,$3)", [id,
    JSON.stringify(oldPlayers.map(({ id: seatId, total }) => ({ id: seatId, score: total, left: false }))), { [bot.id]: "Kiki" }]);
  await db.query("INSERT INTO round_rating_entries VALUES ($1,1,$2,$3,50,52.75,8), ($1,1,$2,$4,50,47.25,0)", [id, now, player.accountId, bot.accountId]);
  await db.query("INSERT INTO account_matches (account_id, match_id, ended_at, status, opponents) VALUES ($1,$2,$3,'finished',$4)",
    [player.accountId, id, now, JSON.stringify([{ id: bot.accountId, outcome: -1 }])]);
  await db.query("INSERT INTO reward_totals (account_id, category, total) VALUES ($1,'rounds',5), ($2,'rounds',40)", [player.accountId, bot.accountId]);
  await db.query("INSERT INTO tournament_reward_totals VALUES ($1, 'rounds', 3)", [player.accountId]);
  const expectedHumanStats = (await db.query("SELECT * FROM player_stats WHERE account_id = $1", [player.accountId])).rows;
  assert.deepEqual(await retireBotAccounts(db), { accounts: 1, archives: 1 });
  assert.equal(await retireBotAccounts(db), null);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM accounts WHERE is_demo_bot")).rows[0].total, 0);
  assert.deepEqual((await db.query("SELECT * FROM player_stats")).rows, expectedHumanStats);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM reward_totals")).rows[0].total, 1);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM tournament_reward_totals")).rows[0].total, 1);
  const store = createMatchStore(db);
  assert.deepEqual(await store.getRatingMovements([id]), [{ accountId: player.accountId, name: player.pseudo, delta: 2.75 }]);
  assert.equal(await store.getProfile(bot.accountId), null);
  const archived = await store.getMatch(id, player.accountId);
  const archivedBot = { id: bot.id, name: "Kiki", rank: 1, total: 0, botAlias: true };
  assert.deepEqual(archived.players, [archivedBot, oldPlayers[1]]);
  assert.deepEqual(archived.table.players, archived.players);
  const profile = await store.getProfile(player.accountId);
  assert.deepEqual(profile.ratings, [{ rating: 52.75, date: now }]);
  assert.deepEqual(profile.encounters[0].opponents, [{ id: bot.id, name: "Kiki", outcome: -1 }]);
  assert.deepEqual(profile.rivals[0], { id: bot.id, name: "Kiki", played: 1, wins: 0, losses: 1, rating: null, ratingAt: null });
  assert.deepEqual(await store.getRoundTotals(now + 1), { rounds24h: 1, roundsTotal: 1 });
  await assert.rejects(() => insertAccount(db, bot, 50, true), { code: "23514" });
});

test("les bots gardent leur rang et leurs adversaires, seuls les humains échangent du RN", async (t) => {
  const db = await openDatabase({ local: "memory://", url: "" });
  t.after(() => db.close());
  const players = [seat("Bot vainqueur", true), seat("Alice"), seat("Bob"), seat("Bot dernier", true)];
  for (const human of players.filter(({ isBot }) => !isBot)) await insertAccount(db, human, 50);
  const store = createMatchStore(db);
  const hub = { id: randomUUID(), gameNumber: 1, players };
  const start = Date.now() - 70_000;
  const id = matchId(hub);
  await store.register(hub, start);
  const scores = players.map(({ id: seatId }, score) => ({ id: seatId, base: score, score, left: false }));
  const { results } = await store.recordRounds(id, [{ number: 1, scores, announcer: null, emptyHand: null }], Date.now());
  assert.deepEqual(new Map(results[0].changes.map(({ id, after }) => [id, after])), new Map([[players[1].id, 52], [players[2].id, 48]]));
  assert.equal((await db.query("SELECT count(*)::int AS total FROM accounts")).rows[0].total, 2);
  await store.finish(id, "finished", { rounds: 1, awards: {}, players: players.map(({ id }, index) =>
    ({ id, rank: index + 1, total: index, rounds: 1, wins: index === 0 ? 1 : 0 })) });
  const result = await store.getMatch(id, players[1].accountId);
  assert.deepEqual(result.players.map(({ name, rank, botAlias }) => [name, rank, !!botAlias]),
    players.map(({ pseudo, isBot }, index) => [pseudo, index + 1, isBot]));
  const profile = await store.getProfile(players[1].accountId);
  assert.equal(profile.rounds, 1);
  assert.equal(profile.victories, 0);
  assert.equal(profile.encounters[0].opponents.find(({ id }) => id === players[0].id).outcome, -1);
  assert.equal(profile.rivals.find(({ id }) => id === players[0].id).rating, null);
  assert.equal((await store.listPlayers("")).players.length, 2);
  const onlyBots = { id: randomUUID(), gameNumber: 1, players: [players[0], players[3]] };
  await store.register(onlyBots, start);
  const onlyBotScores = scores.filter(({ id }) => onlyBots.players.some((player) => player.id === id));
  const botGame = await store.recordRounds(matchId(onlyBots), [{ number: 1, scores: onlyBotScores, announcer: null, emptyHand: null }], Date.now());
  assert.equal(botGame.results[0].changes.length, 0);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM round_rating_entries")).rows[0].total, 2);
});
