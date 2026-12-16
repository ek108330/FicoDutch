const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { openDatabase } = require("./database");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createTournamentStore } = require("./tournamentStore");
const { DAY, POINT, defaults, firstNewWeek, performance, rankPhase, tournamentWeek, scoreRound, readConfig } = require("./tournamentRules");
const { createGame, updateGame, RECONNECT_MS } = require("./tournamentGame");
const { tournamentOptions, canPlayTournament, findTournamentPreviewAccounts } = require("./tournaments");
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

test("le calendrier suivant clôture à minuit le mercredi, le vendredi et le dimanche, même aux changements d’heure", () => {
  for (const [sample, expected, resultsHours] of [
    ["2027-03-26", ["2027-03-21T23:00:00.000Z", "2027-03-23T23:00:00.000Z", "2027-03-25T23:00:00.000Z", "2027-03-27T23:00:00.000Z"], 23],
    ["2027-10-29", ["2027-10-24T22:00:00.000Z", "2027-10-26T22:00:00.000Z", "2027-10-28T22:00:00.000Z", "2027-10-30T22:00:00.000Z"], 25],
  ]) {
    const now = Date.parse(sample);
    const { boundaries } = tournamentWeek(now, true);
    assert.deepEqual(boundaries.map((date) => new Date(date).toISOString()), expected);
    const monday = tournamentWeek(now + 4 * DAY, true).boundaries[0];
    assert.equal((monday - boundaries[3]) / 3_600_000, resultsHours);
  }
});

test("un tournoi ouvert garde son moteur et son libellé, le suivant ouvre avec le nouveau Standard", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    const account = { id: randomUUID(), name: "Kevin" };
    await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, 'unused')", [account.id, account.name]);
    await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [account.id]);
    let now = Date.parse("2026-12-11T08:00:00Z");
    const open = tournamentWeek(now);
    await db.query("INSERT INTO weekly_tournaments (id, start_at, end_at, config) VALUES ($1, $2, $3, $4)",
      [open.id, open.boundaries[0], open.boundaries[3], { ...defaults, ...open, difficulty: "standard" }]);
    const options = { schedule: () => ({ difficulty: "standard" }), allowedId: () => true, time: () => now, newCalendarFrom: firstNewWeek };
    const resumed = await createTournamentStore(db, options).overview(account);
    assert.equal(resumed.week.rules.difficultyEngine, "standard");
    assert.equal(resumed.week.rules.difficultyLabel, "Bot standard");
    now = open.boundaries[3];
    const next = await createTournamentStore(db, options).overview(account);
    assert.equal(next.week.rules.difficultyEngine, "standard-v2");
    assert.equal(next.week.rules.difficultyLabel, "Bot standard");
    const { rows } = await db.query("SELECT id, config->>'difficulty' AS engine FROM weekly_tournaments ORDER BY start_at");
    assert.deepEqual(rows.map(({ engine }) => engine), ["standard", "standard-v2"]);
  } finally { await db.close(); }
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
  const short = { id: "c", name: "c", ...performance([{ number: 1, status: "normal", result: a }], 10) };
  const view = rankPhase([...equal, short], [], false, true);
  assert.deepEqual(view.map(({ rank }) => rank), [1, 1, null]);
  assert.equal(view.find(({ id }) => id === short.id).provisionalRank, 1);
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
  const legacy = { ...defaults, difficulty: "standard" };
  const initial = createGame(account, 1, 5, legacy, now);
  const bot = initial.game.players.find(({ isBot }) => isBot);
  const game = beginPlay({ ...initial.game, phase: "memorization", openingPlayerId: bot.id,
    players: initial.game.players.map((player) => player.id === bot.id ? { ...player, cards: [
      { id: "test-king", rank: "K", suit: "spades" }, { id: "test-ace", rank: "A", suit: "spades" },
    ] } : player),
  }, now);
  const armed = { ...game, turn: { ...game.turn, drawnCard: { id: "test-ten", rank: "10", suit: "clubs" } } };
  const discarded = playTurn(armed, bot.id, 1, { kind: "discard" }, now);
  const standard = updateGame({ ...initial, game: discarded }, null, account.id, now, now + 720, defaults);
  assert.equal(standard.state.game.turn.power, null);
  const selected = updateGame({ ...initial, game: discarded }, null, account.id, now, now + 720, legacy);
  assert.equal(selected.state.game.turn.power.selected.length, 1);
  assert.notEqual(selected.state.game.turn.power.selected[0].playerId, bot.id);
  const restored = JSON.parse(JSON.stringify(selected.state));
  const finished = updateGame(restored, null, account.id, selected.at, now + 1_940, legacy);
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
    const options = { notifications: true, schedule: () => ({ qualifications: [2, 2, 1] }), allowedId: () => true, time: () => now };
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
    game.players.find(({ id }) => id === account.id).cards = [{ id: "clubs-K", rank: "K", suit: "clubs" }];
    game.players.find(({ isBot }) => isBot).cards = [{ id: "hearts-Q", rank: "Q", suit: "hearts" }];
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
    assert.deepEqual(completed.result.hands.players.map(({ cards, roundScore }) => [cards.length, roundScore]).sort(), [[0, 0], [1, 12]]);
    assert.equal((await store.overview(account)).attempts[0].result.hands, undefined);
    await assert.rejects(() => store.attempt(attempt.id, randomUUID()), { status: 404 });
    const stats = await store.classicStats(account.id);
    assert.deepEqual([stats.rounds, stats.wins, stats.reactions], [1, 1, 1]);
    const { rows: [rated] } = await db.query("SELECT rounds, rn_rounds, rn FROM player_stats WHERE account_id = $1", [account.id]);
    assert.deepEqual(rated, { rounds: 0, rn_rounds: 0, rn: 50 });
    assert.deepEqual(await store.roundTotals(), { rounds24h: 1, roundsTotal: 1 });
  } finally { await db.close(); }
});

