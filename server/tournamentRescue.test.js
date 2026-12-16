const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { openDatabase } = require("./database");
const { createTournamentStore } = require("./tournamentStore");
const { DAY, firstNewWeek, tournamentWeek } = require("./tournamentRules");
const { rescueCandidates } = require("./tournamentRescue");

async function fixture(t, size, { minimum = 2, maximum = 3 } = {}) {
  const db = await openDatabase({ local: "memory://", url: "" });
  t.after(() => db.close());
  await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
  const calendar = tournamentWeek(Date.parse("2026-12-14T08:00:00Z"), true);
  let now = calendar.boundaries[0];
  const options = { schedule: () => ({ minimum, maximum }), newCalendarFrom: firstNewWeek,
    publicFrom: now, allowedId: () => true, time: () => now };
  const players = Array.from({ length: size }, (_, i) => ({ id: randomUUID(), name: `Joueur${i}` }));
  for (const { id, name } of players) {
    await db.query("INSERT INTO accounts (id,handle,display_name,password_hash) VALUES ($1,$2,$2,'test')", [id, name]);
  }
  const restart = () => createTournamentStore(db, options);
  const store = restart();
  await store.advance();
  async function seed(player, phase, count, score = 0) {
    if (phase === 0) await db.query("INSERT INTO tournament_players (tournament_id,account_id) VALUES ($1,$2)", [calendar.id, player.id]);
    await db.query(`INSERT INTO tournament_attempts (id,tournament_id,account_id,phase,number,bots,status,started_at,changed_at,ended_at,result)
      SELECT gen_random_uuid(), $1, $2, $3, number, (number - 1) % 5 + 1, 'normal', $4, $4, $4, $5 FROM generate_series(1, $6) AS number`,
    [calendar.id, player.id, phase, now - 1, { points: score, won: score > 0 }, count]);
  }
  return { db, calendar, players, store, seed, restart, setTime: (value) => { now = value; } };
}

test("les places sont attribuées par date, score, première manche, puis identifiant", () => {
  const rows = [["older", 1, 55, 0], ["low", 1, 60, 10], ["recent", 3, 60, 30],
    ["b", 2, 60, 30], ["a", 2, 60, 30], ["too-late", 1, 100, 50]].flatMap(([id, first, last, score]) =>
    [first, last].map((at, i) => ({ account_id: id, ended_at: at, number: i + 1, status: "normal", result: { points: score } })));
  assert.deepEqual(rescueCandidates(rows, 2, 50, 100).map(({ id }) => id), ["older", "a", "b", "recent", "low"]);
});

test("un compte non inscrit peut prendre la dernière place après dix manches dans les quarts", async (t) => {
  const { db, calendar, players, store, seed, setTime } = await fixture(t, 9, { minimum: 10, maximum: 11 });
  const [start, quartersEnd] = calendar.boundaries;
  const entrant = players[7];
  const another = players[8];
  setTime(start + 60_000);
  for (const player of players.slice(0, 7)) await seed(player, 0, 10);
  setTime(quartersEnd + 60_000);
  const before = await store.advance();
  const unregistered = await store.overview(entrant);
  assert.equal(unregistered.player.registered, false);
  assert.equal(unregistered.week.phase, 0);
  assert.equal(unregistered.week.globalPhase, 1);
  assert.equal(unregistered.next.number, 1);
  assert.equal(unregistered.rescue.qualified, 7);
  for (let number = 1; number <= 10; number++) {
    const round = await store.start(entrant);
    assert.equal(round.phase, 0);
    assert.equal(round.number, number);
    await store.updateAttempt(round.id, entrant.id, null, "abandon");
    const afterRound = await store.overview(entrant);
    assert.equal(afterRound.player.registered, true);
    assert.equal(afterRound.week.phase, number === 10 ? 1 : 0);
    assert.equal(afterRound.next.number, number === 10 ? 1 : number + 1);
  }
  const after = await store.advance();
  assert.equal(after.rescues[0].reason, "quota");
  assert.equal(after.rescues[0].qualified, 8);
  assert.deepEqual(after.standings[0], before.standings[0]);
  assert.equal((await store.overview(entrant)).phaseOutcome.horsClassement, true);
  assert.equal((await store.overview(another)).next, null);
  await assert.rejects(() => store.start(another), /verrouillée/);
  assert.equal((await db.query("SELECT * FROM tournament_players WHERE account_id = $1", [another.id])).rowCount, 0);
});

