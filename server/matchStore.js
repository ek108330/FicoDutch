const { uuidPattern } = require("./accounts");
const { createHash } = require("node:crypto");
const { recordRatedRounds } = require("./roundRating");
const { reconcileArchivedActions, rewardCardCounts, invalidateRewardReads } = require("./rewards");
const { ratingProtectionMs } = require("../shared/accountTiming.json");
const { createReadCache } = require("./readCache");
const { isBotDifficulty } = require("../shared/botDifficulty.ts");
const DAY_MS = 24 * 60 * 60 * 1_000;
const WEEK_MS = 7 * DAY_MS;
const invalidOfflineMatch = Symbol("invalid offline match");
const playerRanking = `
  SELECT a.id, a.display_name AS name, s.matches, s.rounds, s.rn AS rating,
    a.registered_at + ${ratingProtectionMs} AS "ratingAt",
    CASE WHEN s.rounds = 0 THEN 0 ELSE s.round_wins::double precision / s.rounds END AS "roundWinRate",
    a.avatar_style AS "avatarStyle"
  FROM accounts a JOIN player_stats s ON a.id = s.account_id WHERE NOT a.is_demo_bot
`;
const playerOrder = 'rating DESC, matches DESC, "roundWinRate" DESC, id';
const rankedFirst = '(rounds = 0)';
const sortColumns = { position: "position", name: "lower(name)", rounds: "rounds", wins: '"roundWinRate"', rating: "rating",
  week: 'rating - "ratingWeekStart"' };

function weekStart(row, since, until) {
  return `(SELECT before_rn FROM rating_history
    WHERE account_id = ${row}.id AND at BETWEEN ${since}::bigint AND ${until}::bigint
    ORDER BY at, source, number LIMIT 1)`;
}
const seatHash = (token) => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)
  ? createHash("sha256").update(token).digest("hex") : null;

const matchId = (hub) => `${hub.id}:${hub.gameNumber}`;
const matchPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[1-9][0-9]{0,8}$/;
const awardIds = [
  "shuriken", "luckyLuke", "boulet", "cible", "pyromane", "roisNoirs", "distributeur",
  "victime", "rivalite", "meilleur", "pire", "bourreau",
];
const privateAwards = new Set(["roisNoirs", "meilleur", "pire"]);
const integer = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
const count = (value) => integer(value) ? value : 0;
const cardIdPattern = /^(?:(?:hearts|diamonds|clubs|spades)-(?:[2-9]|10|[AJQK])|joker-[12])$/;

function cleanReport(raw, seats, status, partial) {
  if (!Array.isArray(raw?.players) || raw.players.length > seats.length || !integer(raw.rounds)) return null;
  const roster = new Map(seats.map((row) => [row.seat_id, row]));
  const players = [];
  const ids = new Set();
  for (const entry of raw.players) {
    const seat = roster.get(entry?.id);
    if (!seat || ids.has(seat.seat_id)) return null;
    ids.add(seat.seat_id);
    const reactions = count(entry.reactions);
    const total = integer(entry.total) ? entry.total : undefined;
    const reactionTimings = seat.account_id && Array.isArray(entry.reactionTimings)
      ? entry.reactionTimings.slice(0, reactions).flatMap((timing) =>
        integer(timing?.durationMs) && Number.isSafeInteger(timing.date) && timing.date > 0
          ? [{ durationMs: timing.durationMs, date: timing.date }] : []) : [];
    players.push({
      id: seat.seat_id, name: seat.name, ...(seat.account_id && { accountId: seat.account_id }), ...(seat.bot_alias && { botAlias: true }),
      rounds: Math.min(count(entry.rounds), raw.rounds), wins: Math.min(count(entry.wins), raw.rounds),
      scoreSum: count(entry.scoreSum), bestScore: integer(entry.bestScore) ? entry.bestScore : null,
      dutch: Math.min(count(entry.dutch), raw.rounds + (status === "interrupted" ? 1 : 0)),
      dutchWon: Math.min(count(entry.dutchWon), raw.rounds),
      reactions, penalties: count(entry.penalties), exchanges: count(entry.exchanges),
      ...(reactionTimings.length && { reactionTimings }),
      ...(total !== undefined && { total }),
      ...(status === "finished" && integer(entry.rank) && entry.rank > 0 && entry.rank <= raw.players.length &&
        total !== undefined && { rank: entry.rank, eligible: entry.eligible === true }),
    });
  }
  if (status === "finished" && (!raw.rounds || !players.some(({ rank }) => rank === 1))) return null;
  const awards = {};
  for (const key of awardIds) {
    const candidates = raw.awards?.[key];
    if (!Array.isArray(candidates) || (partial && privateAwards.has(key))) continue;
    const arity = key === "victime" || key === "rivalite" ? 2 : 1;
    const clean = candidates.slice(0, seats.length * 6).flatMap((award) => {
      if (!Array.isArray(award?.players) || award.players.length !== arity ||
          new Set(award.players).size !== arity || !award.players.every((id) => ids.has(id)) ||
          !Number.isFinite(award.value) || award.value < 0 || award.value > 1_000_000_000) return [];
      const hiddenValue = partial && (key === "boulet" || key === "distributeur");
      const exchange = key === "pire" && award.exchange;
      const validExchange = exchange && ids.has(exchange.opponentId) && exchange.opponentId !== award.players[0] &&
        [exchange.given, exchange.received].every((card) => typeof card === "string" && cardIdPattern.test(card));
      return [{ players: award.players, value: award.value, ...(!hiddenValue && integer(award.extra) && { extra: award.extra }),
        ...(validExchange && { exchange: { opponentId: exchange.opponentId, given: exchange.given, received: exchange.received } }) }];
    });
    if (clean.length) awards[key] = clean;
  }
  let unfinished;
  if (status === "interrupted" && raw.unfinished?.round === raw.rounds + 1) {
    const discardsByPlayer = Object.fromEntries([...ids].flatMap((id) => {
      const { discards, duo } = rewardCardCounts(raw.unfinished.discardsByPlayer?.[id]);
      return discards ? [[id, { discards, duoSeries: duo }]] : [];
    }));
    unfinished = {
      round: raw.unfinished.round, reactions: count(raw.unfinished.reactions), penalties: count(raw.unfinished.penalties),
      exchanges: count(raw.unfinished.exchanges), gifts: count(raw.unfinished.gifts),
      ...(integer(raw.unfinished.gameRound) && raw.unfinished.gameRound > raw.unfinished.round && { gameRound: raw.unfinished.gameRound }),
      ...(Object.keys(discardsByPlayer).length && { discardsByPlayer }),
    };
  }
  return { status, partial, rounds: raw.rounds, players, awards, ...(unfinished && { unfinished }),
    ...(raw.includesUnranked === true && { includesUnranked: true }) };
}

