const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { openDatabase } = require("./database");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createTournamentStore } = require("./tournamentStore");
const { POINT, defaults, performance, rankPhase, tournamentWeek, scoreRound, readConfig } = require("./tournamentRules");
const { createGame, updateGame, RECONNECT_MS } = require("./tournamentGame");
const { tournamentOptions, findTournamentPreviewAccounts } = require("./tournaments");
const { beginPlay, playTurn } = require("../client/src/game/turn.ts");
const { matchEntries } = require("../client/src/game/matchJournal.ts");
const { presentDiscard } = require("../client/src/game/reactions.ts");

test("les ouvertures utilisent minuit à Paris, y compris au changement d’heure et d’année", () => {
  const spring = tournamentWeek(Date.parse("2026-03-29T15:00:00Z"));
  assert.equal(new Date(spring.boundaries[0]).toISOString(), "2026-03-22T23:00:00.000Z");
  assert.equal(new Date(spring.boundaries[3]).toISOString(), "2026-03-29T22:00:00.000Z");
  assert.equal(tournamentWeek(Date.parse("2027-01-01T10:00:00Z")).id, "2026-W53");
  assert.equal(readConfig({ difficulty: "expert" }), null);
  assert.deepEqual(readConfig({}).bots[0], Array.from({ length: 20 }, (_, i) => i % 5 + 1));
});

