const { tournamentNotifications } = require("../shared/tournamentNotifications.ts");
const { categories, thresholds } = require("../shared/rewards.json");
const { uuidPattern } = require("./accounts");
const { createReadCache } = require("./readCache");
const rewardReads = new WeakMap();

function invalidateRewardReads(db, ids, populationChanged) {
  const reads = rewardReads.get(db);
  if (!reads) return;
  for (const id of ids) reads.profiles.delete(id);
  if (populationChanged) reads.population.clear();
}

// Reaction-only counts have no discard order. Keep their stored records distinct from verified series.
const duoSeriesCategory = "duo_series";
const storedCategory = (category) => category === "duo" ? duoSeriesCategory : category;
const publicCategory = (category) => category === duoSeriesCategory ? "duo" : category;
const tiers = Object.entries(categories).flatMap(([category, { maximum }]) =>
  thresholds[maximum].map((threshold, tier) => ({ category: storedCategory(category), tier, threshold })));
const tierDefinitions = JSON.stringify(tiers);
const validReward = (badge) => badge && typeof badge.category === "string" && Object.hasOwn(categories, badge.category) &&
  Number.isInteger(badge.tier) && badge.tier >= 0 && badge.tier < thresholds[categories[badge.category].maximum].length;

function badgeView(row, owner = false) {
  return {
    category: publicCategory(row.category), tier: row.tier, unlockedAt: Number(row.unlocked_at), historical: row.historical,
    ...(owner && row.match_id && { round: { matchId: row.match_id, number: row.round_number } }),
  };
}

async function unlockTiers(tx, ids, at, round, historical = !round) {
  const { rows } = await tx.query(`
    INSERT INTO reward_badges (account_id, category, tier, unlocked_at, historical, match_id, round_number, earned_threshold)
    SELECT t.account_id, t.category, d.tier, $3, $4, $5, $6, d.threshold
    FROM reward_totals t
    JOIN jsonb_to_recordset($2::jsonb) d(category text, tier smallint, threshold bigint) USING (category)
    WHERE t.account_id = ANY($1::uuid[]) AND t.total >= d.threshold
    ORDER BY t.account_id, t.category, d.tier
    ON CONFLICT (account_id, category, tier) DO NOTHING
    RETURNING *
  `, [ids, tierDefinitions, at, historical, round?.matchId ?? null, round?.number ?? null]);
  return rows.map((row) => ({ accountId: row.account_id, ...badgeView(row, true) }));
}

const winRunSize = 5;

function rewardCardCounts(value) {
  const clean = (key) => Number.isSafeInteger(value?.[key]) && value[key] >= 0 && value[key] <= 10_000 ? value[key] : 0;
  const exchanges = clean("exchanges");
  const discards = clean("discards");
  return { discards, exchanges, blackKings: Math.min(exchanges, clean("blackKings")),
    duo: Math.min(Math.floor(discards / 2), clean("duoSeries")), magnet: clean("magnet") };
}

function roundOutcome(scores, historical = false) {
  const [best, second] = scores.map(({ score }) => score).sort((a, b) => a - b);
  const leaders = scores.filter(({ score }) => score === best);
  const zeroTie = best === 0 && leaders.length > 1;
  const unknownTie = zeroTie && leaders.some(({ remainingCards }) => remainingCards === undefined);
  const fewest = zeroTie && !unknownTie ? Math.min(...leaders.map(({ remainingCards }) => remainingCards)) : null;
  const winners = new Set(historical && unknownTie ? [] : leaders
    .filter(({ left, remainingCards }) => !left && (fewest === null || remainingCards === fewest))
    .map(({ id }) => id));
  return { winners, largeMargin: second - best >= 10 };
}