test("les deux repêchages conservent le calendrier, le classement, le quota et les droits individuels", async (t) => {
  const { db, calendar, players, store, seed, restart, setTime } = await fixture(t, 10);
  const [start, quartersEnd, semisEnd, finalEnd] = calendar.boundaries;
  setTime(start + 60_000);
  const standard = players.slice(0, 7);
  for (const player of standard) await seed(player, 0, player === standard[0] ? 3 : 2, 100);
  const [better, other, stillPlaying] = players.slice(7);
  await seed(better, 0, 1, 250);
  for (const player of [other, stillPlaying]) await seed(player, 0, 1);
  const [first, second, ongoing] = await Promise.all([better, other, stillPlaying].map((player) => store.start(player)));
  assert.equal((await store.overview(better)).week.phase, 0);
  const standardSnapshot = (await store.overview(standard[0])).next;
  assert.equal(standardSnapshot, null);
  setTime(quartersEnd);
  const frozen = await store.advance();
  assert.deepEqual(frozen.config.boundaries, calendar.boundaries);
  assert.equal(frozen.rescues[0].deadline, quartersEnd + DAY);
  assert.equal(frozen.rescues[0].qualified, 7);
  assert.equal((await store.overview(better)).rescue.phase, 0);
  assert.equal((await store.overview(standard[0])).next.number, 1);
  assert.equal((await store.overview(better)).events.filter(({ kind }) => kind === "rescue-open").length, 1);
  setTime(quartersEnd + 100);
  const restarted = restart();
  await Promise.all([
    store.updateAttempt(second.id, other.id, null, "abandon"),
    restarted.updateAttempt(first.id, better.id, null, "abandon"),
  ]);
  const qualified = await restarted.overview(better);
  assert.equal(qualified.week.phase, 1);
  assert.equal(qualified.next.number, 1);
  assert.equal(qualified.phaseOutcome.horsClassement, true);
  assert.deepEqual(qualified.phaseOutcome.qualification, { method: "deadline", at: quartersEnd + 100 });
  assert.equal(qualified.events.filter(({ kind }) => kind === "rescue-qualified").length, 1);
  assert.equal((await restarted.overview(other)).next, null);
  await assert.rejects(() => restarted.start(other), /verrouillée/);
  assert.equal((await restarted.attempt(ongoing.id, stillPlaying.id)).status, "active");
  setTime(quartersEnd + 1_000);
  await restarted.updateAttempt(ongoing.id, stillPlaying.id, null, "abandon");
  assert.equal((await restarted.attempt(ongoing.id, stillPlaying.id)).status, "abandoned");
  assert.equal((await restarted.overview(stillPlaying)).next, null);
  const after = await restarted.advance();
  assert.deepEqual(after.standings[0], frozen.standings[0]);
  assert.equal(after.rescues[0].reason, "quota");
  assert.equal(after.rescues[0].qualified, 8);
  const rows = qualified.closedRankings[0].rows;
  assert.equal(rows.find(({ id }) => id === better.id).rank, null);
  assert.equal(rows.find(({ id }) => id === better.id).qualified, true);
  assert.equal(rows.find(({ id }) => id === other.id).qualified, false);

  for (const player of standard.slice(0, 3)) await seed(player, 1, 2, 130);
  await seed(better, 1, 1);
  setTime(semisEnd + 10);
  const semis = await restarted.advance();
  assert.equal(semis.rescues[1].deadline, semisEnd + DAY);
  assert.equal(semis.rescues[1].qualified, 3);
  const round = await restarted.start(better);
  assert.equal(round.phase, 1);
  assert.equal(round.number, 2);
  await restarted.updateAttempt(round.id, better.id, null, "abandon");
  assert.equal((await restarted.overview(better)).next.number, 1);
  const final = await restarted.advance();
  assert.equal(final.rescues[1].qualified, 4);
  assert.equal(final.rescues[1].reason, "quota");
  assert.deepEqual(final.standings[1], semis.standings[1]);
  setTime(finalEnd);
  assert.deepEqual(Object.keys((await restarted.advance()).rescues), ["0", "1"]);
  const { rows: history } = await db.query("SELECT count(*)::int AS count FROM tournament_attempts WHERE tournament_id = $1", [calendar.id]);
  assert.ok(history[0].count > 20);
});

