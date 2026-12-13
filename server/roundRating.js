const DAY = 86_400_000;
const { dealingMs, memorizationMs } = require("../shared/roundTiming.json");
const { ratingProtectionMs } = require("../shared/accountTiming.json");
const { recordRoundRewards, rewardCardCounts, invalidateRewardReads } = require("./rewards");
const minimumRoundMs = dealingMs + memorizationMs;
const MAX_RATING = 100;

function repetitionFactor(count) {
  if (count <= 5) return 1;
  if (count <= 10) return 0.5;
  return count <= 15 ? 0.2 : 0;
}

function calculateRatings(players, encounters) {
  if (players.length < 2) return [];
  const participation = 1 + 0.25 * (players.length - 2);
  return players.map((player) => {
    const { accountId, rating, ratedRounds, score, forfeited } = player;
    const playerCoefficient = ratedRounds < 10 ? 4 : 2;
    let total = 0;
    for (const opponent of players) {
      if (opponent === player) continue;
      const opponentCoefficient = opponent.ratedRounds < 10 ? 4 : 2;
      const coefficient = (playerCoefficient + opponentCoefficient) / 2 * participation;
      const weightedGap = (rating - opponent.rating) / 2;
      const expected = 1 / (1 + 10 ** (-weightedGap / 40));
      const order = forfeited === opponent.forfeited
        ? (forfeited ? 0 : opponent.score - score)
        : forfeited ? -1 : 1;
      const actual = order > 0 ? 1 : order < 0 ? 0 : 0.5;
      const change = coefficient * (actual - expected);
      const count = (encounters.get(accountId)?.get(opponent.accountId) ?? 0) + 1;
      const ratingAdvantage = Math.max(0, change > 0 ? weightedGap : -weightedGap);
      const amount = Math.abs(change) * repetitionFactor(count) / (1 + (ratingAdvantage / 20) ** 2);
      const available = change > 0 ? Math.min(MAX_RATING - rating, opponent.rating) : Math.min(rating, MAX_RATING - opponent.rating);
      total += Math.sign(change) * Math.min(amount, available);
    }
    return { id: player.id, accountId, before: rating, after: Math.min(MAX_RATING, Math.max(0, rating + total / (players.length - 1))) };
  });
}

function cleanRound(round, seats, previous) {
  if (!Array.isArray(round?.scores) || round.scores.length < 2 || round.scores.length > 6) return null;
  const scores = [...round.scores].sort((a, b) => String(a?.id).localeCompare(String(b?.id)));
  const hasCardCounts = scores.some((entry) => entry?.remainingCards !== undefined);
  let blackKings = 0;
  const ids = new Set();
  for (const { id, score, base, left, remainingCards, blackKingsInHand } of scores.filter(Boolean)) {
    const seat = seats.get(id);
    if (!seat || ids.has(id) || !Number.isInteger(base) || base < 0 || base > 702 || !Number.isInteger(score) ||
        typeof left !== "boolean" || (left && !seat.departure) ||
        (hasCardCounts && (!Number.isInteger(remainingCards) || remainingCards < 0 || remainingCards > 54 ||
          remainingCards === 0 && base !== 0))) return null;
    if (blackKingsInHand !== undefined) {
      if (!Number.isInteger(blackKingsInHand) || blackKingsInHand < 0 ||
          remainingCards === undefined || blackKingsInHand > remainingCards) return null;
      blackKings += blackKingsInHand;
      if (blackKings > 2) return null;
    }
    if (round.number === 1 && !seat.starting) return null;
    ids.add(id);
  }
  if (ids.size !== scores.length) return null;
  const { announcer, emptyHand } = round;
  if ((announcer !== null && !ids.has(announcer)) || (emptyHand !== null && !ids.has(emptyHand))) return null;
  const dutch = scores.find(({ id }) => id === announcer);
  const empty = scores.find(({ id }) => id === emptyHand);
  if (empty && (empty.base !== 0 || hasCardCounts && empty.remainingCards !== 0)) return null;
  const failedDutch = dutch && (!hasCardCounts || dutch.remainingCards > 0) &&
    scores.some((other) => other !== dutch && (other.base < dutch.base || other.base === dutch.base &&
      (!hasCardCounts || dutch.base !== 0 || other.remainingCards <= dutch.remainingCards)));
  const failedEmpty = !hasCardCounts && empty && scores.some((other) => other !== empty && other.base === 0);
  if (scores.some((entry) => entry.score !== entry.base +
      (entry === dutch && failedDutch || entry === empty && failedEmpty ? 10 : 0))) return null;
  const required = previous ? previous.filter(({ left }) => !left).map(({ id }) => id) :
    [...seats.values()].filter(({ starting }) => starting).map(({ seat_id }) => seat_id);
  if (required.some((id) => !ids.has(id) && !(round.number > 1 && seats.get(id)?.departure))) return null;
  return scores.map(({ id, score, left, remainingCards, blackKingsInHand }) => ({ id, score, left, remainingCards, blackKingsInHand }));
}

