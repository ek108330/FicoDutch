const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, randomBytes, randomUUID, sign } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { openDatabase } = require("./database");
const { createTournamentStore } = require("./tournamentStore");
const { defaults, tournamentWeek } = require("./tournamentRules");
const { canPlayTournament, tournamentOptions } = require("./tournaments");
const { signPermit, readPermit } = require("./tournamentLocal");
const {
  newTournamentRun, playTournamentRun, localTournamentResult, replayTournament,
} = require("../client/src/game/localTournament.ts");
const { tournamentEngineVersion } = require("../shared/tournamentLocalProtocol.ts");

function proofFor(permit) {
  let run = newTournamentRun(permit);
  let elapsed = 0;
  const actions = [];
  for (let steps = 0; steps < 400 && run.state.game.phase !== "results"; steps++) {
    const { game } = run.state;
    let action;
    if (game.phase === "playing" && game.currentPlayerId === permit.player.id && !game.turn.finalReaction &&
        !game.turn.completed && !game.turn.power) {
      if (!game.dutch && !game.turn.dutchArmed) action = { kind: "dutch-intent", enabled: true };
      else if (!game.turn.drawnCard && game.drawPile.length) action = { kind: "draw", source: "deck" };
      else if (game.turn.drawnCard) action = { kind: "discard" };
    }
    if (action) {
      const command = { type: "turn-action", roundNumber: permit.number, clockVersion: 1, turnNumber: game.turn.number, action };
      const advanced = playTournamentRun(permit, run, elapsed + 10, command);
      if (advanced.accepted) {
        elapsed += 10;
        actions.push({ at: elapsed, command });
        run = advanced.run;
        continue;
      }
    }
    const { due } = playTournamentRun(permit, run, elapsed);
    if (due === null) break;
    elapsed = due;
    // Saving and restoring a local checkpoint may happen at any timer or action boundary.
    run = JSON.parse(JSON.stringify(playTournamentRun(permit, run, elapsed).run));
  }
  assert.equal(run.state.game.phase, "results");
  return { proof: { actions, elapsed, outcome: "normal" }, result: localTournamentResult(permit, run).result };
}

function device() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    key: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    receipt(token, proof) {
      const journal = JSON.stringify(proof);
      const signature = sign("sha256", Buffer.from(`${token}\n${journal}`), {
        key: privateKey, dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      return { token, journal, signature };
    },
  };
}

test("l’ouverture publique hors ligne s’applique aux nouvelles éditions et aux comptes hors essai", async () => {
  const activation = "2026-12-13T23:00:00Z";
  const env = { TOURNAMENT_PUBLIC_FROM: "2026-12-06T23:00:00Z", TOURNAMENT_OFFLINE_PUBLIC_FROM: activation };
  assert.throws(() => tournamentOptions(env), /clé de signature/);
  const key = randomBytes(32).toString("base64url");
  assert.throws(() => tournamentOptions({ ...env, TOURNAMENT_OFFLINE_KEY: key,
    TOURNAMENT_OFFLINE_PUBLIC_FROM: "2026-12-14T01:00:00Z" }), /lundi à minuit/);
  const publicOptions = tournamentOptions({ ...env, TOURNAMENT_OFFLINE_KEY: key });
  let now = Date.parse(activation) - 30_000;
  const db = await openDatabase({ local: "memory://", url: "" });
  const account = { id: randomUUID(), name: "PublicTest" };
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    await db.query("INSERT INTO accounts (id,handle,display_name,password_hash) VALUES ($1,$2,$2,'test')", [account.id, account.name]);
    const options = { ...publicOptions, newCalendarFrom: "2026-W50", time: () => now,
      allowedId: (id) => canPlayTournament(publicOptions, id, now) };
    const store = createTournamentStore(db, options);
    const previous = await store.advance();
    assert.equal(previous.config.offlinePilot, undefined);
    const testDevice = device();
    await assert.rejects(() => store.prepareLocal(account, testDevice.key, tournamentEngineVersion), /indisponible/);
    now = Date.parse(activation) + 1_000;
    const opened = await store.advance();
    assert.equal(opened.config.offlinePilot, true);
    assert.equal(publicOptions.ids.has(account.id), false);
    assert.equal(canPlayTournament(publicOptions, null, now), false);
    assert.equal((await store.overview(account)).next.execution, "local");
    const { permits } = await store.prepareLocal(account, testDevice.key, tournamentEngineVersion);
    assert.equal(permits[0].permit.player.id, account.id);
    assert.equal(permits[0].permit.number, 1);
    const { rows } = await db.query("SELECT config FROM weekly_tournaments WHERE id = $1", [previous.id]);
    assert.equal(rows[0].config.offlinePilot, undefined);
  } finally { await db.close(); }
});