test("le redémarrage reprend une phase historique pendant son délai initial puis clôt sans vainqueur", async (t) => {
  const { db, calendar, players, store, seed, restart, setTime } = await fixture(t, 2);
  const [, deadline] = calendar.boundaries;
  await seed(players[0], 0, 1);
  setTime(deadline);
  const before = await store.advance();
  await db.query("UPDATE weekly_tournaments SET rescues = '{}', status = 'cancelled', end_at = $2 WHERE id = $1",
    [calendar.id, deadline]);
  setTime(deadline + DAY / 4);
  const resumed = await restart().recover();
  assert.equal(resumed.rescues[0].deadline, deadline + DAY);
  assert.deepEqual(resumed.standings, before.standings);
  const attempt = await store.start(players[0]);
  setTime(deadline + DAY);
  const closed = await restart().recover();
  assert.equal(closed.status, "finished");
  assert.deepEqual(closed.podium, []);
  assert.equal((await store.overview(players[1])).next, null);
  await assert.rejects(() => store.start(players[1]), { status: 404 });
  await store.updateAttempt(attempt.id, players[0].id, null, "abandon");
  const snapshot = await store.overview(players[0]);
  assert.equal(snapshot.ranking[0].qualified, false);
  assert.equal(snapshot.ranking[0].horsClassement, true);
  assert.deepEqual((await store.advance()).standings, before.standings);
  assert.equal(snapshot.events.filter(({ kind }) => kind === "rescue-open").length, 1);
});

test("les quotas standards complets n’ouvrent aucun repêchage", async (t) => {
  const { calendar, players, store, seed, setTime } = await fixture(t, 8);
  const [start, quartersEnd, semisEnd] = calendar.boundaries;
  setTime(start + 60_000);
  for (const player of players) await seed(player, 0, 2);
  assert.equal((await store.overview(players[0])).next.number, 3);
  setTime(quartersEnd);
  assert.deepEqual((await store.advance()).rescues, {});
  for (const player of players.slice(0, 4)) await seed(player, 1, 2);
  setTime(semisEnd);
  assert.deepEqual((await store.advance()).rescues, {});
  assert.equal((await store.overview(players[0])).week.phase, 2);
});

test("une finale terminée ferme le repêchage de la demi-finale avant son échéance", async (t) => {
  const { calendar, players: [finalist, late], store, seed, setTime } = await fixture(t, 2);
  const [start, quartersEnd, semisEnd] = calendar.boundaries;
  setTime(start + 60_000);
  for (const player of [finalist, late]) await seed(player, 0, 2);
  setTime(quartersEnd + 60_000);
  await store.advance();
  await seed(finalist, 1, 2);
  await seed(late, 1, 1);
  setTime(semisEnd + 60_000);
  await store.advance();
  const pending = await store.start(late);
  await seed(finalist, 2, 3);
  const finished = await store.advance();
  assert.equal(finished.status, "finished");
  assert.equal(finished.rescues[1].reason, "next-phase-closed");
  assert.equal(finished.rescues[1].closedAt, semisEnd + 60_000);
  await store.updateAttempt(pending.id, late.id, null, "abandon");
  assert.equal((await store.attempt(pending.id, late.id)).status, "abandoned");
  assert.equal((await store.overview(late)).next, null);
});
