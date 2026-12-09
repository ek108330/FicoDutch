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

test("les manches validées débloquent les 70 badges, une seule fois, avec une date et des compteurs uniques", async (t) => {
  const { db, accounts: [alice, bot], rewards, matches } = await setup(t, ["Alice", "Bot"], true);
  await backfillRewards(db, at);
  const hub = { id: randomUUID(), gameNumber: 1, players: [alice, bot] };
  const id = matchId(hub);
  await matches.register(hub, at - 600_000);
  for (let tier = 0; tier < 7; tier++) {
    for (const [category, { maximum }] of Object.entries(categories)) {
      await db.query(`INSERT INTO reward_totals VALUES ($1, $2, $3)
        ON CONFLICT (account_id, category) DO UPDATE SET total = EXCLUDED.total`,
      [alice.accountId, category, thresholds[maximum][tier] - 1]);
    }
    const first = { number: tier * 2 + 1, announcer: alice.id, emptyHand: null, scores: [score(alice, 0), score(bot, 22)],
      activity: { firstDutch: true, cards: { [alice.id]: { discards: 1, exchanges: 1, blackKings: 1 } } } };
    const counter = { number: first.number + 1, announcer: bot.id, emptyHand: null, scores: [score(alice, 11), score(bot, 12, 22)] };
    const invalid = { ...counter, scores: [score(alice, 11), score(bot, 12)] };
    assert.equal(await matches.recordRounds(id, [first, invalid], at), null);
    assert.equal((await rewards.get(alice.accountId, true)).badges.length, tier * 10);
    const [saved, duplicate] = await Promise.all([
      matches.recordRounds(id, [first, counter], at), matches.recordRounds(id, [first, counter], at),
    ]);
    assert.equal(saved.rewards.unlocked.length + duplicate.rewards.unlocked.length, 10);
    assert.ok([...saved.rewards.unlocked, ...duplicate.rewards.unlocked].every((badge) => badge.unlockedAt === at && !badge.historical));
    const earned = [...saved.rewards.unlocked, ...duplicate.rewards.unlocked];
    assert.deepEqual(earned.find(({ category }) => category === "first").round, { matchId: id, number: first.number });
    assert.deepEqual(earned.find(({ category }) => category === "counterDutch").round, { matchId: id, number: counter.number });
    const profile = await rewards.get(alice.accountId, true);
    assert.equal(profile.badges.length, (tier + 1) * 10);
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
    { number: 15, announcer: null, emptyHand: null, scores: [score(alice, 0), score(bot, 8)] },
  ], at), null);
  assert.deepEqual(await rewards.markViewed(alice.accountId, [{ category: "wins", tier: 0 }, { category: "wins", tier: 2 }]), [
    { category: "wins", tier: 0 }, { category: "wins", tier: 2 },
  ]);
  assert.deepEqual(await rewards.markViewed(alice.accountId, [{ category: "wins", tier: 0 }]), []);
  const again = createRewardStore(db);
  assert.equal((await again.get(alice.accountId, true)).badges.filter(({ unseen }) => unseen).length, 68);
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
    players: [{ id: alice.id, rounds: 2, wins: 1, dutchWon: 1, reactions: 3 },
      { id: bob.id, rounds: 2, wins: 1, dutchWon: 0, reactions: 0 }],
  }]);
  await backfillRewards(db, at + 1);
  const original = await rewards.get(alice.accountId, true);
  assert.deepEqual(original.counters, { rounds: 2, perfect: 1, wins: 1, dutch: 1, discards: 3 });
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