async function addTotals(tx, credited) {
  if (!credited.length) return [];
  await tx.query(`
    INSERT INTO reward_totals (account_id, category, total)
    SELECT account_id, category, sum(total)
    FROM jsonb_to_recordset($1::jsonb) AS d(account_id uuid, category text, total bigint)
    GROUP BY account_id, category
    ORDER BY account_id, category
    ON CONFLICT (account_id, category) DO UPDATE SET total = reward_totals.total + EXCLUDED.total
  `, [JSON.stringify(credited)]);
  return [...new Set(credited.map(({ account_id }) => account_id))];
}

function credits(account_id, activity) {
  return Object.entries(activity).flatMap(([category, total]) =>
    total ? [{ account_id, category: storedCategory(category), total }] : []);
}

async function recordRoundRewards(tx, matchId, round, seats, humans, at) {
  const { winners, largeMargin } = roundOutcome(round.scores);
  const participants = round.scores.filter(({ id }) => humans.has(seats.get(id).account_id));
  if (!participants.length) return { updated: [], unlocked: [] };
  const { rows } = await tx.query(`
    UPDATE player_stats s SET reward_win_run = CASE WHEN r.won THEN (s.reward_win_run + 1) % $2::int ELSE 0 END
    FROM jsonb_to_recordset($1::jsonb) AS r(account_id uuid, won boolean)
    WHERE r.account_id = s.account_id
    RETURNING s.account_id, s.reward_win_run
  `, [JSON.stringify(participants.map(({ id }) => ({ account_id: seats.get(id).account_id, won: winners.has(id) }))), winRunSize]);
  const streaks = new Map(rows.map(({ account_id, reward_win_run }) => [account_id, reward_win_run]));
  const credited = participants.flatMap(({ id, left, score, blackKingsInHand }) => {
    const accountId = seats.get(id).account_id;
    const cards = rewardCardCounts(round.activity?.cards?.[id]);
    if (left) {
      const { discards, duo, magnet } = cards;
      return credits(accountId, { discards, duo, magnet });
    }
    const won = winners.has(id);
    const dutch = won && round.announcer === id;
    return credits(accountId, {
      rounds: 1, wins: Number(won), dutch: Number(dutch),
      counterDutch: Number(won && round.announcer !== null && round.announcer !== id),
      perfect: Number(score === 0), overTen: Number(won && score > 10),
      first: Number(dutch && round.activity?.firstDutch === true),
      collector: Number(blackKingsInHand === 2), domination: Number(won && largeMargin),
      invincible: Number(won && streaks.get(accountId) === 0),
      ...cards,
    });
  });
  const updated = await addTotals(tx, credited);
  if (!updated.length) return { updated, unlocked: [] };
  return { updated, unlocked: await unlockTiers(tx, updated, at, { matchId, number: round.number }) };
}