test("les cinq tailles de table partagent le résultat entre exécution locale, pauses et rejeu", () => {
  const now = Date.parse("2026-12-15T10:00:00Z");
  const calendar = tournamentWeek(now);
  const week = { id: calendar.id, phase: 0, config: { ...defaults, ...calendar } };
  const account = { id: randomUUID(), name: "Kevin" };
  const key = randomBytes(32);
  for (let index = 0; index < 50; index++) {
    const { permit, token } = signPermit(week, account, index % 5 + 1, now, key);
    assert.deepEqual(readPermit(token, key), permit);
    assert.equal(readPermit(token, randomBytes(32)), null);
    const { proof, result } = proofFor(permit);
    assert.deepEqual(localTournamentResult(permit, replayTournament(permit, proof)).result, result);
    assert.throws(() => replayTournament(permit, { ...proof, actions: [{ at: 0, command: proof.actions[0]?.command }] }));
  }
});

test("les autorisations verrouillent les appareils et l’ordre, et les crédits arrivent une seule fois après l’échéance", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  const account = { id: randomUUID(), name: "Kevin" };
  const android = device();
  const other = device();
  const offlineKey = randomBytes(32);
  let now = Date.parse("2026-12-08T10:00:00Z");
  const config = { offlinePilot: true };
  const options = { offlineKey, time: () => now, schedule: () => config, allowedId: () => true };
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    await db.query("INSERT INTO accounts (id,handle,display_name,password_hash) VALUES ($1,$2,$2,'test')", [account.id, account.name]);
    await db.query("INSERT INTO player_stats (account_id,rn) VALUES ($1,95)", [account.id]);
    const store = createTournamentStore(db, options);
    const week = await store.advance();
    assert.equal(week.config.offlinePilot, true);
    assert.equal((await store.overview(account)).player.registered, false);
    const { permits: [first, second, third] } = await store.prepareLocal(account, android.key, tournamentEngineVersion);
    assert.equal((await store.overview(account)).player.registered, true);
    assert.equal((await store.prepareLocal(account, android.key, tournamentEngineVersion)).permits[0].token, first.token);
    await assert.rejects(() => store.prepareLocal(account, other.key, tournamentEngineVersion), /autre appareil/);
    await assert.rejects(() => store.start(account), /réservée/);
    now += 1_800_000;
    const firstJournal = proofFor(first.permit).proof;
    const firstReceipt = android.receipt(first.token, firstJournal);
    const thirdReceipt = android.receipt(third.token, { outcome: "disconnected", actions: [], elapsed: 0 });
    await assert.rejects(() => store.receiveLocal(account, thirdReceipt), /précédente/);
    await assert.rejects(() => store.receiveLocal(account, other.receipt(first.token, firstJournal)), /indisponible/);
    const [one, duplicated] = await Promise.all([store.receiveLocal(account, firstReceipt), store.receiveLocal(account, firstReceipt)]);
    assert.equal(one.status, "official");
    assert.equal(duplicated.status, "official");
    const secondJournal = proofFor(second.permit).proof;
    const deadline = week.config.boundaries[1];
    now = deadline + 6_000;
    // Simulate a durable inbox receipt and a restart before the replay worker could run.
    await db.query(`UPDATE tournament_local_permits SET received_at=$2, official=true, journal=$3, outcome='normal', status='received' WHERE id=$1`,
      [second.permit.id, deadline - 1, secondJournal]);
    assert.equal((await store.advance()).status, "open");
    const restarted = createTournamentStore(db, options);
    assert.equal((await restarted.recover()).status, "cancelled");
    assert.equal((await restarted.attempt(second.permit.id, account.id)).status, "normal");
    const { permits } = await store.prepareLocal(account, android.key, tournamentEngineVersion).catch(() => ({ permits: [] }));
    assert.deepEqual(permits, []);
    assert.equal((await restarted.receiveLocal(account, thirdReceipt)).status, "late");
    assert.equal((await restarted.classicStats(account.id)).rounds, 2);
    assert.equal((await restarted.roundTotals()).roundsTotal, 2);
    assert.equal((await db.query("SELECT rn FROM player_stats WHERE account_id=$1", [account.id])).rows[0].rn, 95);
  } finally { await db.close(); }
});

