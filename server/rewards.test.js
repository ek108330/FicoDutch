const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { categories, thresholds } = require("../shared/rewards.json");
const { openDatabase } = require("./database");
const { createMatchStore, matchId } = require("./matchStore");
const { backfillRewards, createRewardStore } = require("./rewards");

async function setup(t, names, useBot = false) {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  const accounts = names.map((pseudo) => ({ id: randomUUID(), accountId: randomUUID(), pseudo }));
  for (const [index, account] of accounts.entries()) {
    await db.query("INSERT INTO accounts (id, handle, display_name, password_hash, is_demo_bot) VALUES ($1, $2, $2, '', $3)",
      [account.accountId, account.pseudo, useBot && index > 0]);
    await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [account.accountId]);
  }
  return { db, accounts, rewards: createRewardStore(db), matches: createMatchStore(db) };
}

const score = (account, base, points = base) => ({ id: account.id, base, score: points, left: false, remainingCards: 2 });
const at = 1_000_000_000;

test("les manches validées débloquent les 105 badges, une seule fois, avec une date et des compteurs uniques", async (t) => {
  const { db, accounts: [alice, bot], rewards, matches } = await setup(t, ["Alice", "Bot"], true);
  await backfillRewards(db, at);
  const hub = { id: randomUUID(), gameNumber: 1, players: [alice, bot] };
  const id = matchId(hub);
  await matches.register(hub, at - 3_600_000);
  for (let tier = 0; tier < 7; tier++) {
    for (const [category, { maximum }] of Object.entries(categories)) {
      await db.query(`INSERT INTO reward_totals VALUES ($1, $2, $3)
        ON CONFLICT (account_id, category) DO UPDATE SET total = EXCLUDED.total`,
      [alice.accountId, category === "duo" ? "duo_series" : category, thresholds[maximum][tier] - 1]);
    }
    const first = { number: tier * 5 + 1, announcer: alice.id, emptyHand: null,
      scores: [{ ...score(alice, 0), blackKingsInHand: 2 }, score(bot, 22)],
      activity: { firstDutch: true, cards: { [alice.id]: { discards: 2, exchanges: 1, blackKings: 1, duoSeries: 1, magnet: 1 } } } };
    const counter = { number: first.number + 1, announcer: bot.id, emptyHand: null, scores: [score(alice, 11), score(bot, 12, 22)] };
    const invalid = { ...counter, scores: [score(alice, 11), score(bot, 12)] };
    assert.equal(await matches.recordRounds(id, [first, invalid], at), null);
    assert.equal((await rewards.get(alice.accountId, true)).badges.length, tier * 15);
    const rounds = [first, counter, ...[2, 3, 4].map((offset) => ({
      number: first.number + offset, announcer: null, emptyHand: null, scores: [score(alice, 3), score(bot, 12)],
    }))];
    const [saved, duplicate] = await Promise.all([
      matches.recordRounds(id, rounds, at), matches.recordRounds(id, rounds, at),
    ]);
    assert.equal(saved.rewards.unlocked.length + duplicate.rewards.unlocked.length, 15);
    assert.ok([...saved.rewards.unlocked, ...duplicate.rewards.unlocked].every((badge) => badge.unlockedAt === at && !badge.historical));
    const earned = [...saved.rewards.unlocked, ...duplicate.rewards.unlocked];
    assert.deepEqual(earned.find(({ category }) => category === "first").round, { matchId: id, number: first.number });
    assert.deepEqual(earned.find(({ category }) => category === "counterDutch").round, { matchId: id, number: counter.number });
    assert.deepEqual(earned.find(({ category }) => category === "invincible").round, { matchId: id, number: first.number + 4 });
    const profile = await rewards.get(alice.accountId, true);
    assert.equal(profile.badges.length, (tier + 1) * 15);
    assert.ok(profile.badges.every((badge) => badge.unseen));
    const latest = profile.badges.find((badge) => badge.tier === tier && badge.category === "first");
    assert.deepEqual(latest.round, { matchId: id, number: first.number });
    for (const category of Object.keys(categories)) {
      assert.equal(profile.population[category][tier], 1);
    }
  }
  assert.deepEqual((await rewards.get(bot.accountId, true)).badges, []);
  await matches.finish(id, "interrupted");
  assert.equal(await matches.recordRounds(id, [
    { number: 36, announcer: null, emptyHand: null, scores: [score(alice, 0), score(bot, 8)] },
  ], at), null);
  assert.deepEqual(await rewards.markViewed(alice.accountId, [{ category: "wins", tier: 0 }, { category: "wins", tier: 2 }]), [
    { category: "wins", tier: 0 }, { category: "wins", tier: 2 },
  ]);
  assert.deepEqual(await rewards.markViewed(alice.accountId, [{ category: "wins", tier: 0 }]), []);
  const again = createRewardStore(db);
  assert.equal((await again.get(alice.accountId, true)).badges.filter(({ unseen }) => unseen).length, 103);
  assert.ok((await again.get(alice.accountId, false)).badges.every((badge) => !Object.hasOwn(badge, "unseen") && !Object.hasOwn(badge, "round")));
});

