const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { themes } = require("../shared/botThemes.json");
const { resolveBotNames } = require("./botNames");
const { openDatabase } = require("./database");
const { createMatchStore, matchId } = require("./matchStore");

const human = (pseudo) => ({ pseudo });
const bot = () => ({ id: "bot-id", botIndex: 0, isBot: true, canonicalName: "Bot 1" });

test("le bot suffixé garde son nom jusqu’à l’arrivée d’un nouveau conflit", () => {
  const player = bot();
  const hub = { theme: "ghibli", players: [human("totoro"), player] };
  resolveBotNames(hub);
  assert.equal(player.pseudo, "TotoroBot");
  hub.players.shift();
  resolveBotNames(hub);
  assert.equal(player.pseudo, "TotoroBot");
  hub.players.unshift(human("Totoro"), human("TotoroBot"));
  resolveBotNames(hub);
  assert.equal(player.pseudo, "Kiki");
  assert.equal(player.id, "bot-id");
});

test("un thème saturé utilise le premier suffixe numérique libre", () => {
  const player = bot();
  const hub = { theme: "ghibli", players: [...themes.ghibli, "TotoroBot", "TotoroBot2"].map(human).concat(player) };
  resolveBotNames(hub);
  assert.equal(player.pseudo, "TotoroBot3");
});

test("les bilans conservent le nom attribué au bot lors de chaque manche", async (t) => {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  const store = createMatchStore(db);
  const humanSeat = { id: randomUUID(), accountId: randomUUID(), pseudo: "Totoro" };
  const botSeat = { ...bot(), id: randomUUID(), pseudo: "TotoroBot" };
  await db.query("INSERT INTO accounts (id, handle, display_name, password_hash, registered_at) VALUES ($1, $2, $2, '', NULL)",
    [humanSeat.accountId, humanSeat.pseudo]);
  await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [humanSeat.accountId]);
  const hub = { id: randomUUID(), gameNumber: 1, players: [humanSeat, botSeat] };
  const start = Date.now() - 90_000;
  const id = matchId(hub);
  await store.register(hub, start);
  const starts = new Map([[1, start], [2, start + 35_000]]);
  const names = new Map([[1, { [botSeat.id]: "TotoroBot" }], [2, { [botSeat.id]: "Kiki" }]]);
  const scores = [humanSeat, botSeat].map(({ id: seatId }, index) => ({ id: seatId, base: index, score: index, left: false }));
  const rounds = [1, 2].map((number) => ({ number, scores, announcer: null, emptyHand: null }));
  const recorded = await store.recordRounds(id, rounds, Date.now(), starts, names);
  assert.ok(recorded.results.every(({ changes }) => changes.length === 0));
  const { rows } = await db.query("SELECT display_names FROM rated_rounds WHERE match_id = $1 ORDER BY number", [id]);
  assert.deepEqual(rows.map(({ display_names }) => display_names[botSeat.id]), ["TotoroBot", "Kiki"]);
  const players = [humanSeat, botSeat].map(({ id: seatId }, index) => ({ id: seatId, rank: index + 1, total: index }));
  assert.ok(await store.finish(id, "finished", { players, awards: {}, rounds: 2 }));
  const saved = await store.getMatch(id, humanSeat.accountId);
  assert.equal(saved.players.find(({ id: seatId }) => seatId === botSeat.id).name, "Kiki");
  assert.equal(saved.players.find(({ id: seatId }) => seatId === botSeat.id).botAlias, true);
  const profile = await store.getProfile(humanSeat.accountId);
  assert.deepEqual(profile.encounters[0].opponents, [{ id: botSeat.id, name: "Kiki", outcome: 1 }]);
  assert.deepEqual(profile.rivals.map(({ name, rating }) => ({ name, rating })).sort((a, b) => a.name.localeCompare(b.name)),
    [{ name: "Kiki", rating: null }, { name: "TotoroBot", rating: null }]);
});