test("les trois phases se ferment, le finaliste unique gagne et la semaine suivante sans qualifié conserve sa médaille", async () => {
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
    const store = createTournamentStore(db, { notifications: true, schedule: (id) => id === first.id ? { minimum: 2, maximum: 3 } : null,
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
    assert.deepEqual(complete.rewards.map(({ total }) => total), [0, 0, 0, 0]);
    assert.equal(complete.week.rules.minimum, 2);
    const event = complete.events.find(({ kind }) => kind === "medal");
    await store.seen(kevin, [event]);
    assert.equal((await store.overview(kevin)).events.some(({ kind }) => kind === "medal"), false);
    const second = tournamentWeek(now);
    now = second.boundaries[1] + DAY;
    await store.advance(now);
    const cancelled = await store.overview(kevin);
    assert.equal(cancelled.week.status, "finished");
    assert.equal(cancelled.medals[kevin.id], 1);
    assert.equal(cancelled.history[0].podium.length, 0);
    assert.deepEqual(cancelled.rewards.map(({ total }) => total), [0, 0, 0, 0]);
  } finally { await db.close(); }
});

test("la migration remet les médailles à zéro une seule fois et réserve la V4 aux nouvelles éditions", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-13T21:59:59Z");
    const account = { id: randomUUID(), name: "Kevin" };
    await db.query("INSERT INTO accounts VALUES ($1, $2, $2, 'unused')", [account.id, account.name]);
    const trial = { id: "essai-2026-12", phase: 0 };
    const publicFrom = Date.parse("2026-12-13T23:00:00Z");
    await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [publicFrom + DAY]);
    const options = { schedule: () => ({}), allowedId: () => true, time: () => now, newCalendarFrom: firstNewWeek, publicFrom };
    const store = createTournamentStore(db, { ...options, preview: trial });
    const attempt = await store.start(account);
    await completeTournamentRound(db, store, attempt, account, now);
    await db.query("INSERT INTO tournament_awards VALUES ($1, $2, 'podiums', $3)", [trial.id, account.id, now]);
    await db.query("INSERT INTO tournament_events (tournament_id, account_id, event_key, kind, created_at, payload) VALUES ($1, $2, 'badge:podiums:1', 'badge', $3, '{}')",
      [trial.id, account.id, now]);
    const activeTrial = await store.overview(account);
    assert.equal(activeTrial.rewardEvents.length, 0);
    now = Date.parse("2026-12-14T08:00:00Z");
    assert.equal((await store.overview(account)).week.rules.version, "3.0");
    await db.query("DELETE FROM tournament_reward_epoch WHERE version = 4");
    await db.query("CREATE TABLE tournament_round_rewards (account_id uuid PRIMARY KEY, total bigint NOT NULL)");
    await db.query("INSERT INTO tournament_round_rewards VALUES ($1, 50)", [account.id]);
    await db.query("UPDATE tournament_attempts SET result = result || '{\"tournamentBadge\":{\"category\":\"rounds\",\"threshold\":1}}' WHERE id = $1", [attempt.id]);
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [now]);
    for (const table of ["tournament_awards", "tournament_round_rewards"]) {
      assert.equal((await db.query(`SELECT * FROM ${table}`)).rows.length, 0);
    }
    assert.equal((await db.query("SELECT * FROM tournament_events WHERE kind = 'badge'")).rows.length, 0);
    assert.equal((await store.attempt(attempt.id, account.id)).result.tournamentBadge, undefined);
    const existing = createTournamentStore(db, options);
    const during = await existing.start(account);
    await completeTournamentRound(db, existing, during, account, now);
    assert.equal((await existing.overview(account)).rewards[0].total, 0);
    now = Date.parse("2026-12-20T23:00:00Z");
    const [opened, concurrent] = await Promise.all([existing.overview(account), existing.overview(account)]);
    assert.equal(opened.week.weeklyV3, true);
    assert.equal(concurrent.week.id, opened.week.id);
    assert.equal(opened.week.rules.version, "4.0");
    assert.equal(opened.week.rules.minimum, 10);
    assert.equal(opened.week.rules.maximum, 20);
    assert.deepEqual(Object.fromEntries(opened.rewards.map(({ category, thresholds }) => [category, thresholds])), {
      rounds: [1,25,100,250,500,1000,2500], semifinals: [1,5,10,25,50,100,250],
      finals: [1,5,10,25,50,100,200], podiums: [1,5,10,25,50,100,200],
    });
    assert.ok(opened.rewards.every(({ total }) => total === 0));
    assert.equal(opened.rewardEvents.length, 0);
    assert.deepEqual(opened.events, []);
    assert.equal((await db.query("SELECT 1 FROM tournament_events WHERE tournament_id = $1", [opened.week.id])).rowCount, 0);
    assert.ok(opened.history.some(({ id }) => id === trial.id));
    assert.equal((await existing.attempt(attempt.id, account.id)).status, "normal");
    assert.equal((await existing.classicStats(account.id)).rounds, 2);
    const first = await existing.start(account);
    await completeTournamentRound(db, existing, first, account, now);
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    const restart = createTournamentStore(db, { ...options, preview: trial });
    assert.equal((await restart.overview(account)).rewards[0].total, 1);
    assert.equal((await db.query("SELECT * FROM tournament_reward_epoch")).rows.length, 1);
  } finally { await db.close(); }
});