test("la reprise historique n’invente aucun exploit et se joue une seule fois", async (t) => {
  const { db, accounts: [alice, bob], rewards, matches } = await setup(t, ["Alice", "Bob"]);
  const hub = { id: randomUUID(), gameNumber: 1, players: [alice, bob] };
  const id = matchId(hub);
  await matches.register(hub, at - 600_000);
  // Les anciens enregistrements ne contenaient que le résultat numérique, le siège et l’état de départ.
  await db.query("INSERT INTO rated_rounds (match_id, number, scores) VALUES ($1, 1, $2), ($1, 2, $3)",
    [id, JSON.stringify([{ id: alice.id, score: 0, left: false }, { id: bob.id, score: 0, left: false }]),
      JSON.stringify([{ id: alice.id, score: 20, left: false }, { id: bob.id, score: 12, left: false }])]);
  await db.query("UPDATE matches SET ended_at = $2, report = $3 WHERE id = $1", [id, at, {
    status: "finished", rounds: 2,
    players: [{ id: alice.id, rounds: 2, wins: 1, dutchWon: 1, reactions: 3, penalties: 2 },
      { id: bob.id, rounds: 2, wins: 1, dutchWon: 0, reactions: 0 }],
  }]);
  await backfillRewards(db, at + 1);
  const original = await rewards.get(alice.accountId, true);
  assert.deepEqual(original.counters, { rounds: 2, perfect: 1, wins: 1, dutch: 1, discards: 3, magnet: 2 });
  assert.ok(original.badges.every(({ historical, unseen, unlockedAt }) => historical && unseen && unlockedAt === at + 1));
  assert.deepEqual((await rewards.get(bob.accountId, true)).counters, { rounds: 2, perfect: 1, wins: 1, overTen: 1 });
  assert.equal(original.population.rounds[0], 2);
  assert.equal(original.population.wins[0], 2);
  await backfillRewards(db, at + 10);
  assert.deepEqual(await rewards.get(alice.accountId, true), original);
  await db.query("INSERT INTO rated_rounds (match_id, number, scores) VALUES ($1, 3, $2)",
    [id, JSON.stringify([{ id: alice.id, score: 7, left: false }, { id: bob.id, score: 6, left: false }])]);
  await backfillRewards(db, at + 20);
  assert.equal((await rewards.get(alice.accountId, true)).counters.rounds, 3);
  assert.equal((await rewards.get(bob.accountId, true)).counters.wins, 2);
  assert.deepEqual(await backfillRewards(db, at + 30), []);
});