async function recordRatedRounds(db, matchId, rounds, referenceTime, roundStarts, roundNames, unrankedRounds, source) {
  if (!Array.isArray(rounds) || !rounds.length || rounds.length > 20) return null;
  const saved = await db.transaction(async (tx) => {
    const { rows: [match] } = await tx.query("SELECT started_at, ended_at FROM matches WHERE id = $1 FOR UPDATE", [matchId]);
    if (!match) return null;
    const { rows: registered } = await tx.query("SELECT seat_id, account_id, starting, departure, bot_alias FROM match_seats WHERE match_id = $1", [matchId]);
    const seats = new Map(registered.map((seat) => [seat.seat_id, seat]));
    const { rows: [last] } = await tx.query(
      "SELECT number, scores FROM rated_rounds WHERE match_id = $1 ORDER BY number DESC LIMIT 1", [matchId]);
    let number = last?.number ?? 0;
    let previous = last?.scores;
    const validated = [];
    for (const round of rounds) {
      if (!Number.isSafeInteger(round?.number) || round.number < 1 || round.number > 1_000_000) return null;
      if (unrankedRounds?.has(round.number) || (unrankedRounds && !roundStarts?.has(round.number))) return null;
      if (round.number <= number && round.number <= (last?.number ?? 0)) continue;
      let next = number + 1;
      while (unrankedRounds?.has(next)) next++;
      if (match.ended_at !== null || round.number !== next) return null;
      if (source !== "server" && (referenceTime ?? Date.now()) + 1_000 < Number(match.started_at) + round.number * minimumRoundMs) return null;
      const scores = cleanRound(round, seats, previous);
      if (!scores) return null;
      number = round.number;
      validated.push({ number, scores, announcer: round.announcer, activity: round.activity });
      previous = scores;
    }
    const results = [];
    const updated = new Set();
    const unlocked = [];
    const statsByAccount = new Map();
    if (validated.length) {
      const { rows } = await tx.query(`
        SELECT s.account_id, s.rn, s.rn_rounds, a.registered_at
        FROM player_stats s JOIN accounts a ON a.id = s.account_id
        WHERE s.account_id = ANY($1::uuid[]) AND NOT a.is_demo_bot
        ORDER BY s.account_id FOR UPDATE OF s
      `, [registered.flatMap(({ account_id, bot_alias }) => account_id && !bot_alias ? [account_id] : [])]);
      for (const row of rows) statsByAccount.set(row.account_id, row);
    }
    for (const round of validated) {
      const players = round.scores.flatMap((score) => {
        const { account_id: accountId, departure } = seats.get(score.id);
        return accountId && !(score.left && departure === "removed")
          ? [{ ...score, accountId, forfeited: score.left }] : [];
      });
      const stats = round.scores.flatMap(({ id }) => statsByAccount.get(seats.get(id).account_id) ?? []);
      const at = referenceTime ?? Date.now();
      const started = roundStarts?.get(round.number) ?? Number(match.started_at);
      const protectedAccounts = new Set(roundStarts ? stats.filter(({ registered_at }) =>
        registered_at != null && Number(registered_at) + ratingProtectionMs > started)
        .map(({ account_id }) => account_id) : []);
      const humans = new Set(stats.map(({ account_id }) => account_id));
      const rated = source === "local" ? [] : players.filter(({ accountId }) => humans.has(accountId) && !protectedAccounts.has(accountId));
      const ids = rated.map(({ accountId }) => accountId);
      const encounters = new Map(ids.map((id) => [id, new Map()]));
      const byAccount = new Map(rated.map((player) => [player.accountId, player.forfeited ? 713 : player.score]));
      const registeredAt = new Map(stats.map(({ account_id, registered_at }) => [account_id, registered_at]));
      const flags = [];
      if (ids.length >= 2) {
        const { rows: pairs } = await tx.query(`
          SELECT a.account_id AS player, b.account_id AS opponent, count(*)::int AS common,
            (array_agg(sign(b.result_score - a.result_score)::int
              ORDER BY a.at DESC, a.match_id DESC, a.number DESC))[1:7] AS outcomes
          FROM round_rating_entries a JOIN round_rating_entries b USING (match_id, number)
          WHERE a.account_id = ANY($1::uuid[]) AND b.account_id = ANY($1::uuid[])
            AND a.account_id < b.account_id AND a.at > $2 AND a.at <= $3
          GROUP BY a.account_id, b.account_id
        `, [ids, at - DAY, at]);
        for (const { player, opponent, common, outcomes } of pairs) {
          encounters.get(player).set(opponent, common);
          encounters.get(opponent).set(player, common);
          if (common + 1 >= 16) flags.push([player, opponent, "frequent"]);
          const outcome = Math.sign(byAccount.get(opponent) - byAccount.get(player));
          if (!outcome) continue;
          const [winner, loser] = outcome > 0 ? [player, opponent] : [opponent, player];
          if (outcomes.length >= 7 && outcomes.every((value) => value === outcome)) flags.push([winner, loser, "winning-streak"]);
          if (Number(registeredAt.get(loser)) > at - 7 * DAY && common >= 4 && outcomes.every((value) => value === outcome)) {
            flags.push([winner, loser, "recent-account-losses"]);
          }
        }
      }
      const snapshot = new Map(stats.map(({ account_id, rn, rn_rounds }) =>
        [account_id, { rating: rn, ratedRounds: rn_rounds }]));
      const changes = calculateRatings(rated.map((player) => ({ ...player, ...snapshot.get(player.accountId) })), encounters);
      const actions = Object.fromEntries(round.scores.flatMap(({ id }) => {
        if (!humans.has(seats.get(id).account_id)) return [];
        const { discards, duo, magnet } = rewardCardCounts(round.activity?.cards?.[id]);
        return discards || magnet ? [[id, { discards, duoSeries: duo, magnet }]] : [];
      }));
      const names = roundNames?.get(round.number);
      await tx.query(`
        INSERT INTO rated_rounds (match_id, number, scores, rewards_counted, extended_rewards_counted, recorded_at, reward_actions, display_names)
        VALUES ($1, $2, $3, true, true, $4, $5, $6)
      `, [matchId, round.number, JSON.stringify(round.scores), at, actions, names]);
      const aliases = names ? round.scores.filter(({ id }) => seats.get(id).bot_alias && names[id]) : [];
      if (aliases.length) await tx.query(`
        UPDATE match_seats s SET name = alias.name
        FROM unnest($2::uuid[], $3::text[]) AS alias(id, name)
        WHERE s.match_id = $1 AND s.seat_id = alias.id
      `, [matchId, aliases.map(({ id }) => id), aliases.map(({ id }) => names[id])]);
      const rewards = await recordRoundRewards(tx, matchId, round, seats, humans, at);
      for (const id of rewards.updated) updated.add(id);
      unlocked.push(...rewards.unlocked);
      if (changes.length) {
        const affected = changes.map(({ accountId }) => accountId);
        const after = changes.map((change) => change.after);
        await tx.query(`
          UPDATE player_stats s SET rn = result.rn, rn_rounds = s.rn_rounds + 1
          FROM unnest($1::uuid[], $2::float8[]) AS result(id, rn) WHERE s.account_id = result.id
        `, [affected, after]);
        await tx.query(`
          INSERT INTO round_rating_entries (match_id, number, at, account_id, before_rn, after_rn, result_score)
          SELECT $1, $2, $3, result.* FROM unnest($4::uuid[], $5::float8[], $6::float8[], $7::smallint[]) result
        `, [matchId, round.number, at, affected, changes.map(({ before }) => before), after,
          affected.map((id) => byAccount.get(id))]);
        for (const change of changes) {
          const current = statsByAccount.get(change.accountId);
          if (current) {
            current.rn = change.after;
            current.rn_rounds++;
          }
        }
      }
      if (flags.length) {
        await tx.query(`
          INSERT INTO rating_flags (account_id, opponent_id, kind, last_seen)
          SELECT signals.*, $1 FROM unnest($2::uuid[], $3::uuid[], $4::text[]) signals
          ON CONFLICT (account_id, opponent_id, kind) DO UPDATE SET last_seen = EXCLUDED.last_seen
        `, [at, flags.map(([id]) => id), flags.map(([, id]) => id), flags.map(([, , kind]) => kind)]);
      }
      results.push({ number: round.number, changes });
    }
    return { through: number, results, rewards: { updated: [...updated], unlocked } };
  });
  if (saved) invalidateRewardReads(db, saved.rewards.updated, saved.rewards.unlocked.length > 0);
  return saved;
}