function createMatchStore(db, onRewards, onRankingChange) {
  async function addSeats(source, id, seats, starting = false) {
    if (!seats.length) return;
    const records = seats.map((seat) => ({
      seat_id: seat.id, account_id: seat.isBot ? null : seat.accountId ?? null, name: seat.pseudo,
      guest_token_hash: seat.isBot || seat.accountId ? null : seatHash(seat.token), bot_alias: !!seat.isBot,
    }));
    await source.query(`
      INSERT INTO match_seats (match_id, seat_id, account_id, name, starting, guest_token_hash, bot_alias)
      SELECT $1, seat_id, account_id, name, $2, guest_token_hash, bot_alias
      FROM jsonb_to_recordset($3::jsonb) AS seat(seat_id uuid, account_id uuid, name text, guest_token_hash text, bot_alias boolean)
      ON CONFLICT (match_id, seat_id) DO NOTHING
    `, [id, starting, JSON.stringify(records)]);
  }

  async function register(hub, now = Date.now(), botDifficulties, strict = false) {
    const id = matchId(hub);
    return db.transaction(async (tx) => {
      const checkpoint = hub.isUnranked || botDifficulties ? { status: "interrupted", partial: true, rounds: 0, awards: {},
        players: hub.isUnranked ? [] : hub.players.map(({ id, pseudo: name, accountId, isBot }) => ({ id, name,
          ...(isBot ? { botAlias: true } : accountId && { accountId }), rounds: 0, wins: 0, scoreSum: 0, bestScore: null, dutch: 0, dutchWon: 0,
          reactions: 0, penalties: 0, exchanges: 0 })),
        ...(hub.isUnranked && { includesUnranked: true }), ...(botDifficulties && { botDifficulties }) } : null;
      const { rows } = await tx.query(`INSERT INTO matches (id, started_at, checkpoint_at, checkpoint)
        VALUES ($1, $2, $2, $3) ON CONFLICT DO NOTHING RETURNING id`, [id, now, checkpoint]);
      if (strict && !rows.length) return false;
      await addSeats(tx, id, hub.players, true);
      return true;
    });
  }

  async function hasSeat(id, accountId) {
    const { rows } = await db.query("SELECT 1 FROM match_seats WHERE match_id = $1 AND account_id = $2", [id, accountId]);
    return rows.length > 0;
  }

  async function nameReserved(name) {
    const { rows } = await db.query("SELECT 1 FROM accounts WHERE NOT is_demo_bot AND (lower(handle) = lower($1) OR lower(display_name) = lower($1)) LIMIT 1", [name]);
    return rows.length > 0;
  }

  async function getSeats(source, id) {
    const { rows } = await source.query(`SELECT s.seat_id, s.name, s.starting,
      CASE WHEN NOT (s.bot_alias OR COALESCE(a.is_demo_bot, false)) THEN s.account_id END AS account_id,
      s.bot_alias OR COALESCE(a.is_demo_bot, false) AS bot_alias
      FROM match_seats s LEFT JOIN accounts a ON a.id = s.account_id WHERE s.match_id = $1`, [id]);
    return rows;
  }

  async function cleanTable(source, id, raw, partial) {
    if (!raw) return null;
    const { rows } = await source.query(`
      SELECT DISTINCT ON (s.seat_id) s.seat_id, s.name,
        CASE WHEN NOT (s.bot_alias OR COALESCE(a.is_demo_bot, false)) THEN s.account_id END AS account_id,
        s.bot_alias OR COALESCE(a.is_demo_bot, false) AS bot_alias
      FROM match_seats s JOIN matches m ON m.id = s.match_id
      LEFT JOIN accounts a ON a.id = s.account_id
      WHERE m.id LIKE $1 ORDER BY s.seat_id, m.started_at DESC, m.id DESC
    `, [id.split(":")[0] + ":%"]);
    return cleanReport(raw, rows, "interrupted", partial);
  }

  async function checkpoint(id, sequence, raw, table, botDifficulties, lastRoundBots) {
    if (!integer(sequence) || sequence < 1) return false;
    const report = cleanReport(raw, await getSeats(db, id), "interrupted", true);
    if (!report) return false;
    if (botDifficulties) report.botDifficulties = botDifficulties;
    if (lastRoundBots) report.lastRoundBots = lastRoundBots;
    const summary = await cleanTable(db, id, table, true);
    if (summary) report.table = summary;
    await db.query(`
      UPDATE matches SET sequence = $2, checkpoint = $3, checkpoint_at = $4
      WHERE id = $1 AND ended_at IS NULL AND sequence < $2
    `, [id, sequence, report, Date.now()]);
    return true;
  }

  async function updateProfiles(tx, id, report, now) {
    const people = report.players.filter(({ accountId, botAlias }) => accountId && !botAlias).sort((a, b) => a.accountId.localeCompare(b.accountId));
    if (!people.length) return;
    const opponents = report.players.filter(({ rank, accountId, botAlias }) => rank !== undefined && (accountId || botAlias));
    const finished = report.status === "finished" ? 1 : 0;
    const stats = people.map((entry) => ({
      account_id: entry.accountId, victory: Number(entry.rank === 1), rounds: entry.rounds,
      wins: entry.wins, score_sum: entry.scoreSum, best_score: entry.bestScore, dutch: entry.dutch,
      dutch_won: entry.dutchWon, reactions: entry.reactions, penalties: entry.penalties, exchanges: entry.exchanges,
    }));
    await tx.query(`
      WITH locked AS MATERIALIZED (
        SELECT d.* FROM jsonb_to_recordset($1::jsonb) AS d(account_id uuid, victory integer, rounds integer, wins integer,
          score_sum bigint, best_score integer, dutch integer, dutch_won integer, reactions integer, penalties integer, exchanges integer)
        JOIN player_stats p USING (account_id)
        ORDER BY p.account_id FOR UPDATE OF p
      )
      UPDATE player_stats s SET matches = s.matches + 1, finished = s.finished + $2::int,
        interrupted = s.interrupted + (1 - $2::int), victories = s.victories + d.victory,
        rounds = s.rounds + d.rounds, round_wins = s.round_wins + d.wins, score_sum = s.score_sum + d.score_sum,
        best_score = LEAST(s.best_score, d.best_score), dutch = s.dutch + d.dutch, dutch_won = s.dutch_won + d.dutch_won,
        reactions = s.reactions + d.reactions, penalties = s.penalties + d.penalties, exchanges = s.exchanges + d.exchanges
      FROM locked d WHERE s.account_id = d.account_id
    `, [JSON.stringify(stats), finished]);
    const histories = people.map((entry) => ({
      account_id: entry.accountId,
      opponents: entry.rank === undefined ? [] : opponents.filter((other) => other !== entry)
        .map((other) => ({ ...(other.botAlias ? { id: other.id, name: other.name, bot: true } : { id: other.accountId }),
          outcome: Math.sign(other.rank - entry.rank) })),
    }));
    await tx.query(`
      INSERT INTO account_matches (account_id, match_id, ended_at, status, opponents)
      SELECT account_id, $1, $2, $3, opponents
      FROM jsonb_to_recordset($4::jsonb) AS history(account_id uuid, opponents jsonb)
    `, [id, now, report.status, JSON.stringify(histories)]);
    const humanOpponents = people.filter(({ rank }) => rank !== undefined);
    if (humanOpponents.length < 2) return;
    await tx.query(`
      WITH people AS (SELECT * FROM unnest($1::uuid[], $2::int[]) AS people(id, rank))
      INSERT INTO rivalries (account_id, rival_id, played, wins, losses)
      SELECT a.id, b.id, 1, (a.rank < b.rank)::int, (a.rank > b.rank)::int FROM people a CROSS JOIN people b WHERE a.id <> b.id
      ON CONFLICT (account_id, rival_id) DO UPDATE SET played = rivalries.played + 1,
        wins = rivalries.wins + EXCLUDED.wins, losses = rivalries.losses + EXCLUDED.losses
    `, [humanOpponents.map(({ accountId }) => accountId), humanOpponents.map(({ rank }) => rank)]);
  }

  async function finish(id, status, raw, now = Date.now(), table, botDifficulties, lastRoundBots) {
    let rewardUpdates;
    const saved = await db.transaction(async (tx) => {
      const { rows } = await tx.query("SELECT started_at, ended_at, checkpoint FROM matches WHERE id = $1 FOR UPDATE", [id]);
      const match = rows[0];
      if (!match) return false;
      if (match.ended_at !== null) return true;
      let report;
      if (raw) {
        report = cleanReport(raw, await getSeats(tx, id), status, false);
        if (!report) return false;
        const summary = await cleanTable(tx, id, table, false);
        if (summary) report.table = summary;
      } else if (status === "interrupted") {
        const seats = await getSeats(tx, id);
        report = match.checkpoint ?? {
          status, partial: true, rounds: 0, awards: {}, players: seats.filter((seat) => seat.starting).map((seat) => ({
            id: seat.seat_id, name: seat.name, ...(seat.bot_alias ? { botAlias: true } : seat.account_id && { accountId: seat.account_id }),
            rounds: 0, wins: 0, scoreSum: 0, bestScore: null, dutch: 0, dutchWon: 0, reactions: 0, penalties: 0, exchanges: 0,
          })),
        };
        const botSeats = new Set(seats.filter(({ bot_alias }) => bot_alias).map(({ seat_id }) => seat_id));
        for (const player of report.players) {
          if (!botSeats.has(player.id)) continue;
          delete player.accountId;
          player.botAlias = true;
        }
      }
      if (!report) return false;
      if (botDifficulties ?? match.checkpoint?.botDifficulties) report.botDifficulties = botDifficulties ?? match.checkpoint.botDifficulties;
      if (lastRoundBots ?? match.checkpoint?.lastRoundBots) report.lastRoundBots = lastRoundBots ?? match.checkpoint.lastRoundBots;
      const legacyRecords = new Map((report.awards.luckyLuke ?? []).map(({ players, value }) =>
        [players[0], Math.round(value)]));
      const timings = report.players.flatMap(({ id: seatId, accountId, reactionTimings }) => {
        if (!accountId) return [];
        if (!reactionTimings?.length) {
          const durationMs = legacyRecords.get(seatId);
          return durationMs === undefined ? [] : [{ account_id: accountId, ordinal: 0, duration_ms: durationMs }];
        }
        return reactionTimings.map(({ durationMs, date }, ordinal) => ({
          account_id: accountId, ordinal, duration_ms: durationMs, recorded_at: date,
        }));
      });
      if (timings.length) await tx.query(`
        INSERT INTO reaction_timings (match_id, account_id, ordinal, duration_ms, recorded_at)
        SELECT $1, t.account_id, t.ordinal, t.duration_ms,
          CASE WHEN t.recorded_at BETWEEN $2::bigint AND $3::bigint THEN t.recorded_at END
        FROM jsonb_to_recordset($4::jsonb) AS t(account_id uuid, ordinal integer, duration_ms integer, recorded_at bigint)
      `, [id, match.started_at, now, JSON.stringify(timings)]);
      for (const player of [...report.players, ...(report.table?.players ?? [])]) delete player.reactionTimings;
      await updateProfiles(tx, id, report, now);
      await tx.query("UPDATE matches SET ended_at = $2, report = $3, checkpoint = NULL WHERE id = $1", [id, now, report]);
      rewardUpdates = await reconcileArchivedActions(tx, now, id);
      return true;
    });
    if (rewardUpdates) onRankingChange?.();
    if (rewardUpdates?.updated.length) {
      invalidateRewardReads(db, rewardUpdates.updated, rewardUpdates.unlocked.length > 0);
      onRewards?.(rewardUpdates);
    }
    return saved;
  }

  async function importOffline(account, raw, now = Date.now()) {
    const { id, startedAt, endedAt, players, ownerId, rounds, report, status, lastRoundBotDifficulty } = raw ?? {};
    if (ownerId !== account.id || !matchPattern.test(typeof id === "string" ? id : "") ||
        !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
        !Number.isSafeInteger(endedAt) || endedAt < startedAt || endedAt > now + 60_000 || startedAt > now ||
        !Array.isArray(players) || players.length < 2 || players.length > 6 ||
        !Array.isArray(rounds) || rounds.length < 1 || rounds.length > 1000 || report?.rounds !== rounds.length ||
        !["finished", "interrupted"].includes(status)) return false;
    const roster = new Set(players.map((player) => player?.id));
    if (roster.size !== players.length || players.some((player) => !uuidPattern.test(player?.id ?? "") ||
        (player.isBot !== undefined && player.isBot !== true)) || players.filter(({ isBot }) => !isBot).length !== 1) return false;
    const seats = players.map(({ id: seatId, pseudo, isBot }, index) => ({
      id: seatId, pseudo: isBot ? typeof pseudo === "string" && pseudo.trim().slice(0, 40) || `Bot ${index}` : account.name,
      isBot, accountId: isBot ? undefined : account.id,
    }));
    let previous = 0;
    const starts = new Map();
    const skipped = new Set();
    const totals = new Map(seats.map(({ id }) => [id, { rounds: 0, wins: 0, scoreSum: 0, bestScore: null }]));
    for (const round of rounds) {
      if (!Number.isSafeInteger(round?.number) || round.number <= previous || round.number > 1000 ||
          !Array.isArray(round.scores) || round.scores.length !== seats.length ||
          new Set(round.scores.map((score) => score?.id)).size !== seats.length ||
          round.scores.some((score) => !totals.has(score?.id) || !integer(score.score) || score.left !== false)) return false;
      for (let missing = previous + 1; missing < round.number; missing++) skipped.add(missing);
      starts.set(round.number, startedAt);
      previous = round.number;
      const best = Math.min(...round.scores.map(({ score }) => score));
      const fewest = Math.min(...round.scores.filter(({ score }) => score === best).map(({ remainingCards }) => remainingCards ?? 0));
      for (const { id, score, remainingCards } of round.scores) {
        const total = totals.get(id);
        total.rounds++;
        if (score === best && (best !== 0 || (remainingCards ?? 0) === fewest)) total.wins++;
        total.scoreSum += score;
        total.bestScore = Math.min(total.bestScore ?? score, score);
      }
    }
    if (!Array.isArray(report.players) || report.players.length !== seats.length ||
        new Set(report.players.map((player) => player?.id)).size !== seats.length ||
        report.players.some((player) => !totals.has(player?.id))) return false;
    const standings = [...totals.values()].map(({ scoreSum }) => scoreSum).sort((a, b) => a - b);
    const normalized = { ...report, players: report.players.map((player) => {
      const stats = totals.get(player.id);
      return {
        ...player, ...stats, total: stats.scoreSum,
        ...(status === "finished" && {
          rank: standings.indexOf(stats.scoreSum) + 1,
          eligible: !seats.find(({ id: seatId }) => seatId === player.id).isBot,
        }),
      };
    }) };

    try {
      const unlocked = [];
      let updated = false;
      const saved = await db.transaction(async (tx) => {
        await tx.query(`INSERT INTO matches (id, started_at, checkpoint_at, offline_owner_id)
          VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [id, startedAt, now, account.id]);
        const { rows: [existing] } = await tx.query(
          "SELECT offline_owner_id, ended_at FROM matches WHERE id = $1 FOR UPDATE", [id]);
        if (existing?.offline_owner_id !== account.id) return false;
        if (existing.ended_at !== null) return true;
        await addSeats(tx, id, seats, true);
        const localDb = { query: tx.query.bind(tx), transaction: (work) => work(tx) };
        for (let offset = 0; offset < rounds.length; offset += 20) {
          const batch = await recordRatedRounds(localDb, id, rounds.slice(offset, offset + 20), endedAt, starts, undefined, skipped, "local");
          if (!batch) throw invalidOfflineMatch;
          unlocked.push(...batch.rewards.unlocked);
        }
        const store = createMatchStore(localDb);
        const botCount = seats.filter(({ isBot }) => isBot).length;
        const lastRoundBots = !botCount ? [] : isBotDifficulty(lastRoundBotDifficulty)
          ? [{ engine: lastRoundBotDifficulty, count: botCount }] : undefined;
        if (!await store.finish(id, status, normalized, Math.min(endedAt, now), undefined, undefined, lastRoundBots)) throw invalidOfflineMatch;
        updated = true;
        return true;
      });
      if (updated) {
        onRankingChange?.();
        invalidateRewardReads(db, [account.id], unlocked.length > 0);
        onRewards?.({ updated: [account.id], unlocked });
      }
      return saved;
    } catch (error) {
      if (error === invalidOfflineMatch) return false;
      throw error;
    }
  }

  async function getMatch(id, accountId, guestToken) {
    const { rows } = await db.query(`
      SELECT m.report, m.started_at, m.ended_at FROM matches m JOIN match_seats s ON s.match_id = m.id
      WHERE m.id = $1 AND (s.account_id = $2 OR s.guest_token_hash = $3) AND m.ended_at IS NOT NULL LIMIT 1
    `, [id, accountId ?? null, seatHash(guestToken)]);
    const row = rows[0];
    if (!row) return undefined;
    const lastRoundBots = row.report?.lastRoundBots ?? await readLegacyRoundBots(id, row.report?.botDifficulties);
    return { id, ...row.report, startedAt: Number(row.started_at), endedAt: Number(row.ended_at),
      ...(lastRoundBots && { lastRoundBots }) };
  }

  async function readLegacyRoundBots(id, history) {
    if (!history?.length) return undefined;
    const { rows: [round] } = await db.query(
      "SELECT number, scores FROM rated_rounds WHERE match_id = $1 ORDER BY number DESC LIMIT 1", [id]);
    if (!round?.scores.length) return undefined;
    const difficulty = history.findLast(({ round: number }) => number <= round.number);
    if (!difficulty || !isBotDifficulty(difficulty.engine)) return undefined;
    const bots = new Set((await getSeats(db, id)).filter(({ bot_alias }) => bot_alias).map(({ seat_id }) => seat_id));
    const count = round.scores.filter(({ id: seat }) => bots.has(seat)).length;
    return count ? [{ engine: difficulty.engine, count, label: difficulty.label }] : [];
  }

  async function getRatingMovements(ids) {
    const { rows } = await db.query(`
      SELECT a.id AS "accountId", a.display_name AS name,
        sum(r.after_rn - r.before_rn) AS delta
      FROM round_rating_entries r JOIN accounts a ON a.id = r.account_id
      WHERE r.match_id = ANY($1::text[]) AND NOT a.is_demo_bot
      GROUP BY a.id, a.display_name
      ORDER BY a.display_name, a.id
    `, [ids]);
    return rows.map((entry) => ({ ...entry, delta: Number(entry.delta.toFixed(9)) }));
  }

  async function getTableSummary(match) {
    const { rows } = await db.query(`
      SELECT m.id, m.started_at, m.report->>'status' AS status, m.report->'players' AS players,
        m.report->'rounds' AS rounds, m.report->'botDifficulties' AS "botDifficulties", m.report->'lastRoundBots' AS "lastRoundBots",
        m.report ? 'unfinished' AS unfinished, m.report ? 'includesUnranked' AS unranked
      FROM matches m WHERE m.id LIKE $1 AND m.ended_at IS NOT NULL AND m.started_at <= $2
      ORDER BY m.started_at DESC, m.id DESC
    `, [match.id.split(":")[0] + ":%", match.startedAt]);
    const { table, ...report } = match;
    const summary = table ? { ...report, ...table, status: report.status } : report;
    const botDifficulties = rows.toReversed().flatMap((row) => row.botDifficulties ?? []);
    if (botDifficulties.length) summary.botDifficulties = botDifficulties;
    const lastPlayed = rows.find(({ lastRoundBots, rounds }) => lastRoundBots || rounds > 0);
    if (lastPlayed && lastPlayed.id !== match.id) {
      summary.lastRoundBots = lastPlayed.lastRoundBots ?? await readLegacyRoundBots(lastPlayed.id, lastPlayed.botDifficulties);
    }
    const rankedGames = rows.filter(({ unranked, rounds, unfinished }) => !unranked || rounds > 0 || unfinished);
    const official = rankedGames.find(({ status }) => status === "finished");
    const playerKey = ({ accountId, id }) => accountId ?? id;
    const participants = new Map(summary.players.map((player) => [playerKey(player), player]));
    if (!table) {
      for (const previous of rankedGames) {
        if (previous.id === match.id) continue;
        for (const { rank, total, eligible, ...player } of previous.players) {
          const key = playerKey(player);
          const existing = participants.get(key);
          participants.set(key, existing ? {
            ...existing, rounds: existing.rounds + player.rounds, wins: existing.wins + player.wins,
            scoreSum: existing.scoreSum + player.scoreSum,
          } : player);
        }
      }
    }
    const ranks = new Map(official?.players.filter(({ rank }) => rank !== undefined).map((player) => [playerKey(player), player]));
    const players = [...participants.values()].map((player) => {
      const key = playerKey(player);
      const ranked = ranks.get(key);
      ranks.delete(key);
      return ranked ? { ...player, rank: ranked.rank, total: ranked.total } : player;
    });
    return { ...summary, players: [...players, ...ranks.values()],
      startedAt: Number(rows.at(-1)?.started_at ?? report.startedAt),
      games: rankedGames.length,
      totalRounds: rankedGames.reduce((total, { rounds, unfinished }) => total + rounds + Number(unfinished), 0),
      playerCount: new Set(rankedGames.flatMap(({ players }) => players.map(playerKey))).size,
      ratingMovements: await getRatingMovements(rankedGames.map(({ id }) => id)),
      ...(rows.some(({ unranked }) => unranked) && { includesUnranked: true }),
      scopeIncomplete: rankedGames.length > 1 && !table };
  }

  async function listPlayers(query, after = null, limit = 30, weekAt = Date.now(), activeAt = null) {
    const { rows } = await db.query(`
      WITH ranking AS (${playerRanking}), page AS (
        SELECT ranking.* FROM ranking
        CROSS JOIN (SELECT COALESCE((SELECT rounds > 0 FROM player_stats WHERE account_id = $5::uuid), true) AS ranked) cursor
        WHERE ($9::bigint IS NULL OR (rounds > 0 AND COALESCE("ratingAt", 0) <= $9)) AND
          replace(lower(name), ' ', '') LIKE $1 AND
          ($2::float8 IS NULL OR (rounds > 0, rating, matches, "roundWinRate") < (cursor.ranked, $2, $3, $4)
            OR ((rounds > 0, rating, matches, "roundWinRate") = (cursor.ranked, $2, $3, $4) AND id > $5))
        ORDER BY ${rankedFirst}, ${playerOrder} LIMIT $6
      )
      SELECT page.*, ${weekStart("page", "$7", "$8")} AS "ratingWeekStart"
      FROM page ORDER BY ${rankedFirst}, ${playerOrder}
    `, [query + "%", after?.rating ?? null, after?.matches ?? null, after?.roundWinRate ?? null, after?.id ?? null,
      limit + 1, weekAt === null ? null : weekAt - WEEK_MS, weekAt, activeAt]);
    const players = rows.slice(0, limit);
    const last = players.at(-1);
    return { players, next: rows.length > players.length ? `${last.rating}/${last.matches}/${last.roundWinRate}/${last.id}` : null };
  }

  async function getRoundTotals(now = Date.now()) {
    const { rows: [totals] } = await db.query(`
      WITH recorded AS (
        SELECT match_id, count(*) AS total,
          count(recorded_at) AS dated,
          count(*) FILTER (WHERE recorded_at > $1 AND recorded_at <= $2) AS recent
        FROM rated_rounds GROUP BY match_id
      ), completed AS (
        SELECT greatest(coalesce(r.total, 0), coalesce((coalesce(m.report, m.checkpoint)->>'rounds')::int, 0)) AS total,
          coalesce(r.dated, 0) AS dated, coalesce(r.recent, 0) AS recent,
          coalesce(m.ended_at, m.checkpoint_at) > $1 AND coalesce(m.ended_at, m.checkpoint_at) <= $2 AS recent_match
        FROM matches m LEFT JOIN recorded r ON r.match_id = m.id
        WHERE EXISTS (
          SELECT 1 FROM match_seats s LEFT JOIN accounts a ON a.id = s.account_id
          WHERE s.match_id = m.id AND NOT s.bot_alias AND (s.account_id IS NULL OR NOT a.is_demo_bot)
        )
      )
      SELECT coalesce(sum(total), 0) AS "roundsTotal",
        coalesce(sum(recent + CASE WHEN recent_match THEN total - dated ELSE 0 END), 0) AS "rounds24h"
      FROM completed
    `, [now - DAY_MS, now]);
    return { rounds24h: Number(totals.rounds24h), roundsTotal: Number(totals.roundsTotal) };
  }

  async function listSortedPlayers(query, sort, direction, offset, limit = 30, now = Date.now()) {
    const order = `protected, (rounds = 0 AND "ratingAt" IS NULL), ${sortColumns[sort]} ${direction === "asc" ? "ASC" : "DESC"} NULLS LAST, ${playerOrder}`;
    const weekly = sort === "week";
    const { rows } = await db.query(`
      WITH ranking AS (
        SELECT players.*, COALESCE("ratingAt" > $5, false) AS protected,
          CASE WHEN NOT COALESCE("ratingAt" > $5, false) AND (rounds > 0 OR "ratingAt" IS NOT NULL)
            THEN row_number() OVER (ORDER BY COALESCE("ratingAt" > $5, false),
              (rounds = 0 AND "ratingAt" IS NULL), ${playerOrder})::int END AS position
        FROM (${playerRanking}) players
      ),
      filtered AS (
        SELECT ranking.* ${weekly ? `, ${weekStart("ranking", "$4", "$5")} AS "ratingWeekStart"` : ""}
        FROM ranking WHERE replace(lower(name), ' ', '') LIKE $1
      ),
      page AS (
        SELECT * FROM filtered ORDER BY ${order} LIMIT $2 OFFSET $3
      )
      SELECT page.* ${weekly ? "" : `, ${weekStart("page", "$4", "$5")} AS "ratingWeekStart"`}
      FROM page ORDER BY ${order}
    `, [query + "%", limit + 1, offset, now - WEEK_MS, now]);
    return { players: rows.slice(0, limit).map(({ ratingAt, protected: _protected, ...player }) =>
      ({ ...player, ratingAt: ratingAt == null ? null : Number(ratingAt) })),
      next: rows.length > limit ? String(offset + limit) : null };
  }

  async function getFastestReaction(id) {
    const { rows: [record] } = await db.query(`
      WITH ranking AS (
        SELECT account_id, rank() OVER (ORDER BY min(duration_ms)) AS position, count(*) OVER () AS players
        FROM reaction_timings t JOIN accounts a ON a.id = t.account_id
        WHERE NOT a.is_demo_bot GROUP BY account_id
      )
      SELECT t.duration_ms, COALESCE(t.recorded_at, m.ended_at) AS date, t.recorded_at IS NULL AS match_end,
        100.0 * ranking.position / ranking.players AS top_percent
      FROM reaction_timings t JOIN matches m ON m.id = t.match_id JOIN ranking USING (account_id)
      WHERE t.account_id = $1
      ORDER BY t.duration_ms, match_end, date LIMIT 1
    `, [id]);
    return record && { durationMs: record.duration_ms, date: Number(record.date), dateIsMatchEnd: record.match_end,
      topPercent: Number(record.top_percent) };
  }

  async function getProfile(id, now = Date.now()) {
    const { rows } = await db.query(`
      SELECT a.display_name, a.avatar_style, a.registered_at, s.*
      FROM player_stats s JOIN accounts a ON a.id = s.account_id WHERE a.id = $1 AND NOT a.is_demo_bot
    `, [id]);
    const row = rows[0];
    if (!row) return null;
    const [history, encounters, rivalry, fastestReaction] = await Promise.all([
      db.query(`
        SELECT after_rn AS rating, at FROM (
          SELECT after_rn, at, source, number FROM rating_history WHERE account_id = $1 AND at BETWEEN $2 AND $3
          UNION ALL
          (SELECT after_rn, at, source, number FROM rating_history WHERE account_id = $1 AND at < $2
            ORDER BY at DESC, source DESC, number DESC LIMIT 1)
        ) history ORDER BY at, source, number
      `, [id, now - 30 * DAY_MS, now]),
      db.query(`
        WITH recent AS (
          SELECT match_id, ended_at, opponents FROM account_matches WHERE account_id = $1 AND status = 'finished'
          ORDER BY ended_at DESC LIMIT 12
        )
        SELECT recent.ended_at, jsonb_agg(jsonb_build_object('id', rival.id,
          'name', COALESCE(rival.name, a.display_name), 'outcome', rival.outcome)
          ORDER BY COALESCE(rival.name, a.display_name)) AS opponents FROM recent
        CROSS JOIN LATERAL jsonb_to_recordset(recent.opponents) AS rival(id uuid, name text, outcome int)
        LEFT JOIN accounts a ON a.id = rival.id WHERE rival.name IS NOT NULL OR a.id IS NOT NULL
        GROUP BY recent.match_id, recent.ended_at ORDER BY recent.ended_at DESC
      `, [id]),
      db.query(`
        WITH human_rivals AS (
          SELECT a.id, a.display_name AS name, count(*)::int AS played,
            count(*) FILTER (WHERE player.result_score < rival.result_score)::int AS wins,
            count(*) FILTER (WHERE player.result_score > rival.result_score)::int AS losses,
            s.rn AS rating, a.registered_at + ${ratingProtectionMs} AS "ratingAt"
          FROM round_rating_entries player JOIN round_rating_entries rival USING (match_id, number)
          JOIN accounts a ON a.id = rival.account_id JOIN player_stats s ON s.account_id = a.id
          WHERE player.account_id = $1 AND a.id <> $1 AND NOT a.is_demo_bot
          GROUP BY a.id, s.rn
        ), bot_rounds AS (
          SELECT other.id, COALESCE(r.display_names->>other.id::text, bot.name) AS name,
            CASE WHEN own."left" THEN 713 ELSE own.score END AS score,
            CASE WHEN other."left" THEN 713 ELSE other.score END AS opponent_score
          FROM match_seats player JOIN rated_rounds r ON r.match_id = player.match_id
          CROSS JOIN LATERAL jsonb_to_recordset(r.scores) AS own(id uuid, score integer, "left" boolean)
          CROSS JOIN LATERAL jsonb_to_recordset(r.scores) AS other(id uuid, score integer, "left" boolean)
          JOIN match_seats bot ON bot.match_id = r.match_id AND bot.seat_id = other.id AND bot.bot_alias
          WHERE player.account_id = $1 AND NOT player.bot_alias AND player.seat_id = own.id
        ), rounds_by_rival AS (
          SELECT * FROM human_rivals
          UNION ALL
          SELECT min(id::text)::uuid, name, count(*)::int,
            count(*) FILTER (WHERE score < opponent_score)::int,
            count(*) FILTER (WHERE score > opponent_score)::int, NULL::float8, NULL::bigint
          FROM bot_rounds GROUP BY name
        ), top AS (
          (SELECT * FROM rounds_by_rival ORDER BY played DESC, id LIMIT 12)
          UNION (SELECT * FROM rounds_by_rival WHERE wins > losses ORDER BY played DESC, id LIMIT 8)
          UNION (SELECT * FROM rounds_by_rival WHERE losses > wins ORDER BY played DESC, id LIMIT 8)
        ) SELECT * FROM top ORDER BY played DESC, name
      `, [id]),
      getFastestReaction(id),
    ]);
    return {
      id, name: row.display_name, rating: row.rn, matches: row.matches, finished: row.finished, interrupted: row.interrupted,
      ...(row.registered_at != null && { ratingAt: Number(row.registered_at) + ratingProtectionMs }),
      ...(row.avatar_style != null && { avatarStyle: row.avatar_style }),
      victories: row.victories, rounds: row.rounds, roundWins: row.round_wins, scoreSum: Number(row.score_sum),
      bestScore: row.best_score, dutch: row.dutch, dutchWon: row.dutch_won, reactions: row.reactions, penalties: row.penalties,
      exchanges: row.exchanges, rivals: rivalry.rows.map(({ ratingAt, ...rival }) =>
        ({ ...rival, ratingAt: ratingAt == null ? null : Number(ratingAt) })),
      ratings: history.rows.map(({ rating, at }) => ({ rating, date: Number(at) })),
      ...(fastestReaction && { fastestReaction }),
      encounters: encounters.rows.map(({ opponents, ended_at }) => ({ opponents, date: Number(ended_at) })),
    };
  }

  async function listMatches(accountId, cursor) {
    const { rows } = await db.query(`
      SELECT match_id AS id, ended_at, status FROM account_matches WHERE account_id = $1
      AND ($2::bigint IS NULL OR (ended_at, match_id) < ($2, $3))
      ORDER BY ended_at DESC, match_id DESC LIMIT 31
    `, [accountId, cursor?.date ?? null, cursor?.id ?? null]);
    const matches = rows.slice(0, 30).map(({ id, ended_at, status }) => ({ id, date: Number(ended_at), status }));
    const last = matches.at(-1);
    return { matches, next: rows.length > matches.length ? `${last.date}/${last.id}` : null };
  }

  async function staleMatches(before, active) {
    const { rows } = await db.query(`
      SELECT id FROM matches WHERE ended_at IS NULL AND checkpoint_at <= $1 AND NOT (id = ANY($2::text[]))
      ORDER BY checkpoint_at LIMIT 100
    `, [before, active]);
    return rows.map(({ id }) => id);
  }

  const recordDeparture = (id, seatId, reason) => db.query(
    "UPDATE match_seats SET departure = $3 WHERE match_id = $1 AND seat_id = $2 AND (departure IS NULL OR $3 = 'removed')", [id, seatId, reason]);
  const getRating = async (id) => (await db.query(`SELECT s.rn FROM player_stats s JOIN accounts a ON a.id = s.account_id
    WHERE s.account_id = $1 AND NOT a.is_demo_bot`, [id])).rows[0]?.rn;
  const reportHistory = (reporter, target, now) => db.query(`
    INSERT INTO rating_reports (reporter_id, account_id, reported_at)
    SELECT $1, id, $3::bigint FROM accounts WHERE id = $2 AND NOT is_demo_bot AND
      (SELECT count(*) FROM rating_reports WHERE reporter_id = $1 AND reported_at > $3::bigint - 86400000) < 10
    ON CONFLICT (reporter_id, account_id) DO UPDATE SET reported_at = EXCLUDED.reported_at
    WHERE rating_reports.reported_at <= EXCLUDED.reported_at - 86400000
  `, [reporter, target, now]);
  async function replaceBotSeat(id, seat, botId) {
    await db.transaction(async (tx) => {
      await addSeats(tx, id, [seat]);
      await tx.query("UPDATE match_seats SET departure = 'removed' WHERE match_id = $1 AND seat_id = $2", [id, botId]);
    });
  }

  async function takeOver(id, nextRound) {
    const result = await db.query(`UPDATE matches SET server_from_round = $2
      WHERE id = $1 AND ended_at IS NULL AND (server_from_round IS NULL OR server_from_round = $2)
      RETURNING server_from_round`, [id, nextRound]);
    return result.rows.length === 1;
  }

  return { register, importOffline, takeOver, addSeat: (id, seat) => addSeats(db, id, [seat]), replaceBotSeat,
    hasSeat, nameReserved, checkpoint, finish, recordDeparture, getRating,
    recordRounds: (id, rounds, now, starts, names, unranked, source) =>
      recordRatedRounds(db, id, rounds, now, starts, names, unranked, source), reportHistory,
    getMatch, getRatingMovements, getTableSummary, getProfile, listPlayers, getRoundTotals, listSortedPlayers, listMatches, staleMatches };
}

function mountMatchRoutes(app, store, readAccount, acceptsOrigin, tournamentProfile) {
  const protectionEnds = ({ players }) => players.reduce((deadline, player) =>
    player.position === null && Number.isFinite(player.ratingAt) ? Math.min(deadline, player.ratingAt) : deadline, Infinity);
  const rankings = createReadCache({ maxEntries: 256, ttlMs: 15_000, expiresAt: protectionEnds });
  const podium = createReadCache({ maxEntries: 1, ttlMs: 10_000 });

  function sendRanking(response, result) {
    const maxAge = Math.max(0, Math.min(10, Math.floor((protectionEnds(result) - Date.now()) / 1000)));
    response.set("Cache-Control", `public, max-age=${maxAge}`).json(result);
  }

  app.get("/api/matches/recent", async (request, response) => {
    const session = await readAccount(request.headers);
    response.set("Cache-Control", "no-store");
    if (!session) return response.status(401).json({ error: "Connecte-toi pour retrouver tes parties." });
    const before = request.query.before;
    const cursor = typeof before === "string" ? before.split("/") : [];
    if (before !== undefined && (cursor.length !== 2 || !/^\d{1,15}$/.test(cursor[0]) || !matchPattern.test(cursor[1]))) {
      return response.status(400).json({ error: "Page d’historique invalide." });
    }
    response.json(await store.listMatches(session.account.id, cursor.length ? { date: Number(cursor[0]), id: cursor[1] } : null));
  });
  app.post("/api/matches/offline", async (request, response) => {
    response.set("Cache-Control", "no-store");
    if (!request.headers.origin || !acceptsOrigin(request.headers.origin)) return response.status(403).json({ error: "Origine non autorisée." });
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour enregistrer ces parties." });
    if (!await store.importOffline(session.account, request.body)) return response.status(422).json({ error: "Résultats incohérents." });
    response.json({ saved: true });
  });
  app.get("/api/matches/:id", async (request, response) => {
    const session = await readAccount(request.headers);
    const guestToken = request.get("X-FicoDutch-Seat");
    response.set("Cache-Control", "no-store");
    if (!session && !seatHash(guestToken)) return response.status(401).json({ error: "Connecte-toi pour consulter ce bilan." });
    const match = matchPattern.test(request.params.id) && await store.getMatch(request.params.id, session?.account.id, guestToken);
    if (!match) return response.status(404).json({ error: "Ce bilan est introuvable ou n’est pas encore disponible." });
    if (request.query.table === "1") {
      return response.json(await store.getTableSummary(match));
    }
    const { table: _table, ...report } = match;
    response.json({ ...report, ratingMovements: await store.getRatingMovements([match.id]) });
  });
  app.get("/api/podium", async (_request, response) => {
    const { players } = await podium.get("top", () => store.listPlayers("", null, 3, null, Date.now()));
    response.set("Cache-Control", "public, max-age=15").json(players);
  });
  app.post("/api/players/:id/report", async (request, response) => {
    if (!request.headers.origin || !acceptsOrigin(request.headers.origin))
      return response.status(403).json({ error: "Origine non autorisée." });
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour signaler un historique." });
    const { id } = request.params;
    if (!uuidPattern.test(id) || id === session.account.id)
      return response.status(400).json({ error: "Ce profil ne peut pas être signalé." });
    const result = await store.reportHistory(session.account.id, id, Date.now());
    if (!result.rowCount && !result.affectedRows)
      return response.status(409).json({ error: "Signalement déjà envoyé ou limite quotidienne atteinte." });
    response.json({ ok: true });
  });
  app.get("/api/players", async (request, response) => {
    const { q = "", after = "", sort, direction } = request.query;
    if (typeof q !== "string" || !/^[\p{L}0-9]{0,15}$/u.test(q)) {
      return response.status(400).json({ error: "Saisis au plus 15 lettres ou chiffres." });
    }
    if (sort !== undefined) {
      const offset = Number(after);
      if (typeof sort !== "string" || !Object.hasOwn(sortColumns, sort) || !["asc", "desc"].includes(direction) ||
          typeof after !== "string" || !/^\d{0,10}$/.test(after) || offset > 2_147_483_617) {
        return response.status(400).json({ error: "Tri ou page de classement invalide." });
      }
      const query = q.toLowerCase();
      const key = JSON.stringify([query, sort, direction, offset]);
      return sendRanking(response, await rankings.get(key, () =>
        store.listSortedPlayers(query, sort, direction, offset)));
    }
    const parts = typeof after === "string" ? after.split("/") : [];
    const [rating, matches, roundWinRate] = parts.slice(0, 3).map(Number);
    const id = parts[3];
    if (after !== "" && (parts.length !== 4 || !parts.slice(0, 3).every((item) => item.trim() !== "") ||
        !Number.isFinite(rating) || rating < 0 || rating > 100 || !Number.isInteger(matches) || matches < 0 || matches > 2_147_483_647 ||
        !Number.isFinite(roundWinRate) || roundWinRate < 0 || roundWinRate > 1 || !uuidPattern.test(id ?? ""))) {
      return response.status(400).json({ error: "Page de classement invalide." });
    }
    const query = q.toLowerCase();
    const key = JSON.stringify([query, after]);
    sendRanking(response, await rankings.get(key, () => store.listPlayers(query,
      after ? { rating, matches, roundWinRate, id } : null)));
  });
  app.get("/api/players/:id", async (request, response) => {
    const profile = uuidPattern.test(request.params.id) && await store.getProfile(request.params.id);
    if (!profile) return response.status(404).json({ error: "Ce profil est introuvable." });
    if (tournamentProfile) {
      const session = await readAccount(request.headers);
      response.set("Cache-Control", "no-store");
      // Private test counters are available only in the tester's own statistics.
      if (session?.account.tournaments && session.account.id === profile.id) {
        return response.json(await tournamentProfile(profile));
      }
      return response.json(profile);
    }
    response.set("Cache-Control", "public, max-age=30").json(profile);
  });
  return () => { rankings.clear(); podium.clear(); };
}

module.exports = { createMatchStore, mountMatchRoutes, matchId };