test("Duo conserve les anciens enregistrements à part et débloque Légende à 5 000 séries validées", async (t) => {
  const { db, accounts: [alice, bob], rewards, matches } = await setup(t, ["Alice", "Bob"]);
  const hub = { id: randomUUID(), gameNumber: 1, players: [alice, bob] };
  const id = matchId(hub);
  await matches.register(hub, at - 600_000);
  await db.query(`INSERT INTO reward_totals (account_id, category, total)
    VALUES ($1, 'duo', 1000), ($2, 'duo_series', 4998), ($2, 'discards', 9996)`,
    [alice.accountId, bob.accountId]);
  await db.query(`
    INSERT INTO reward_badges (account_id, category, tier, unlocked_at, viewed_at)
    VALUES ($1, 'duo', 0, $3, $3), ($1, 'duo', 2, $3, $3), ($1, 'duo', 4, $3, $3),
      ($1, 'duo', 6, $3, $3), ($2, 'duo', 6, $3, NULL)
  `, [alice.accountId, bob.accountId, at - 2]);
  assert.deepEqual((await rewards.get(alice.accountId, true)).badges, []);
  assert.deepEqual(await rewards.markViewed(alice.accountId, [{ category: "duo", tier: 0 }]), []);
  assert.deepEqual(await rewards.markViewed(bob.accountId, [{ category: "duo", tier: 6 }]), []);

  await backfillRewards(db, at - 1);
  const updated = await rewards.get(alice.accountId, true);
  assert.equal(updated.counters.duo, undefined);
  assert.deepEqual(updated.badges, []);
  assert.deepEqual(await backfillRewards(db, at), []);
  const { rows } = await db.query("SELECT earned_threshold FROM reward_badges WHERE account_id = $1 AND category = 'duo' AND tier = 6", [alice.accountId]);
  assert.deepEqual(rows, [{ earned_threshold: null }]);

  const round = (number) => ({ number, announcer: null, emptyHand: null, scores: [score(alice, 2), score(bob, 12)],
    activity: { cards: { [alice.id]: number === 1 ? { discards: 2, duo: 2 } : { discards: 1, duoSeries: 1 },
      [bob.id]: { discards: 2, duoSeries: 1 } } } });
  const before = await matches.recordRounds(id, [round(1)], at);
  assert.equal((await rewards.get(bob.accountId, true)).counters.duo, 4999);
  assert.ok(!before.rewards.unlocked.some(({ category, tier }) => category === "duo" && tier === 6));
  const after = await matches.recordRounds(id, [round(2)], at);
  const badge = after.rewards.unlocked.find(({ category, tier }) => category === "duo" && tier === 6);
  assert.deepEqual(badge, { accountId: bob.accountId, category: "duo", tier: 6, unlockedAt: at, historical: false,
    round: { matchId: id, number: 2 } });
  assert.equal((await rewards.get(bob.accountId, true)).counters.duo, 5000);
  const profile = await rewards.get(bob.accountId, true);
  assert.equal(profile.counters.discards, 10_000);
  assert.equal(profile.population.duo[6], 1);
  assert.equal(profile.badges.find(({ category, tier }) => category === "duo" && tier === 6).unseen, true);
  assert.ok(!(await rewards.get(alice.accountId, true)).badges.some(({ category, tier }) => category === "duo" && tier === 6));
  assert.equal((await rewards.get(alice.accountId, true)).counters.duo, undefined);
  assert.deepEqual(await rewards.markViewed(bob.accountId, [{ category: "duo", tier: 6 }]), [{ category: "duo", tier: 6 }]);
});