test("le barème est exact, le zéro brut survit au Dutch et les dix meilleures manches ne perdent aucun point", () => {
  const round = { announcer: "a", scores: [
    { id: "a", score: 10, base: 0, remainingCards: 2 }, { id: "b", score: 0, base: 0, remainingCards: 1 },
    { id: "c", score: 10, base: 10, remainingCards: 3 }, { id: "d", score: 20, base: 20, remainingCards: 3 },
  ] };
  const a = scoreRound(round, "a", ["b"], defaults);
  assert.deepEqual(a.bonuses, [{ key: "perfect", points: POINT }]);
  assert.equal(a.positionPoints, 600);
  assert.equal(a.tied, 2);
  assert.equal(scoreRound(round, "b", ["b"], defaults).points, 12 * POINT);
  const rounds = Array.from({ length: 10 }, (_, i) => ({ number: i + 1, status: "abandoned", result: null }));
  const before = performance(rounds, 10);
  const after = performance([...rounds, { number: 11, status: "normal", result: a }], 10);
  assert.equal(before.eligible, true);
  assert.equal(before.top, 0);
  assert.equal(after.top, a.points);
  assert.deepEqual(after.retained, [11, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const equal = ["a", "b"].map((id) => ({ ...after, id, name: id }));
  assert.deepEqual(rankPhase(equal).map(({ rank }) => rank), [1, 1]);
  assert.deepEqual(rankPhase(equal, [], true).map(({ drawOrder }) => drawOrder), [1, 2]);
});

test("la distribution autoritaire à six places reste identique après sérialisation et reprise", () => {
  const account = { id: randomUUID(), name: "Kevin" };
  const now = 1_000_000;
  const state = createGame(account, 5, 5, defaults, now);
  assert.equal(state.game.players.length, 6);
  assert.equal(state.game.drawPile.length, 28);
  assert.equal(new Set([...state.game.drawPile, ...state.game.players.flatMap(({ cards }) => cards)].map(({ id }) => id)).size, 52);
  const fresh = JSON.parse(JSON.stringify(state));
  const moved = updateGame(fresh, null, account.id, now, now + 5_000, defaults);
  assert.equal(moved.state.game.phase, "memorization");
  assert.deepEqual(moved.state.game.drawPile, state.game.drawPile);
  assert.equal(tournamentOptions({}), null);
  assert.throws(() => tournamentOptions({ FICODUTCH_PRIVATE_TOURNAMENTS: "1",
    TOURNAMENT_DATABASE_URL: "postgres://same", DATABASE_URL: "postgres://same" }));
});

test("en tournoi à cinq bots, le 10 échange deux cartes adverses après reprise entre les sélections", () => {
  const account = { id: randomUUID(), name: "Kevin" };
  const now = 1_000_000;
  const initial = createGame(account, 1, 5, defaults, now);
  const bot = initial.game.players[1];
  const game = beginPlay({ ...initial.game, phase: "memorization", openingPlayerId: bot.id,
    players: initial.game.players.map((player) => player.id === bot.id ? { ...player, cards: [
      { id: "test-king", rank: "K", suit: "spades" }, { id: "test-ace", rank: "A", suit: "spades" },
    ] } : player),
  }, now);
  const armed = { ...game, turn: { ...game.turn, drawnCard: { id: "test-ten", rank: "10", suit: "clubs" } } };
  const discarded = playTurn(armed, bot.id, 1, { kind: "discard" }, now);
  const selected = updateGame({ ...initial, game: discarded }, null, account.id, now, now + 720, defaults);
  assert.equal(selected.state.game.turn.power.selected.length, 1);
  assert.notEqual(selected.state.game.turn.power.selected[0].playerId, bot.id);
  const restored = JSON.parse(JSON.stringify(selected.state));
  const finished = updateGame(restored, null, account.id, selected.at, now + 1_940, defaults);
  const swaps = matchEntries(finished.state.game.journal).filter(({ kind }) => kind === "swap");
  assert.equal(swaps.length, 1);
  assert.equal(swaps[0].playerId, bot.id);
  assert.equal(new Set(swaps[0].cards.map(({ playerId }) => playerId)).size, 2);
  assert.ok(swaps[0].cards.every(({ playerId }) => playerId !== bot.id));
  assert.equal(finished.state.game.turn.number, 2);
});

test("l’aperçu principal retient uniquement les identifiants des comptes humains autorisés", async () => {
  const kevin = randomUUID();
  const tester = randomUUID();
  const testPC = randomUUID();
  const env = { TOURNAMENT_PREVIEW_HANDLES: " Kevin,TestPC,kevin ", TOURNAMENT_ALLOWED_ACCOUNT_IDS: tester };
  const preview = tournamentOptions(env);
  assert.equal(preview.database, undefined);
  assert.deepEqual(preview.handles, ["kevin", "testpc"]);
  assert.deepEqual([...preview.ids], []);
  const isolated = tournamentOptions({ ...env, FICODUTCH_PRIVATE_TOURNAMENTS: "1", FICODUTCH_TOURNAMENT_LOCAL_DB: "memory://" });
  assert.deepEqual(isolated.handles, []);
  assert.deepEqual([...isolated.ids], [tester]);

  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.query(`INSERT INTO accounts (id, handle, display_name, password_hash, is_demo_bot) VALUES
      ($1, 'Kevin', 'AutrePseudo', 'unused', false),
      ($2, 'Partenaire', 'Kevin', 'unused', false),
      ($3, 'Kevin', 'Kevin', 'unused', true),
      ($4, 'TestPC', 'TestPC', 'unused', false)`, [kevin, tester, randomUUID(), testPC]);
    assert.deepEqual(new Set(await findTournamentPreviewAccounts(db, preview.handles)), new Set([kevin, testPC]));
    assert.deepEqual(await findTournamentPreviewAccounts(db, ["autrepseudo"]), []);
  } finally { await db.close(); }
});

test("les quarts de l’essai restent ouverts après le calendrier normal et la demi-finale exige une activation", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-12T19:00:00Z");
    const accounts = ["Kevin", "TestPC"].map((name) => ({ id: randomUUID(), name }));
    for (const { id, name } of accounts) await db.query("INSERT INTO accounts VALUES ($1, $2, $2, 'unused')", [id, name]);
    const schedule = () => ({ minimum: 1 });
    const options = { schedule, time: () => now, allowedId: () => true };
    const calendar = createTournamentStore(db, options);
    assert.equal((await calendar.advance()).status, "cancelled");
    const preview = { id: "essai-2026-12", phase: 0 };
    const store = createTournamentStore(db, { ...options, preview });
    for (const account of accounts) {
      const { week, next } = await store.overview(account);
      assert.equal(week.id, preview.id);
      assert.equal(week.phase, 0);
      assert.equal(week.manual, true);
      assert.deepEqual(week.dates, [now, null, null, null]);
      assert.equal(next.number, 1);
      const round = await store.start(account);
      assert.equal(round.phase, 0);
      await store.updateAttempt(round.id, account.id, null, "abandon");
    }
    now += 21 * 86_400_000;
    const restart = createTournamentStore(db, { ...options, preview });
    const [kevin] = accounts;
    assert.equal((await restart.recover()).phase, 0);
    const overview = await restart.overview(kevin);
    assert.equal(overview.week.dates[1], null);
    assert.equal(overview.next.number, 2);
    assert.equal(overview.history[0].status, "cancelled");
    const semifinal = createTournamentStore(db, { ...options, preview: { ...preview, phase: 1 } });
    assert.equal((await semifinal.recover()).phase, 1);
    for (const account of accounts) {
      const { week, next } = await semifinal.overview(account);
      assert.equal(week.phase, 1);
      assert.equal(week.dates[1], now);
      assert.equal(week.dates[2], null);
      assert.equal(next.number, 1);
    }
    assert.equal((await semifinal.start(kevin)).phase, 1);
  } finally { await db.close(); }
});