async function backfillOriginalRewards(db, at) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(`
      WITH imported AS (
        UPDATE rated_rounds SET rewards_counted = true WHERE NOT rewards_counted
        RETURNING match_id, number, scores
      ), scores AS (
        SELECT rr.match_id, s.id AS seat, s.score, s."left",
          min(s.score) OVER rounds AS best, count(*) OVER ties AS tied
        FROM imported rr
        CROSS JOIN LATERAL jsonb_to_recordset(rr.scores) s(id uuid, score integer, "left" boolean)
        WINDOW rounds AS (PARTITION BY rr.match_id, rr.number),
          ties AS (PARTITION BY rr.match_id, rr.number, s.score)
      ), audited AS (
        SELECT s.match_id, s.seat, seats.account_id, count(*) AS entries, count(*) FILTER (WHERE NOT s."left") AS played,
          count(*) FILTER (WHERE NOT s."left" AND s.score = 0) AS perfect,
          count(*) FILTER (WHERE NOT s."left" AND s.score = s.best AND (s.score > 0 OR s.tied = 1)) AS wins,
          count(*) FILTER (WHERE NOT s."left" AND s.score = s.best AND s.score > 10) AS over_ten
        FROM scores s JOIN match_seats seats ON seats.match_id = s.match_id AND seats.seat_id = s.seat
        JOIN accounts a ON a.id = seats.account_id AND NOT a.is_demo_bot
        GROUP BY s.match_id, s.seat, seats.account_id
      ), verified AS (
        SELECT a.*, greatest(a.wins, least(coalesce(p.wins, 0), a.played)) AS confirmed_wins,
          p."dutchWon" AS dutch_wins, p.reactions, m.report->>'status' AS status
        FROM audited a JOIN matches m ON m.id = a.match_id
        LEFT JOIN LATERAL jsonb_to_recordset(m.report->'players') p(id uuid, rounds integer, wins integer, "dutchWon" integer, reactions integer)
          ON m.ended_at IS NOT NULL AND a.seat = p.id AND a.played = a.entries AND p.rounds = a.played
      )
      INSERT INTO reward_totals (account_id, category, total)
      SELECT v.account_id, counts.category, sum(counts.total)
      FROM verified v CROSS JOIN LATERAL (VALUES
        ('rounds', v.played), ('wins', v.confirmed_wins),
        ('dutch', least(coalesce(v.dutch_wins, 0), v.confirmed_wins)), ('perfect', v.perfect), ('overTen', v.over_ten),
        ('discards', CASE WHEN v.status = 'finished' THEN coalesce(v.reactions, 0) ELSE 0 END)
      ) counts(category, total)
      WHERE counts.total > 0
      GROUP BY v.account_id, counts.category
      ORDER BY v.account_id, counts.category
      ON CONFLICT (account_id, category) DO UPDATE SET total = reward_totals.total + EXCLUDED.total
      RETURNING account_id
    `);
    const updated = [...new Set(rows.map(({ account_id }) => account_id))];
    if (updated.length) await unlockTiers(tx, updated, at);
    return updated;
  });
}

async function backfillRoundAchievements(db, at) {
  return db.transaction(async (tx) => {
    // Share the account locks used by live round registration before replaying the win streaks.
    const { rows: accounts } = await tx.query(`
      SELECT s.account_id
      FROM player_stats s JOIN accounts a ON a.id = s.account_id
      WHERE NOT a.is_demo_bot AND EXISTS (
        SELECT 1 FROM match_seats seat JOIN rated_rounds r USING (match_id)
        WHERE seat.account_id = s.account_id AND NOT r.extended_rewards_counted
      )
      ORDER BY s.account_id FOR UPDATE OF s
    `);
    const ids = accounts.map(({ account_id }) => account_id);
    const { rows: imported } = await tx.query(`
      UPDATE rated_rounds SET extended_rewards_counted = true
      WHERE NOT extended_rewards_counted
      AND EXISTS (SELECT 1 FROM match_seats s WHERE s.match_id = rated_rounds.match_id AND s.account_id = ANY($1::uuid[]))
      RETURNING match_id, number
    `, [ids]);
    if (!imported.length) return [];
    const { rows } = await tx.query(`
      SELECT r.match_id, r.number, r.scores, jsonb_object_agg(s.seat_id, s.account_id) AS accounts
      FROM match_seats s JOIN rated_rounds r USING (match_id) JOIN matches m ON m.id = r.match_id
      WHERE s.account_id = ANY($1::uuid[])
      GROUP BY r.match_id, r.number, m.started_at
      ORDER BY coalesce(r.recorded_at, (
        SELECT min(e.at) FROM round_rating_entries e WHERE e.match_id = r.match_id AND e.number = r.number
      ), m.started_at), m.started_at, r.match_id, r.number
    `, [ids]);
    const importedRounds = new Set(imported.map(({ match_id, number }) => `${match_id}/${number}`));
    const streaks = new Map(ids.map((id) => [id, { run: 0, completed: 0 }]));
    const credited = [];
    for (const { match_id, number, scores, accounts } of rows) {
      const { winners, largeMargin } = roundOutcome(scores, true);
      const newRound = importedRounds.has(`${match_id}/${number}`);
      for (const { id, left, blackKingsInHand } of scores) {
        const accountId = accounts[id];
        const streak = streaks.get(accountId);
        if (!streak) continue;
        const won = winners.has(id);
        streak.run = won ? (streak.run + 1) % winRunSize : 0;
        if (won && !streak.run) streak.completed++;
        if (newRound && !left) credited.push(...credits(accountId, {
          domination: Number(won && largeMargin), collector: Number(blackKingsInHand === 2),
        }));
      }
    }
    await tx.query(`
      UPDATE player_stats s SET reward_win_run = d.run
      FROM jsonb_to_recordset($1::jsonb) d(account_id uuid, run smallint)
      WHERE s.account_id = d.account_id
    `, [JSON.stringify([...streaks].map(([account_id, { run }]) => ({ account_id, run })))]);
    await tx.query(`
      INSERT INTO reward_totals (account_id, category, total)
      SELECT d.account_id, 'invincible', d.completed
      FROM jsonb_to_recordset($1::jsonb) d(account_id uuid, completed bigint)
      WHERE d.completed > 0
      ON CONFLICT (account_id, category) DO UPDATE SET total = greatest(reward_totals.total, EXCLUDED.total)
    `, [JSON.stringify([...streaks].map(([account_id, { completed }]) => ({ account_id, completed })))]);
    await addTotals(tx, credited);
    await unlockTiers(tx, ids, at);
    return ids;
  });
}