test("les séries historiques se poursuivent entre parties et une défaite conserve les séries déjà gagnées", async (t) => {
  const { db, accounts: [alice, bob], rewards, matches } = await setup(t, ["Alice", "Bob"]);
  const makeHub = () => ({ id: randomUUID(), gameNumber: 1, players: [alice, bob] });
  const previous = makeHub();
  await matches.register(previous, at - 7_200_000);
  const winningScores = [score(alice, 2), score(bob, 12)];
  for (let number = 1; number <= 9; number++) {
    await db.query("INSERT INTO rated_rounds (match_id, number, scores) VALUES ($1, $2, $3)",
      [matchId(previous), number, JSON.stringify(winningScores)]);
  }
  await backfillRewards(db, at - 1);
  const old = await rewards.get(alice.accountId, true);
  assert.equal(old.counters.domination, 9);
  assert.equal(old.counters.invincible, 1);
  assert.equal(old.counters.collector, undefined);
  assert.equal(old.badges.find(({ category }) => category === "invincible").historical, true);

  const current = makeHub();
  const id = matchId(current);
  await matches.register(current, at - 600_000);
  const record = (number, scores, activity) => ({
    number, scores, announcer: null, emptyHand: null, activity,
  });
  const invalid = record(1, [
    { ...score(alice, 0), blackKingsInHand: 2 }, { ...score(bob, 0), blackKingsInHand: 1 },
  ]);
  assert.equal(await matches.recordRounds(id, [invalid], at), null);
  const cards = { [alice.id]: { discards: 4, duoSeries: 2, magnet: 3 } };
  await matches.recordRounds(id, [
    record(1, winningScores, { cards }),
    record(2, winningScores),
    record(3, winningScores),
    record(4, [score(alice, 18), score(bob, 1)]),
    ...Array.from({ length: 4 }, (_, i) => record(i + 5, [score(alice, 3), score(bob, 12)])),
  ], at);
  const interim = await rewards.get(alice.accountId, true);
  assert.equal(interim.counters.invincible, 2);
  assert.equal(interim.counters.domination, 12);
  assert.equal(interim.counters.duo, 2);
  assert.equal(interim.counters.magnet, 3);
  await matches.recordRounds(id, [record(9, winningScores)], at);
  const finalReport = { rounds: 9, players: [
    { id: alice.id, rounds: 9, reactions: 3, penalties: 5 }, { id: bob.id, rounds: 9, reactions: 0, penalties: 0 },
  ], unfinished: { round: 10, reactions: 1, penalties: 2, discardsByPlayer: {
    [alice.id]: { discards: 2, duoSeries: 1 }, [bob.id]: { discards: 1, duoSeries: 1 },
  } } };
  await matches.finish(id, "interrupted", finalReport, at);
  const final = await rewards.get(alice.accountId, true);
  assert.equal(final.counters.invincible, 3);
  assert.equal(final.counters.domination, 13);
  assert.equal(final.counters.duo, 3);
  assert.equal(final.counters.discards, 6);
  const other = await rewards.get(bob.accountId, true);
  assert.equal(other.counters.discards, 1);
  assert.equal(other.counters.duo, undefined);
  assert.equal(final.counters.magnet, 5);
  assert.deepEqual(final.badges.find(({ category, tier }) => category === "invincible" && tier === 1).round, { matchId: id, number: 9 });
  await backfillRewards(db, at + 1);
  assert.deepEqual(await rewards.get(alice.accountId, true), final);
});

test("un point de reprise antérieur au score ne crédite pas deux fois la série", async (t) => {
  const { accounts: [alice, bob], rewards, matches } = await setup(t, ["Alice", "Bob"]);
  const hub = { id: randomUUID(), gameNumber: 1, players: [alice, bob] };
  const id = matchId(hub);
  await matches.register(hub, at - 600_000);
  const cards = { [alice.id]: { discards: 2, duoSeries: 1 } };
  await matches.checkpoint(id, 1, {
    rounds: 0, players: [{ id: alice.id, reactions: 1 }, { id: bob.id }],
    unfinished: { round: 1, discardsByPlayer: cards },
  });
  await matches.recordRounds(id, [{
    number: 1, announcer: null, emptyHand: null, scores: [score(alice, 2), score(bob, 12)], activity: { cards },
  }], at);
  await matches.finish(id, "interrupted", undefined, at);
  const { counters } = await rewards.get(alice.accountId, true);
  assert.equal(counters.discards, 2);
  assert.equal(counters.duo, 1);
});
