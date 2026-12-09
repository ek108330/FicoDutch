const { categories, thresholds } = require("../shared/rewards.json");
const { uuidPattern } = require("./accounts");

const tiers = Object.entries(categories).flatMap(([category, { maximum }]) =>
  thresholds[maximum].map((threshold, tier) => ({ category, tier, threshold })));
const tierDefinitions = JSON.stringify(tiers);
const validReward = (badge) => badge && typeof badge.category === "string" && Object.hasOwn(categories, badge.category) &&
  Number.isInteger(badge.tier) && badge.tier >= 0 && badge.tier < thresholds[categories[badge.category].maximum].length;

const badgeView = (row, owner = false) => ({
  category: row.category, tier: row.tier, unlockedAt: Number(row.unlocked_at), historical: row.historical,
  ...(owner && row.match_id && { round: { matchId: row.match_id, number: row.round_number } }),
});

async function unlockTiers(tx, ids, at, round) {
  const { rows } = await tx.query(`
    INSERT INTO reward_badges (account_id, category, tier, unlocked_at, historical, match_id, round_number)
    SELECT t.account_id, t.category, d.tier, $3, $4, $5, $6
    FROM reward_totals t
    JOIN jsonb_to_recordset($2::jsonb) d(category text, tier smallint, threshold bigint) USING (category)
    WHERE t.account_id = ANY($1::uuid[]) AND t.total >= d.threshold
    ON CONFLICT (account_id, category, tier) DO NOTHING
    RETURNING *
  `, [ids, tierDefinitions, at, !round, round?.matchId ?? null, round?.number ?? null]);
  return rows.map((row) => ({ accountId: row.account_id, ...badgeView(row, true) }));
}

function cardCounts(value) {
  const clean = (key) => Number.isSafeInteger(value?.[key]) && value[key] >= 0 && value[key] <= 10_000 ? value[key] : 0;
  const exchanges = clean("exchanges");
  return { discards: clean("discards"), exchanges, blackKings: Math.min(exchanges, clean("blackKings")) };
}

async function recordRoundRewards(tx, matchId, round, seats, humans, at) {
  const best = Math.min(...round.scores.map(({ score }) => score));
  const leaders = round.scores.filter(({ score }) => score === best);
  const smallestHand = best === 0 && leaders.every(({ remainingCards }) => remainingCards !== undefined)
    ? Math.min(...leaders.map(({ remainingCards }) => remainingCards)) : null;
  const credited = [];
  for (const { id, left, score, remainingCards } of round.scores) {
    const accountId = seats.get(id).account_id;
    if (left || !humans.has(accountId)) continue;
    const won = score === best && (smallestHand === null || remainingCards === smallestHand);
    const dutch = won && round.announcer === id;
    const activity = {
      rounds: 1, wins: Number(won), dutch: Number(dutch),
      counterDutch: Number(won && round.announcer !== null && round.announcer !== id),
      perfect: Number(score === 0), overTen: Number(won && score > 10),
      first: Number(dutch && round.activity?.firstDutch === true),
      ...cardCounts(round.activity?.cards?.[id]),
    };
    for (const [category, total] of Object.entries(activity)) {
      if (total) credited.push({ account_id: accountId, category, total });
    }
  }
  const updated = [...new Set(credited.map(({ account_id }) => account_id))];
  if (!updated.length) return { updated, unlocked: [] };
  await tx.query(`
    INSERT INTO reward_totals (account_id, category, total)
    SELECT * FROM jsonb_to_recordset($1::jsonb) AS d(account_id uuid, category text, total bigint)
    ORDER BY account_id, category
    ON CONFLICT (account_id, category) DO UPDATE SET total = reward_totals.total + EXCLUDED.total
  `, [JSON.stringify(credited)]);
  return { updated, unlocked: await unlockTiers(tx, updated, at, { matchId, number: round.number }) };
}

async function backfillRewards(db, at = Date.now()) {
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

function createRewardStore(db) {
  async function get(id, owner) {
    const { rows: [result] } = await db.query(`
      SELECT
        coalesce((SELECT jsonb_object_agg(category, total) FROM reward_totals WHERE account_id = $1), '{}') AS counters,
        coalesce((SELECT jsonb_agg(b ORDER BY category, tier) FROM reward_badges b WHERE account_id = $1), '[]') AS badges,
        coalesce((SELECT jsonb_agg(p) FROM (SELECT category, tier, count(*) AS players FROM reward_badges GROUP BY category, tier) p), '[]') AS population
      FROM accounts WHERE id = $1
    `, [id]);
    if (!result) return null;
    const population = {};
    for (const { category, tier, players } of result.population) {
      if (validReward({ category, tier })) (population[category] ??= Array(thresholds[categories[category].maximum].length).fill(0))[tier] = players;
    }
    return {
      counters: result.counters, population,
      badges: result.badges.filter(validReward).map((row) => ({ ...badgeView(row, owner), ...(owner && { unseen: row.viewed_at === null }) })),
    };
  }

  async function markViewed(id, badges) {
    const { rows } = await db.query(`
      UPDATE reward_badges b SET viewed_at = $3
      FROM jsonb_to_recordset($2::jsonb) d(category text, tier smallint)
      WHERE b.account_id = $1 AND b.category = d.category AND b.tier = d.tier AND b.viewed_at IS NULL
      RETURNING b.category, b.tier
    `, [id, JSON.stringify(badges.map(({ category, tier }) => ({ category, tier }))), Date.now()]);
    return rows;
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
    if (!session) return response.status(401).json({ error: "Connecte-toi pour consulter tes récompenses." });
    const badges = request.body?.badges;
    if (!Array.isArray(badges) || badges.length > tiers.length || !badges.every(validReward)) {
      return response.status(400).json({ error: "Récompenses invalides." });
    }
    const viewed = await store.markViewed(session.account.id, badges);
    if (viewed.length) notifyViewed(session.account.id, viewed);
    response.json({ viewed });
  });
}

module.exports = { recordRoundRewards, backfillRewards, createRewardStore, mountRewardRoutes };