async function reconcileArchivedActions(tx, at, matchId = null) {
  // An interruption checkpoint may predate a rated round. Credit its cards only if the round was never rated.
  const { rows } = await tx.query(`
    WITH imported AS (
      UPDATE matches SET reward_actions_counted = true
      WHERE NOT reward_actions_counted AND ended_at IS NOT NULL AND report IS NOT NULL
        AND ($1::text IS NULL OR id = $1)
      RETURNING id, report
    ), recorded AS (
      SELECT r.match_id, action.key AS seat,
        sum((action.value->>'magnet')::integer) AS magnet
      FROM imported m JOIN rated_rounds r ON r.match_id = m.id
      CROSS JOIN LATERAL jsonb_each(r.reward_actions) action
      GROUP BY r.match_id, action.key
    )
    SELECT s.account_id, coalesce((unfinished.cards->>'discards')::integer, 0) AS discards,
      coalesce((unfinished.cards->>'duoSeries')::integer, 0) AS duo,
      greatest(0, p.penalties - coalesce(r.magnet, 0))::int AS magnet
    FROM imported m
    CROSS JOIN LATERAL jsonb_to_recordset(m.report->'players') p(id uuid, penalties integer)
    JOIN match_seats s ON s.match_id = m.id AND s.seat_id = p.id
    JOIN accounts a ON a.id = s.account_id AND NOT a.is_demo_bot
    LEFT JOIN recorded r ON r.match_id = m.id AND r.seat = p.id::text
    LEFT JOIN LATERAL (
      SELECT m.report->'unfinished'->'discardsByPlayer'->p.id::text AS cards
      WHERE NOT EXISTS (
        SELECT 1 FROM rated_rounds rated WHERE rated.match_id = m.id
          AND rated.number = coalesce((m.report->'unfinished'->>'gameRound')::integer, (m.report->'unfinished'->>'round')::integer)
      )
    ) unfinished ON true
  `, [matchId]);
  const updated = await addTotals(tx, rows.flatMap(({ account_id, ...activity }) => credits(account_id, activity)));
  const unlocked = updated.length ? await unlockTiers(tx, updated, at, undefined, matchId === null) : [];
  return { updated, unlocked };
}

async function backfillRewards(db, at = Date.now()) {
  const original = await backfillOriginalRewards(db, at);
  const rounds = await backfillRoundAchievements(db, at);
  const { updated } = await db.transaction((tx) => reconcileArchivedActions(tx, at));
  const affected = [...new Set([...original, ...rounds, ...updated])];
  if (affected.length) invalidateRewardReads(db, affected, true);
  return affected;
}