async function creditTournamentRatings(tx, tournamentId, podium, at) {
  if (!podium.length) return [];
  const { rows } = await tx.query(`
    WITH locked AS MATERIALIZED (
      SELECT s.account_id, s.rn, p.award
      FROM player_stats s JOIN unnest($2::uuid[], $3::smallint[]) p(id, award) ON s.account_id = p.id
      JOIN accounts a ON a.id = s.account_id AND NOT a.is_demo_bot
      ORDER BY s.account_id FOR UPDATE OF s
    ), credits AS (
      INSERT INTO tournament_rating_entries (tournament_id, account_id, at, award, before_rn, after_rn)
      SELECT $1, account_id, $4, award, rn, LEAST($5::float8, rn + award) FROM locked
      ON CONFLICT DO NOTHING RETURNING account_id, award, before_rn, after_rn
    )
    UPDATE player_stats s SET rn = c.after_rn FROM credits c WHERE s.account_id = c.account_id
    RETURNING s.account_id AS id, c.award AS promised, LEAST(c.award, $5 - c.before_rn) AS credited
  `, [tournamentId, podium.map(({ id }) => id), podium.map(({ rank }) => 4 - rank), at, MAX_RATING]);
  return rows;
}

module.exports = { calculateRatings, cleanRound, recordRatedRounds, creditTournamentRatings };