test("inscription unique, douze tentatives, clôture, repêchage, reprise et forfait définitif sont persistants", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-07T08:00:00Z");
    const accounts = ["Kevin", "Lou", "Naya"].map((name) => ({ id: randomUUID(), name }));
    for (const { id, name } of accounts) {
      await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, 'unused')", [id, name]);
      await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [id]);
    }
    const options = { schedule: () => ({ qualifications: [2, 2, 1] }), allowedId: () => true, time: () => now };
    const store = createTournamentStore(db, options);
    const [kevin, lou, naya] = accounts;
    const first = await Promise.allSettled([store.start(kevin), store.start(kevin)]);
    assert.equal(first.filter(({ status }) => status === "fulfilled").length, 1);
    const round = first.find(({ status }) => status === "fulfilled").value;
    assert.equal(round.view.phase, "dealing");
    assert.equal(JSON.stringify(round).includes("drawPile"), false);
    await assert.rejects(() => store.attempt(round.id, lou.id), { status: 404 });
    await store.resume(kevin.id, false);
    now += 1_000;
    const restarted = createTournamentStore(db, options);
    await restarted.recover();
    const resumed = await restarted.resume(kevin.id, true);
    assert.equal(resumed.id, round.id);
    assert.equal(resumed.view.clockVersion, 2);
    await restarted.resume(kevin.id, false);
    now += RECONNECT_MS;
    await restarted.updateAttempt(round.id, kevin.id, null, "tick");
    assert.equal((await restarted.attempt(round.id, kevin.id)).status, "disconnected");

    for (const account of accounts) {
      const count = account === kevin ? 11 : 10;
      for (let i = account === kevin ? 1 : 0; i < count; i++) {
        const next = await restarted.start(account);
        assert.equal(next.number, i + 1);
        assert.equal(next.members.length, i % 5 + 2);
        await restarted.updateAttempt(next.id, account.id, null, "abandon");
      }
    }
    const running = await restarted.start(kevin);
    now = tournamentWeek(now).boundaries[1];
    await restarted.advance(now);
    assert.equal((await restarted.attempt(running.id, kevin.id)).status, "closing");
    const dashboards = await Promise.all(accounts.map((account) => restarted.overview(account)));
    const qualified = dashboards.map(({ next }, index) => next && index).filter((value) => value !== null);
    assert.equal(qualified.length, 2);
    for (const [index, overview] of dashboards.entries()) {
      assert.equal(overview.phaseOutcome.phase, 0);
      assert.equal(overview.phaseOutcome.nextPhase, qualified.includes(index) ? 1 : null);
      if (!qualified.includes(index)) assert.deepEqual(overview.ranking, []);
    }
    await restarted.withdraw(accounts[qualified[0]]);
    const other = accounts[accounts.findIndex((_, i) => !qualified.includes(i))];
    const rescued = await restarted.overview(other);
    assert.equal(rescued.player.status, "rescued");
    assert.equal(rescued.next.number, 1);
    assert.equal(rescued.events.filter(({ kind }) => kind === "rescued").length, 1);
    assert.equal((await db.query("SELECT sum(rn_rounds)::int AS total FROM player_stats")).rows[0].total, 0);
  } finally { await db.close(); }
});