test("l’ouverture publique ferme l’essai, préserve ses manches et reste privée dans l’historique", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    const publicFrom = Date.parse("2026-12-13T23:00:00Z");
    await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [publicFrom + 1]);
    let now = publicFrom - 600_000;
    const preview = { id: "essai-2026-12", phase: 0 };
    const [tester, outsider] = ["Kevin", "Lou"].map((name) => ({ id: randomUUID(), name }));
    for (const { id, name } of [tester, outsider]) await db.query("INSERT INTO accounts VALUES ($1,$2,$2,'unused')", [id, name]);
    const options = tournamentOptions({ TOURNAMENT_PUBLIC_FROM: new Date(publicFrom).toISOString() });
    options.ids.add(tester.id);
    assert.throws(() => tournamentOptions({ TOURNAMENT_PUBLIC_FROM: "2026-12-14T01:00:00Z" }), /lundi à minuit/);
    assert.equal(canPlayTournament(options, outsider.id, now), false);
    assert.equal(canPlayTournament(options, tester.id, now), true);
    const store = createTournamentStore(db, { schedule: options.schedule, preview, publicFrom, newCalendarFrom: firstNewWeek,
      allowedId: (id) => canPlayTournament(options, id, now), canSeeTrial: (id) => options.ids.has(id), time: () => now });
    const attempt = await store.start(tester);
    assert.equal((await store.overview(tester)).nextStartsAt, publicFrom);
    now = publicFrom;
    assert.equal(canPlayTournament(options, outsider.id, now), true);
    assert.equal(canPlayTournament(options, undefined, now), false);
    const view = await store.overview(outsider);
    assert.equal(view.week.id, "2026-W51");
    assert.equal(view.week.rules.version, "3.0");
    assert.equal(view.history.some(({ id }) => id === preview.id), false);
    assert.equal((await store.attempt(attempt.id, tester.id)).status, "closing");
    assert.equal((await store.overview(tester)).history.find(({ id }) => id === preview.id).status, "cancelled");
    assert.equal((await store.start(outsider)).number, 1);
    assert.equal((await store.start(tester)).number, 1);
    now = tournamentWeek(now, true).boundaries[3];
    assert.equal((await store.overview(outsider)).nextStartsAt, Date.parse("2026-12-20T23:00:00Z"));
  } finally { await db.close(); }
});