test("une manche normale tardive validée crédite les statistiques classiques sans altérer le classement figé", async () => {
  const db = await openDatabase({ local: "memory://", url: "" });
  const offlineKey = randomBytes(32);
  const account = { id: randomUUID(), name: "Kevin" };
  const android = device();
  let now = Date.parse("2026-12-08T10:00:00Z");
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    await db.query("INSERT INTO accounts (id,handle,display_name,password_hash) VALUES ($1,$2,$2,'test')", [account.id, account.name]);
    const store = createTournamentStore(db, { offlineKey, time: () => now,
      schedule: () => ({ offlinePilot: true, onlineRounds: [[2], [], []] }), allowedId: () => true });
    const week = await store.advance();
    const { permits } = await store.prepareLocal(account, android.key, tournamentEngineVersion);
    assert.equal(permits.length, 1, "une manche réservée au serveur bloque la réservation des suivantes");
    const [attempt] = permits;
    const { proof } = proofFor(attempt.permit);
    now = week.config.boundaries[1] + 8_000;
    const before = await store.advance();
    assert.equal(before.status, "cancelled");
    const receipt = android.receipt(attempt.token, proof);
    const saved = await store.receiveLocal(account, receipt);
    assert.equal(saved.status, "late");
    assert.equal((await store.receiveLocal(account, receipt)).status, "late");
    assert.equal((await store.classicStats(account.id)).rounds, 1);
    assert.equal(Number((await db.query("SELECT total FROM reward_totals WHERE account_id=$1 AND category='rounds'", [account.id])).rows[0].total), 1);
    assert.ok((await db.query("SELECT 1 FROM reward_badges WHERE account_id=$1 AND match_id=$2", [account.id, `tournoi:${attempt.permit.id}`])).rows.length);
    assert.equal((await store.roundTotals()).roundsTotal, 1);
    assert.deepEqual((await store.advance()).standings, before.standings);
    await assert.rejects(() => store.attempt(attempt.permit.id, account.id), /indisponible/);
    assert.equal((await db.query("SELECT * FROM tournament_reward_totals")).rows.length, 0);
  } finally { await db.close(); }
});

test("un journal Android obligatoire déjà autorisé qualifie pendant le repêchage sans modifier le classement", async (t) => {
  const db = await openDatabase({ local: "memory://", url: "" });
  t.after(() => db.close());
  const account = { id: randomUUID(), name: "Kevin" };
  const android = device();
  const offlineKey = randomBytes(32);
  let now = Date.parse("2026-12-15T10:00:00Z");
  await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
  await db.query("INSERT INTO accounts (id,handle,display_name,password_hash) VALUES ($1,$2,$2,'test')", [account.id, account.name]);
  const store = createTournamentStore(db, { offlineKey, time: () => now,
    schedule: () => ({ minimum: 1, maximum: 3, offlinePilot: true }), allowedId: () => true });
  const week = await store.advance();
  const { permits: [mandatory, optional] } = await store.prepareLocal(account, android.key, tournamentEngineVersion);
  const { proof } = proofFor(mandatory.permit);
  const deadline = week.config.boundaries[1];
  now = deadline + 8_000;
  const frozen = await store.advance();
  assert.equal(frozen.rescues[0].qualified, 0);
  assert.deepEqual((await store.prepareLocal(account, android.key, tournamentEngineVersion)).permits, [mandatory]);
  const receipt = android.receipt(mandatory.token, proof);
  assert.equal((await store.receiveLocal(account, receipt)).status, "official");
  assert.equal((await store.receiveLocal(account, receipt)).status, "official");
  assert.equal((await store.overview(account)).week.phase, 1);
  assert.equal((await store.overview(account)).phaseOutcome.horsClassement, true);
  assert.equal(await store.hasLocalPermit(optional.permit.id, account.id), false);
  assert.equal((await store.receiveLocal(account, android.receipt(optional.token, proofFor(optional.permit).proof))).status, "late");
  assert.deepEqual((await store.advance()).standings, frozen.standings);
});