test("une action légitime calcule le résultat et crédite une seule fois les acquis classiques hors RN", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-07T08:00:00Z");
    const account = { id: randomUUID(), name: "Kevin" };
    await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, 'unused')", [account.id, account.name]);
    await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [account.id]);
    const store = createTournamentStore(db, { schedule: () => ({}), allowedId: () => true, time: () => now });
    const attempt = await store.start(account);
    const { rows: [saved] } = await db.query("SELECT state FROM tournament_attempts WHERE id = $1", [attempt.id]);
    const game = beginPlay({ ...saved.state.game, phase: "memorization", openingPlayerId: account.id }, now);
    game.players[0].cards = [{ id: "clubs-K", rank: "K", suit: "clubs" }];
    game.players[1].cards = [{ id: "hearts-Q", rank: "Q", suit: "hearts" }];
    await db.query("UPDATE tournament_attempts SET state = $2 WHERE id = $1",
      [attempt.id, { ...saved.state, game: presentDiscard(game, [{ id: "hearts-K", rank: "K", suit: "hearts" }], now) }]);
    const action = { type: "turn-action", clockVersion: 1, roundNumber: 1, turnNumber: 1,
      action: { kind: "reaction", reference: 1, position: 0, handVersion: 0, points: 9999 } };
    now += 10;
    await Promise.all([store.updateAttempt(attempt.id, account.id, action, "action"),
      store.updateAttempt(attempt.id, account.id, action, "action")]);
    const completed = await store.attempt(attempt.id, account.id);
    assert.equal(completed.status, "normal");
    assert.equal(completed.result.points, 12 * POINT);
    assert.equal(completed.result.won, true);
    assert.ok(completed.result.rewards.some(({ category }) => category === "perfect"));
    assert.equal(completed.result.previousRank, null);
    assert.equal(completed.result.previousAverage, null);
    assert.equal(completed.result.provisional, true);
    assert.equal(completed.result.count, 1);
    assert.deepEqual(completed.result.hands.players.map(({ cards, roundScore }) => [cards.length, roundScore]), [[0, 0], [1, 12]]);
    assert.equal((await store.overview(account)).attempts[0].result.hands, undefined);
    await assert.rejects(() => store.attempt(attempt.id, randomUUID()), { status: 404 });
    const stats = await store.classicStats(account.id);
    assert.deepEqual([stats.rounds, stats.wins, stats.reactions], [1, 1, 1]);
    const { rows: [rated] } = await db.query("SELECT rounds, rn_rounds, rn FROM player_stats WHERE account_id = $1", [account.id]);
    assert.deepEqual(rated, { rounds: 0, rn_rounds: 0, rn: 50 });
    assert.deepEqual(await store.roundTotals(), { rounds24h: 1, roundsTotal: 1 });
  } finally { await db.close(); }
});

test("les trois phases se ferment, le finaliste unique gagne et une semaine annulée conserve sa médaille", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-07T08:00:00Z");
    const first = tournamentWeek(now);
    const [kevin, other] = ["Kevin", "Lou"].map((name) => ({ id: randomUUID(), name }));
    for (const { id, name } of [kevin, other]) {
      await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, 'unused')", [id, name]);
      await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [id]);
    }
    const store = createTournamentStore(db, { schedule: (id) => id === first.id ? { minimum: 2, maximum: 3 } : null,
      allowedId: () => true, time: () => now });
    for (let phase = 0; phase < 3; phase++) {
      for (const player of phase === 2 ? [kevin] : [kevin, other]) {
        for (let number = 1; number <= 2; number++) {
          const next = await store.start(player);
          assert.equal(next.number, number);
          assert.equal(next.phase, phase);
          await store.updateAttempt(next.id, player.id, null, "abandon");
        }
      }
      now = first.boundaries[phase + 1];
      await store.advance(now);
    }
    const complete = await store.overview(kevin);
    assert.equal(complete.medals[kevin.id], 1);
    assert.equal(complete.history[0].podium.length, 1);
    assert.equal(complete.history[0].podium[0].id, kevin.id);
    assert.deepEqual(complete.rewards.map(({ total }) => total), [1, 1, 1, 1, 1, 1]);
    assert.equal(complete.week.rules.minimum, 2);
    const event = complete.events.find(({ kind }) => kind === "medal");
    await store.seen(kevin, [event]);
    assert.equal((await store.overview(kevin)).events.some(({ kind }) => kind === "medal"), false);
    const second = tournamentWeek(now);
    now = second.boundaries[1];
    await store.advance(now);
    const cancelled = await store.overview(kevin);
    assert.equal(cancelled.week.status, "cancelled");
    assert.equal(cancelled.medals[kevin.id], 1);
    assert.equal(cancelled.history[0].podium.length, 0);
    assert.deepEqual(cancelled.rewards.map(({ total }) => total), [1, 1, 1, 1, 1, 1]);
  } finally { await db.close(); }
});