async function completeTournamentRound(db, store, attempt, account, now) {
  const { rows: [saved] } = await db.query("SELECT state FROM tournament_attempts WHERE id = $1", [attempt.id]);
  const game = beginPlay({ ...saved.state.game, phase: "memorization", openingPlayerId: account.id }, now);
  for (const player of game.players) {
    player.cards = player.id === account.id
      ? [{ id: "clubs-K", rank: "K", suit: "clubs" }]
      : [{ id: player.id + "-Q", rank: "Q", suit: "hearts" }];
  }
  await db.query("UPDATE tournament_attempts SET state = $2 WHERE id = $1",
    [attempt.id, { ...saved.state, game: presentDiscard(game, [{ id: "hearts-K", rank: "K", suit: "hearts" }], now) }]);
  const action = { type: "turn-action", clockVersion: 1, roundNumber: game.roundNumber, turnNumber: 1,
    action: { kind: "reaction", reference: 1, position: 0, handVersion: 0 } };
  await Promise.all(Array.from({ length: 2 }, () => store.updateAttempt(attempt.id, account.id, action, "action")));
  const finished = await store.attempt(attempt.id, account.id);
  assert.equal(finished.status, "normal");
  return finished.result;
}

test("une finale attend la dernière tentative comptabilisée de chaque finaliste, puis se clôt une seule fois", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-14T08:00:00Z");
    const calendar = tournamentWeek(now, true);
    const publicFrom = calendar.boundaries[0];
    await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [publicFrom - 1]);
    const kevin = { id: randomUUID(), name: "Kevin" };
    const rival = { id: randomUUID(), name: "Naya" };
    const accounts = [kevin, rival];
    for (const account of accounts) {
      await db.query("INSERT INTO accounts VALUES ($1,$2,$2,'unused')", [account.id, account.name]);
      await db.query("INSERT INTO player_stats (account_id, rn) VALUES ($1,$2)", [account.id, account === kevin ? 99 : 100]);
    }
    const options = { notifications: true, schedule: () => ({}), newCalendarFrom: firstNewWeek, publicFrom, allowedId: () => true, time: () => now };
    const store = createTournamentStore(db, options);
    assert.equal((await store.advance()).id, calendar.id);
    now = calendar.boundaries[2] + DAY;
    await db.query("UPDATE weekly_tournaments SET phase = 2 WHERE id = $1", [calendar.id]);
    for (const account of accounts) {
      await db.query("INSERT INTO tournament_players (tournament_id,account_id,phase,phases) VALUES ($1,$2,2,'[0,1,2]')", [calendar.id, account.id]);
      const completed = account === kevin ? 20 : 9;
      const points = (account === kevin ? 12 : 8) * POINT;
      await db.query(`INSERT INTO tournament_attempts (id,tournament_id,account_id,phase,number,bots,status,started_at,changed_at,ended_at,result)
        SELECT gen_random_uuid(), $1, $2, 2, number, (number - 1) % 5 + 1, 'normal', $3, $3, $3, $4
        FROM generate_series(1, $5) AS number`, [calendar.id, account.id, now - 60_000, { points, first: 1, won: true }, completed]);
    }
    assert.equal((await store.advance()).status, "open");
    for (let number = 10; number <= 19; number++) {
      const round = await store.start(rival);
      assert.equal(round.number, number);
      await store.updateAttempt(round.id, rival.id, null, "abandon");
    }
    const incident = await store.start(rival);
    await db.query("UPDATE tournament_attempts SET state = NULL WHERE id = $1", [incident.id]);
    await store.updateAttempt(incident.id, rival.id, null, "tick");
    assert.equal((await store.attempt(incident.id, rival.id)).status, "incident");
    assert.equal((await store.advance()).status, "open");
    const last = await store.start(rival);
    assert.equal(last.number, 20);
    assert.equal((await store.advance()).status, "open");
    await store.updateAttempt(last.id, rival.id, null, "disconnect");
    assert.equal((await store.advance()).status, "open");
    now += RECONNECT_MS;
    await store.updateAttempt(last.id, rival.id, null, "tick");
    const [closed, concurrent] = await Promise.all([store.advance(), store.advance()]);
    assert.equal(closed.status, "finished");
    assert.equal(concurrent.status, "finished");
    const result = await store.overview(kevin);
    assert.equal(result.week.resultsDay, false);
    assert.equal(result.history[0].end, now);
    assert.equal(result.history[0].podium[0].id, kevin.id);
    assert.deepEqual(result.history[0].finalists.map(({ rnGain }) => rnGain), [{ promised: 3, credited: 1 }, { promised: 2, credited: 0 }]);
    assert.deepEqual(result.events.find(({ kind }) => kind === "rating").payload.rnGain, { promised: 3, credited: 1 });
    assert.deepEqual((await store.overview(rival)).events.find(({ kind }) => kind === "rating").payload.rnGain, { promised: 2, credited: 0 });
    assert.equal((await store.overview(rival)).rewards[0].total, 11);
    await assert.rejects(() => store.start(kevin), { status: 404 });
    now = calendar.boundaries[3];
    const restarted = createTournamentStore(db, options);
    await restarted.recover();
    const sunday = await restarted.overview(kevin);
    assert.equal(sunday.week.resultsDay, true);
    assert.equal(sunday.tournamentWins, 1);
    assert.equal(sunday.history[0].end, result.history[0].end);
    assert.equal((await db.query("SELECT * FROM tournament_awards WHERE category = 'victories'")).rows.length, 1);
    assert.equal((await db.query("SELECT * FROM tournament_rating_entries")).rows.length, 2);
  } finally { await db.close(); }
});