function createRewardStore(db) {
  if (!rewardReads.has(db)) rewardReads.set(db, {
    profiles: createReadCache({ maxEntries: 2048, ttlMs: 15_000 }),
    population: createReadCache({ maxEntries: 1, ttlMs: 60_000 }),
  });
  const { profiles, population } = rewardReads.get(db);

  async function readProfile(id) {
    const { rows: [profile] } = await db.query(`
      WITH current_badges AS (SELECT * FROM reward_badges WHERE category <> 'duo')
      SELECT
        coalesce((SELECT jsonb_object_agg(category, total) FROM reward_totals WHERE account_id = $1 AND category <> 'duo'), '{}') AS counters,
        coalesce((SELECT jsonb_agg(b ORDER BY category, tier) FROM current_badges b WHERE account_id = $1), '[]') AS badges
      FROM accounts WHERE id = $1
    `, [id]);
    return profile;
  }

  async function readPopulation() {
    const { rows } = await db.query(`
      SELECT category, tier, count(*) AS players FROM reward_badges WHERE category <> 'duo' GROUP BY category, tier
    `);
    const counts = {};
    for (const { category: stored, tier, players } of rows) {
      const category = publicCategory(stored);
      if (validReward({ category, tier })) (counts[category] ??= Array(thresholds[categories[category].maximum].length).fill(0))[tier] = Number(players);
    }
    return counts;
  }

  async function get(id, owner) {
    const [result, counts] = await Promise.all([
      profiles.get(id, () => readProfile(id)),
      population.get("all", readPopulation),
    ]);
    if (!result) return null;
    return {
      counters: Object.fromEntries(Object.entries(result.counters).map(([category, total]) => [publicCategory(category), total])),
      population: counts,
      badges: result.badges.map((row) => ({ ...badgeView(row, owner), ...(owner && { unseen: row.viewed_at === null && (tournamentNotifications || !row.match_id?.startsWith("tournoi:")) }) })).filter(validReward),
    };
  }

  async function markViewed(id, badges) {
    const { rows } = await db.query(`
      UPDATE reward_badges b SET viewed_at = $3
      FROM jsonb_to_recordset($2::jsonb) d(category text, tier smallint)
      WHERE b.account_id = $1 AND b.category = d.category AND b.tier = d.tier AND b.viewed_at IS NULL
      RETURNING b.category, b.tier
    `, [id, JSON.stringify(badges.map(({ category, tier }) => ({ category: storedCategory(category), tier }))), Date.now()]);
    if (rows.length) profiles.delete(id);
    return rows.map(({ category, tier }) => ({ category: publicCategory(category), tier }));
  }

  return { get, markViewed };
}

function mountRewardRoutes(app, store, readAccount, acceptsOrigin, notifyViewed) {
  app.get("/api/players/:id/rewards", async (request, response) => {
    const { id } = request.params;
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    const rewards = uuidPattern.test(id) && await store.get(id, session?.account.id === id);
    if (!rewards) return response.status(404).json({ error: "Ce profil est introuvable." });
    response.json(rewards);
  });
  app.post("/api/account/rewards/seen", async (request, response) => {
    if (!request.headers.origin || !acceptsOrigin(request.headers.origin)) return response.sendStatus(403);
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour consulter tes médailles." });
    const badges = request.body?.badges;
    if (!Array.isArray(badges) || badges.length > tiers.length || !badges.every(validReward)) {
      return response.status(400).json({ error: "Médailles invalides." });
    }
    const viewed = await store.markViewed(session.account.id, badges);
    if (viewed.length) notifyViewed(session.account.id, viewed);
    response.json({ viewed });
  });
}

module.exports = { recordRoundRewards, rewardCardCounts, backfillRewards, reconcileArchivedActions, createRewardStore,
  invalidateRewardReads, mountRewardRoutes };