test("les quatre collections et le compteur de victoires suivent les qualifications et la clôture", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    let now = Date.parse("2026-12-14T08:00:00Z");
    const [kevin, other] = ["Kevin", "Lou"].map((name) => ({ id: randomUUID(), name }));
    for (const player of [kevin, other]) {
      await db.query("INSERT INTO accounts VALUES ($1, $2, $2, 'unused')", [player.id, player.name]);
      await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [player.id]);
    }
    const updates = [];
    const publicFrom = tournamentWeek(now, true).boundaries[0];
    await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [publicFrom - 1]);
    const store = createTournamentStore(db, { notifications: true, schedule: () => ({ minimum: 1 }), newCalendarFrom: firstNewWeek,
      allowedId: () => true, time: () => now, publicFrom, onUpdate: (...event) => updates.push(event) });
    const cancelled = tournamentWeek(now, true);
    const first = await store.start(kevin);
    const normal = await completeTournamentRound(db, store, first, kevin, now);
    assert.deepEqual(normal.tournamentBadge, { category: "rounds", threshold: 1 });
    const abandoned = await store.start(kevin);
    await store.updateAttempt(abandoned.id, kevin.id, null, "abandon");
    const unfinished = await store.start(kevin);
    now = cancelled.boundaries[1];
    await store.advance();
    assert.equal((await store.attempt(unfinished.id, kevin.id)).status, "closing");
    assert.equal((await store.overview(kevin)).week.resultsDay, false);
    now = cancelled.boundaries[3];
    const startUpdates = updates.length;
    await store.advance();
    assert.equal(updates.length, startUpdates + 1);
    let overview = await store.overview(kevin);
    assert.equal(overview.week.resultsDay, true);
    assert.equal(overview.history[0].podium.length, 0);
    assert.deepEqual(overview.rewards.map(({ total }) => total), [2,1,0,0]);
    assert.equal(overview.tournamentWins, 0);
    assert.equal(overview.rewardEvents[0].unseen, true);
    await store.seen(kevin, overview.rewardEvents);
    assert.equal((await store.overview(kevin)).rewardEvents[0].unseen, false);
    await assert.rejects(() => store.start(kevin), { status: 404 });

    now = Date.parse("2026-12-20T23:00:00Z");
    const scheduled = tournamentWeek(now, true);
    assert.equal((await store.overview(kevin)).week.resultsDay, false);
    for (let phase = 0; phase < 3; phase++) {
      for (const account of phase === 2 ? [kevin] : [kevin, other]) {
        const attempt = await store.start(account);
        assert.equal(attempt.phase, phase);
        await completeTournamentRound(db, store, attempt, account, now);
      }
      if (phase === 1) {
        now = scheduled.boundaries[1] + DAY;
        assert.equal((await store.overview(kevin)).player.canWithdraw, false);
        await assert.rejects(() => store.withdraw(kevin, { id: scheduled.id, phase }), /délai de désistement/);
      }
      if (phase === 2) assert.equal((await store.advance()).status, "open");
      now = scheduled.boundaries[phase + 1];
      await store.advance();
      if (phase < 2) {
        assert.equal((await store.overview(kevin)).rewards[phase + 1].total, phase === 0 ? 2 : 1);
        assert.equal((await store.overview(kevin)).rewards[phase + 2].total, 0);
      }
    }
    overview = await store.overview(kevin);
    assert.equal(overview.week.resultsDay, true);
    assert.equal(overview.history[0].podium[0].id, kevin.id);
    assert.equal(overview.history[0].end, scheduled.boundaries[3]);
    assert.deepEqual(overview.rewards.map(({ total }) => total), [5,2,1,1]);
    assert.equal(overview.tournamentWins, 1);
    assert.equal(overview.rewardEvents.length, 4);
    assert.equal((await db.query("SELECT count(*)::int AS total FROM tournament_events WHERE payload->>'category' = 'victories'")).rows[0].total, 0);
    await db.query(`INSERT INTO tournament_events (tournament_id,account_id,event_key,kind,created_at,payload)
      VALUES ($1,$2,'badge:victories:1','badge',$3,$4)`, [scheduled.id, kevin.id, now, { category: "victories", threshold: 1 }]);
    await assert.rejects(() => store.start(kevin), { status: 404 });
    now = Date.parse("2026-12-27T23:00:00Z");
    const next = await store.overview(kevin);
    assert.equal(next.week.resultsDay, false);
    assert.equal(next.next.number, 1);
    assert.equal(next.tournamentWins, 1);
    assert.equal(next.rewardEvents.length, 4);
    assert.ok(next.history.some(({ id }) => id === scheduled.id));
  } finally { await db.close(); }
});
