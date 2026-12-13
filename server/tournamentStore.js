const { randomUUID } = require("node:crypto");
const { DEFAULT_BOT_DIFFICULTY, botDifficultyLabel } = require("../shared/botDifficulty.ts");
const { getRoundResultView } = require("../client/src/game/hands.ts");
const { POINT, thresholds, categories, newRewards, tournamentWeek, readConfig, performance, rankPhase } = require("./tournamentRules");
const { RECONNECT_MS, createGame, updateGame, resultFromGame, roundView } = require("./tournamentGame");
const { recordRoundRewards, rewardCardCounts, invalidateRewardReads } = require("./rewards");

class TournamentError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

const one = async (tx, sql, args) => (await tx.query(sql, args)).rows[0];
const all = async (tx, sql, args) => (await tx.query(sql, args)).rows;
const unavailable = () => new TournamentError("Ce tournoi est indisponible.", 404);
const failure = "Cette manche de tournoi est indisponible.";
const closesAt = (week, phase = week.phase) => week.config.boundaries[phase + 1] ?? Infinity;
const resultsDay = (week, now) => !!week?.config.weeklyV3 && now >= closesAt(week, 2);
const withdrawalOpen = (week, now) => week.status === "open" && now < closesAt(week) &&
  (!week.config.weeklyV3 || now < week.config.boundaries[week.phase] + week.config.rescueHours * 3_600_000);

function createTournamentStore(db, { schedule, preview, publicFrom, newCalendarFrom, allowedId, canSeeTrial = allowedId,
  time = Date.now, onRewards = () => {}, onUpdate = () => {} }) {
  const warnedWeeks = new Set();
  let publishedWeek;

  async function addEvent(tx, week, id, key, kind, now, payload = {}) {
    await tx.query(`INSERT INTO tournament_events (tournament_id, account_id, event_key, kind, created_at, payload)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [week.id, id, key, kind, now, payload]);
  }

  async function award(tx, week, id, category, now) {
    const earned = await one(tx, `INSERT INTO tournament_awards (tournament_id, account_id, category, earned_at)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING category`, [week.id, id, category, now]);
    if (!earned) return;
    const targets = week.config.weeklyV3 ? newRewards[category]?.thresholds : thresholds;
    if (!targets) return;
    const { total } = await one(tx, "SELECT count(*) AS total FROM tournament_awards WHERE account_id = $1 AND category = $2", [id, category]);
    await badgeAt(tx, week, id, category, Number(total), targets, now);
  }

  async function badgeAt(tx, week, id, category, total, targets, now) {
    if (!targets.includes(total)) return;
    const badge = { category, threshold: total };
    await addEvent(tx, week, id, `badge:${category}:${total}`, "badge", now, badge);
    return badge;
  }

  async function creditTournamentRound(tx, week, accountId, at) {
    const { total } = await one(tx, `INSERT INTO tournament_round_rewards (account_id, total) VALUES ($1, 1)
      ON CONFLICT (account_id) DO UPDATE SET total = tournament_round_rewards.total + 1 RETURNING total`, [accountId]);
    return badgeAt(tx, week, accountId, "rounds", Number(total), newRewards.rounds.thresholds, at);
  }

  async function getWeek(tx, id, lock = false) {
    return one(tx, `SELECT * FROM weekly_tournaments WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id]);
  }

  async function standings(tx, week, phase, frozen = false) {
    const players = await all(tx, `SELECT p.account_id AS id, p.withdrew, p.phases, a.display_name AS name,
      a.avatar_style AS "avatarStyle", a.avatar_photo_id AS "avatarPhotoId"
      FROM tournament_players p JOIN accounts a ON a.id = p.account_id WHERE p.tournament_id = $1`, [week.id]);
    const rounds = await all(tx, `SELECT account_id, number, status, result -> 'points' AS points, result -> 'won' AS won FROM tournament_attempts
      WHERE tournament_id = $1 AND phase = $2`, [week.id, phase]);
    const byAccount = new Map();
    for (const attempt of rounds) {
      if (!byAccount.has(attempt.account_id)) byAccount.set(attempt.account_id, []);
      byAccount.get(attempt.account_id).push({ ...attempt, result: { points: attempt.points, won: attempt.won } });
    }
    return rankPhase(players.filter(({ id, phases }) => phases.includes(phase) && allowedId(id)).map(({ phases: _phases, ...player }) =>
      ({ ...player, ...performance(byAccount.get(player.id) ?? [], week.config.minimum) })), week.standings[phase - 1], frozen);
  }

  async function creditClassicRound(tx, attempt, round, result, reactions, at) {
    const actor = attempt.account_id;
    const score = round.scores.find(({ id }) => id === actor);
    const activity = rewardCardCounts(round.activity.cards[actor]);
    const announced = round.announcer === actor;
    // Keep the extra round counters out of the RN directory, whose ordering also uses classic match data.
    await tx.query(`INSERT INTO tournament_classic_stats (account_id, rounds, wins, score_sum, best_score, dutch, dutch_won, reactions, penalties, exchanges)
      VALUES ($1, 1, $2, $3::integer, $3::integer, $4, $5, $6, $7, $8)
      ON CONFLICT (account_id) DO UPDATE SET rounds = tournament_classic_stats.rounds + 1,
        wins = tournament_classic_stats.wins + EXCLUDED.wins,
        score_sum = tournament_classic_stats.score_sum + EXCLUDED.score_sum,
        best_score = LEAST(tournament_classic_stats.best_score, EXCLUDED.best_score),
        dutch = tournament_classic_stats.dutch + EXCLUDED.dutch, dutch_won = tournament_classic_stats.dutch_won + EXCLUDED.dutch_won,
        reactions = tournament_classic_stats.reactions + EXCLUDED.reactions, penalties = tournament_classic_stats.penalties + EXCLUDED.penalties,
        exchanges = tournament_classic_stats.exchanges + EXCLUDED.exchanges`, [actor, +result.won, score.score, +announced,
      +(announced && result.won), reactions, activity.magnet, activity.exchanges]);
    const seats = new Map(round.scores.map(({ id }) => [id, { account_id: id === actor ? actor : null }]));
    return recordRoundRewards(tx, `tournoi:${attempt.id}`, round, seats, new Set([actor]), at);
  }

  async function resolve(tx, week, attempt, status, at, state = attempt.state) {
    let rewardUpdates;
    let result = null;
    if (status === "normal") {
      const { round, result: scored, reactions } = resultFromGame(state, attempt.account_id, week.config);
      const before = await all(tx, `SELECT number, status, result - 'hands' AS result FROM tournament_attempts
        WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 AND id <> $4`,
      [week.id, attempt.account_id, attempt.phase, attempt.id]);
      const old = performance(before, week.config.minimum);
      const next = performance([...before, { number: attempt.number, status, result: scored }], week.config.minimum);
      const ranks = await standings(tx, week, attempt.phase);
      const previousRank = ranks.find(({ id }) => id === attempt.account_id)?.rank ?? null;
      const ranking = rankPhase(ranks.map((player) => player.id === attempt.account_id ? { ...player, ...next } : player),
        week.standings[attempt.phase - 1]);
      rewardUpdates = await creditClassicRound(tx, attempt, round, scored, reactions, at);
      const tournamentBadge = week.config.weeklyV3 && await creditTournamentRound(tx, week, attempt.account_id, at);
      result = { ...scored, average: next.average, provisional: !next.eligible, retained: next.retained.includes(attempt.number),
        gain: old.eligible ? (next.top - old.top) / (POINT * week.config.minimum) : null,
        previousAverage: old.eligible ? old.average : null, previousRank, count: next.count,
        rank: ranking.find(({ id }) => id === attempt.account_id)?.rank ?? null,
        hands: getRoundResultView(state.game),
        announcedDutch: round.announcer === attempt.account_id,
        rewards: rewardUpdates.unlocked.filter(({ accountId }) => accountId === attempt.account_id),
        ...(tournamentBadge && { tournamentBadge }) };
    } else if (status !== "incident") {
      result = { points: 0, won: false };
    }
    await tx.query(`UPDATE tournament_attempts SET status = $2, ended_at = $3, changed_at = $3, result = $4, state = NULL,
      due_at = NULL, version = version + 1 WHERE id = $1 AND status = 'active'`, [attempt.id, status, at, result]);
    return { rewardUpdates, accountId: attempt.account_id, id: attempt.id, status, result };
  }

  async function qualify(tx, week, id, phase, at, rescued = false) {
    await tx.query(`UPDATE tournament_players SET phase = $3, rescued = $4, phases = phases || $5::jsonb
      WHERE tournament_id = $1 AND account_id = $2`, [week.id, id, phase, rescued, JSON.stringify([phase])]);
    await addEvent(tx, week, id, `phase:${phase}:entry`, rescued ? "rescued" : "qualified", at, { phase });
    await award(tx, week, id, phase === 1 ? "semifinals" : "finals", at);
  }

  async function finishWeek(tx, week, ranking, at) {
    const podium = ranking.filter(({ rank }) => rank !== null).slice(0, 3);
    if (podium.length) {
      await tx.query("DELETE FROM tournament_medals");
      for (const player of podium) {
        await tx.query("INSERT INTO tournament_medals (account_id, tournament_id, place) VALUES ($1, $2, $3)", [player.id, week.id, player.rank]);
        await award(tx, week, player.id, "podiums", at);
        if (player.rank === 1) await award(tx, week, player.id, "victories", at);
        await addEvent(tx, week, player.id, "medal", "medal", at, { place: player.rank });
      }
    }
    const players = await all(tx, "SELECT * FROM tournament_players WHERE tournament_id = $1", [week.id]);
    for (const player of players) {
      const id = player.account_id;
      if (!allowedId(id)) continue;
      if (!week.config.weeklyV3 && !player.withdrew && player.phases.every((phase) =>
        week.standings[phase]?.find((entry) => entry.id === id)?.eligible)) await award(tx, week, id, "tournaments", at);
      await addEvent(tx, week, id, "end", "finished", at);
    }
    return podium;
  }

  async function finalComplete(tx, week) {
    const finalists = await all(tx, `SELECT p.account_id AS id,
      count(a.id) FILTER (WHERE a.status NOT IN ('active', 'incident'))::int AS played,
      coalesce(bool_or(a.status = 'active'), false) AS active
      FROM tournament_players p
      LEFT JOIN tournament_attempts a ON a.tournament_id = p.tournament_id AND a.account_id = p.account_id AND a.phase = 2
      WHERE p.tournament_id = $1 AND p.phase = 2 AND NOT p.withdrew GROUP BY p.account_id`, [week.id]);
    const remaining = finalists.filter(({ id }) => allowedId(id));
    return remaining.length > 0 && remaining.every(({ played, active }) => !active && played >= week.config.maximum);
  }

  async function closePhases(tx, week, now, allowEarlyCompletion = false) {
    const resolved = [];
    while (week.status === "open") {
      const phase = week.phase;
      const deadline = closesAt(week);
      if (now < deadline && !(allowEarlyCompletion && week.config.weeklyV3 && phase === 2 && await finalComplete(tx, week))) break;
      const at = Math.min(now, deadline);
      const active = await all(tx, `SELECT * FROM tournament_attempts
        WHERE tournament_id = $1 AND phase = $2 AND status = 'active' ORDER BY id FOR UPDATE`, [week.id, phase]);
      for (const attempt of active) resolved.push(await resolve(tx, week, attempt, "closing", at));
      const ranking = await standings(tx, week, phase, true);
      week.standings[phase] = ranking;
      if (phase === 0 && ranking.filter(({ eligible }) => eligible).length < week.config.minimumPlayers) {
        week.status = "cancelled";
        for (const player of ranking) await addEvent(tx, week, player.id, "end", "cancelled", at);
      } else {
        if (phase === 0 && !week.config.weeklyV3) {
          for (const player of ranking.filter(({ eligible }) => eligible)) await award(tx, week, player.id, "quarters", at);
        }
        if (phase < 2) {
          const qualified = ranking.filter(({ rank }) => rank !== null).slice(0, week.config.qualifications[phase]);
          const ids = new Set(qualified.map(({ id }) => id));
          for (const player of ranking) {
            await addEvent(tx, week, player.id, `phase:${phase}:closed`, "phase-closed", at, { phase });
            if (!ids.has(player.id) && !player.withdrew) await addEvent(tx, week, player.id, `phase:${phase}:eliminated`, "eliminated", at, { phase });
          }
          for (const { id } of qualified) await qualify(tx, week, id, phase + 1, at);
        } else {
          for (const player of ranking) await addEvent(tx, week, player.id, `phase:${phase}:closed`, "phase-closed", at, { phase });
          week.podium = await finishWeek(tx, week, ranking, at);
          week.status = "finished";
        }
      }
      week.phase++;
      if (week.status === "finished" || (week.end_at === null && week.status !== "open")) week.end_at = at;
      await tx.query(`UPDATE weekly_tournaments SET phase = $2, status = $3, standings = $4, podium = $5,
        end_at = $6 WHERE id = $1`,
      [week.id, week.phase, week.status, JSON.stringify(week.standings), JSON.stringify(week.podium), week.end_at]);
    }
    return resolved;
  }

  async function retireTrial(tx, trial, resolved) {
    const active = await all(tx, "SELECT * FROM tournament_attempts WHERE tournament_id = $1 AND status = 'active' ORDER BY id FOR UPDATE", [trial.id]);
    for (const attempt of active) resolved.push(await resolve(tx, trial, attempt, "closing", publicFrom));
    const ranking = await standings(tx, trial, trial.phase, true);
    trial.standings[trial.phase] = ranking;
    trial.config.boundaries[trial.phase + 1] = publicFrom;
    for (const { id } of ranking) await addEvent(tx, trial, id, "end", "cancelled", publicFrom);
    await tx.query(`UPDATE weekly_tournaments SET phase = phase + 1, status = 'cancelled', end_at = $2,
      config = $3, standings = $4 WHERE id = $1`, [trial.id, publicFrom, trial.config, JSON.stringify(trial.standings)]);
  }

  async function activateWeek(tx, now, resolved) {
    const calendar = tournamentWeek(now);
    const weeklyV3 = !!newCalendarFrom && calendar.id >= newCalendarFrom;
    const published = publicFrom !== undefined && now >= publicFrom;
    const trial = preview && await getWeek(tx, preview.id, true);
    if (published && trial?.status === "open") await retireTrial(tx, trial, resolved);
    if (!published && trial && (!weeklyV3 || trial.status === "open" || Number(trial.end_at) >= calendar.boundaries[0])) return trial;
    const window = !published && preview && !trial ? { ...calendar, id: preview.id, boundaries: [now, null, null, null], manual: true }
      : weeklyV3 ? { ...tournamentWeek(now, true), weeklyV3: true } : calendar;
    const existing = await getWeek(tx, window.id, true);
    if (existing) return existing;
    const previous = await one(tx, `SELECT config FROM weekly_tournaments WHERE start_at < $1
      AND id NOT LIKE 'essai-%' ORDER BY start_at DESC LIMIT 1`, [window.boundaries[0]]);
    const selected = readConfig(schedule(window.id)) ?? readConfig(previous?.config);
    if (!selected) {
      if (!warnedWeeks.has(window.id)) console.error("Configuration de tournoi indisponible", window.id);
      warnedWeeks.add(window.id);
      return null;
    }
    const config = { ...selected, ...window, difficulty: DEFAULT_BOT_DIFFICULTY,
      difficultyLabel: botDifficultyLabel(DEFAULT_BOT_DIFFICULTY), ...(window.weeklyV3 && { ruleVersion: "3.0" }) };
    const created = await one(tx, `INSERT INTO weekly_tournaments (id, start_at, end_at, config)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING *`, [window.id, window.boundaries[0], window.boundaries[3], config]);
    if (!created) return getWeek(tx, window.id, true);
    if (window.weeklyV3) {
      const reset = await one(tx, `INSERT INTO tournament_reward_epoch (version, tournament_id)
        VALUES (3, $1) ON CONFLICT DO NOTHING RETURNING version`, [created.id]);
      if (reset) {
        await tx.query("DELETE FROM tournament_awards");
        await tx.query("DELETE FROM tournament_events WHERE kind = 'badge'");
      }
    }
    if (published) {
      await tx.query(`INSERT INTO tournament_events (tournament_id, account_id, event_key, kind, created_at, payload)
        SELECT $1, id, 'open', 'open', $2, '{}' FROM accounts WHERE NOT is_demo_bot ON CONFLICT DO NOTHING`, [created.id, now]);
    } else {
      const accounts = await all(tx, "SELECT id FROM accounts WHERE NOT is_demo_bot");
      for (const { id } of accounts) if (allowedId(id)) await addEvent(tx, created, id, "open", "open", now);
    }
    return created;
  }

  function publish(updates) {
    for (const update of updates) {
      if (update.rewardUpdates?.updated.length) {
        invalidateRewardReads(db, update.rewardUpdates.updated, update.rewardUpdates.unlocked.length > 0);
        onRewards(update.rewardUpdates);
      }
      onUpdate(update.accountId, update.id, update.status);
    }
  }

  async function advance(now = time()) {
    const output = await db.transaction(async (tx) => {
      const stale = await all(tx, `SELECT * FROM weekly_tournaments WHERE status = 'open' AND start_at <= $1 AND
        (config->'boundaries'->>(phase + 1))::bigint <= $1 AND id <> $2 ORDER BY start_at FOR UPDATE`,
      [now, publicFrom !== undefined && now >= publicFrom ? preview?.id ?? "" : ""]);
      const resolved = [];
      for (const week of stale) resolved.push(...await closePhases(tx, week, now));
      const week = await activateWeek(tx, now, resolved);
      const manualAdvance = week?.status === "open" && week.config.manual && week.phase + 1 === preview?.phase;
      if (manualAdvance) {
        week.config.boundaries[week.phase + 1] ??= now;
        await tx.query("UPDATE weekly_tournaments SET config = $2 WHERE id = $1", [week.id, week.config]);
      }
      if (week?.status === "open") resolved.push(...await closePhases(tx, week, now, true));
      return { week, resolved, changed: manualAdvance || stale.length > 0 || resolved.length > 0 };
    });
    publish(output.resolved);
    const stamp = output.week && `${output.week.id}/${output.week.status}/${output.week.phase}/${resultsDay(output.week, now)}/${withdrawalOpen(output.week, now)}`;
    if (output.changed || stamp !== publishedWeek) onUpdate();
    publishedWeek = stamp;
    return output.week;
  }

  async function overview(account) {
    const now = time();
    const calendar = tournamentWeek(now, true);
    const publicEdition = publicFrom !== undefined && now >= publicFrom;
    let latest = publicEdition ? await getWeek(db, calendar.id) : undefined;
    if (!latest || latest.status === "open" && now >= closesAt(latest)) latest = await advance(now);
    if (!latest) return { now, week: null, nextStartsAt: publicFrom !== undefined && now < publicFrom ? publicFrom : undefined };
    const week = latest;
    const config = latest.config;
    if (latest.status === "open" && latest.phase === 0) await addEvent(db, latest, account.id, "open", "open", now);
    const player = await one(db, "SELECT * FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
    const currentPhase = Math.min(latest.phase, 2);
    const phase = player?.phase ?? currentPhase;
    const ranking = latest.status !== "open" || phase !== currentPhase ? latest.standings[phase] ?? []
      : await standings(db, latest, phase);
    const mine = ranking.find(({ id }) => id === account.id);
    const attempts = player ? await all(db, `SELECT id, phase, number, bots, status, result - 'hands' AS result FROM tournament_attempts
      WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 ORDER BY number, started_at`, [week.id, account.id, phase]) : [];
    const active = attempts.find(({ status }) => status === "active");
    const summary = mine ?? performance([], config.minimum);
    const eliminated = phase !== currentPhase || latest.status !== "open" && !mine?.eligible && !!player;
    const canPlay = latest.status === "open" && !eliminated && !player?.withdrew &&
      (!!player || currentPhase === 0) && !active && summary.count < config.maximum && now < closesAt(latest, currentPhase);
    const next = canPlay ? { number: summary.count + 1, bots: config.bots[currentPhase][summary.count] } : null;
    const visibleRanking = !eliminated && !player?.withdrew && (player || currentPhase === 0 || latest.status !== "open") ? ranking : [];
    const completedPhase = eliminated ? phase : phase - 1;
    const closedResult = latest.status === "open" && player && !player.withdrew &&
      latest.standings[completedPhase]?.find(({ id }) => id === account.id);
    const phaseOutcome = closedResult ? { phase: completedPhase, rank: closedResult.rank,
      average: closedResult.eligible ? closedResult.average : null,
      nextPhase: eliminated ? null : phase, rescued: player.rescued } : undefined;
    const history = await all(db, `SELECT w.id, w.config, w.end_at, w.status, w.podium, w.standings,
      (SELECT count(*)::int FROM tournament_players p WHERE p.tournament_id = w.id) AS participants
      FROM weekly_tournaments w WHERE w.status <> 'open' AND ($1 OR NOT COALESCE((w.config->>'manual')::boolean, false))
      ORDER BY w.start_at DESC LIMIT 30`, [canSeeTrial(account.id)]);
    const personalHistory = history.map((entry) => ({
      id: entry.id, week: entry.config.week, year: entry.config.year, name: entry.config.name, manual: !!entry.config.manual,
      start: entry.config.boundaries[0], end: Number(entry.end_at), status: entry.status, participants: entry.participants,
      podium: entry.podium.map(publicStanding), finalists: (entry.standings[2] ?? []).filter(({ rank }) => rank !== null).map(publicStanding),
      personal: entry.standings.flat().findLast(({ id }) => id === account.id),
    }));
    const weeklyV3 = !!config.weeklyV3;
    const rewardTargets = weeklyV3
      ? Object.fromEntries(Object.entries(newRewards).map(([category, definition]) => [category, definition.thresholds]))
      : Object.fromEntries(categories.map((category) => [category, thresholds]));
    const rewardRows = await all(db, `SELECT account_id, category, count(*) AS total FROM tournament_awards
      GROUP BY account_id, category
      UNION ALL SELECT account_id, 'rounds', total FROM tournament_round_rewards`);
    const rewards = Object.entries(rewardTargets).map(([category, targets]) => ({
      category,
      thresholds: targets,
      total: Number(rewardRows.find((row) => row.account_id === account.id && row.category === category)?.total ?? 0),
      population: targets.map((threshold) => rewardRows.filter((row) => row.category === category && Number(row.total) >= threshold && allowedId(row.account_id)).length),
    }));
    const events = await all(db, `SELECT tournament_id AS "tournamentId", event_key AS key, kind, payload, created_at AS at
      FROM tournament_events WHERE account_id = $1 AND viewed_at IS NULL AND kind <> 'badge' ORDER BY created_at DESC LIMIT 80`, [account.id]);
    const rewardEvents = await all(db, `SELECT tournament_id AS "tournamentId", event_key AS key, kind, payload,
      created_at AS at, viewed_at IS NULL AS unseen FROM tournament_events WHERE account_id = $1 AND kind = 'badge'`, [account.id]);
    const medals = await all(db, "SELECT account_id AS id, place FROM tournament_medals");
    const status = latest.status === "cancelled" ? "cancelled" : player?.withdrew ? "withdrawn" : eliminated ?
      summary.eligible ? "eliminated" : "unranked" : latest.status === "finished" ?
        mine?.rank === 1 ? "winner" : "finished" : !player ? currentPhase === 0 ? "not-registered" : "not-qualified"
        : summary.count >= config.maximum ? "maximum" : summary.eligible ? "eligible" : summary.count ? "registered"
          : player.rescued ? "rescued" : phase === 2 ? "finalist" : phase ? "qualified" : "registered";
    const sunday = resultsDay(latest, now);
    const nextStartsAt = publicFrom !== undefined && now < publicFrom ? publicFrom : sunday ? calendar.nextStartsAt : undefined;
    return {
      now, nextStartsAt, refreshAt: nextStartsAt ?? (weeklyV3 ? Math.min(closesAt(latest), config.boundaries[3]) : undefined),
      week: { id: latest.id, name: config.name, week: config.week, year: config.year, dates: config.boundaries, manual: !!config.manual,
        weeklyV3, resultsDay: sunday,
        phase: eliminated && latest.status === "open" ? phase : currentPhase, status: latest.status,
        rules: { version: config.ruleVersion, minimum: config.minimum, maximum: config.maximum, minimumPlayers: config.minimumPlayers,
          qualifications: config.qualifications, rescueHours: config.rescueHours, positionMaximum: config.positionMaximum,
          difficulty: config.difficulty === DEFAULT_BOT_DIFFICULTY ? "standard" : config.difficulty,
          difficultyEngine: config.difficulty, difficultyLabel: config.difficultyLabel ?? botDifficultyLabel(config.difficulty, true),
          variants: config.variants, bonuses: Object.entries(config.bonuses)
            .filter(([, bonus]) => bonus.active).map(([key, { value }]) => ({ key, value })) },
      },
      player: { ...summary, phase, rank: mine?.rank ?? null, status, canWithdraw: !!player && player.phase === currentPhase &&
        withdrawalOpen(latest, now) && !player.withdrew, registered: !!player },
      ranking: visibleRanking.map(publicStanding), phaseOutcome, next, active: active?.id ?? null,
      attempts: attempts.map(({ id, status: attemptStatus, result, ...row }) => ({
        id, ...row, status: attemptStatus, result, retained: summary.retained.includes(row.number) && !["incident", "active"].includes(attemptStatus),
      })),
      history: personalHistory, events, rewards, rewardEvents, ...(!weeklyV3 && { thresholds }),
      tournamentWins: weeklyV3 ? Number(rewardRows.find((row) => row.account_id === account.id && row.category === "victories")?.total ?? 0) : null,
      medals: Object.fromEntries(medals.filter(({ id }) => allowedId(id)).map(({ id, place }) => [id, place])),
    };
  }

  function publicStanding({ id, name, avatarStyle, avatarPhotoId, rank, count, wins, average, eligible, withdrew }) {
    return { id, name, avatarStyle, avatarPhotoId, rank, count, wins, average, eligible, withdrew };
  }

  async function start(account) {
    const week = await advance();
    if (!week) throw unavailable();
    const attempt = await db.transaction(async (tx) => {
      const current = await getWeek(tx, week.id, true);
      const now = time();
      const { phase, config } = current;
      if (current.status !== "open" || now < config.boundaries[phase] || now >= closesAt(current)) throw unavailable();
      if (await one(tx, "SELECT id FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [account.id])) {
        throw new TournamentError("Une manche est déjà en cours.");
      }
      if (phase === 0) await tx.query(`INSERT INTO tournament_players (tournament_id, account_id) VALUES ($1, $2)
        ON CONFLICT DO NOTHING`, [week.id, account.id]);
      const entry = await one(tx, "SELECT phase, withdrew FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
      if (!entry || entry.withdrew || entry.phase !== phase) throw new TournamentError("Cette phase du tournoi est verrouillée.");
      const { played } = await one(tx, `SELECT count(*)::int AS played FROM tournament_attempts WHERE
        tournament_id = $1 AND account_id = $2 AND phase = $3 AND status <> 'incident'`, [week.id, account.id, phase]);
      if (played >= config.maximum) throw new TournamentError("Toutes les manches de cette phase ont été jouées.");
      const number = played + 1;
      const bots = config.bots[phase][played];
      const state = createGame(account, number, bots, config, now);
      return one(tx, `INSERT INTO tournament_attempts
        (id, tournament_id, account_id, phase, number, bots, status, started_at, changed_at, due_at, state)
        VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $7, $8, $9) RETURNING *`,
      [randomUUID(), week.id, account.id, phase, number, bots, now, state.game.phaseDeadline, state]);
    });
    onUpdate(account.id, attempt.id, "active");
    return roundView(attempt, time());
  }

  async function readActive(accountId) {
    const row = await one(db, "SELECT * FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [accountId]);
    return row && roundView(row, time());
  }

  async function hasActive(accountId) {
    return !!await one(db, "SELECT id FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [accountId]);
  }

  async function attempt(id, accountId) {
    const row = await one(db, 'SELECT id, tournament_id AS "tournamentId", phase, number, bots, status, result FROM tournament_attempts WHERE id = $1 AND account_id = $2', [id, accountId]);
    if (!row) throw new TournamentError(failure, 404);
    return row;
  }

  async function updateAttempt(id, accountId, command, mode) {
    const reference = await one(db, "SELECT tournament_id FROM tournament_attempts WHERE id = $1 AND account_id = $2", [id, accountId]);
    if (!reference) throw new TournamentError(failure, 404);
    const output = await db.transaction(async (tx) => {
      const week = await getWeek(tx, reference.tournament_id, true);
      const row = await one(tx, "SELECT * FROM tournament_attempts WHERE id = $1 FOR UPDATE", [id]);
      if (row.status !== "active") return null;
      const now = time();
      const closingAt = closesAt(week, row.phase);
      if (now >= closingAt) return resolve(tx, week, row, "closing", closingAt);
      if (row.disconnected_at !== null && now >= Number(row.disconnected_at) + RECONNECT_MS) {
        return resolve(tx, week, row, "disconnected", Number(row.disconnected_at) + RECONNECT_MS);
      }
      if (mode === "abandon") return resolve(tx, week, row, "abandoned", now);
      if (mode === "disconnect" && row.disconnected_at === null) {
        await tx.query(`UPDATE tournament_attempts SET disconnected_at = $2, due_at = $3, version = version + 1 WHERE id = $1`,
          [id, now, Math.min(closingAt, now + RECONNECT_MS)]);
        return { accountId, id, accepted: true };
      }
      const paused = row.disconnected_at !== null;
      if (paused && mode !== "resume") return null;
      if (!row.state?.game || !row.state.game.players?.some(({ id: player }) => player === accountId)) {
        console.error("État de manche tournoi invalide", id);
        return resolve(tx, week, row, "incident", now);
      }
      let updated;
      try {
        updated = updateGame(row.state, command, accountId, Number(row.changed_at), now, week.config,
          paused ? Math.max(1, now - Number(row.disconnected_at)) : 0);
      } catch (error) {
        if (command) throw error;
        console.error("Incident du moteur de tournoi", id, error.name);
        return resolve(tx, week, row, "incident", now);
      }
      if (updated.state.game.phase === "results") {
        const validatedAt = time();
        return validatedAt >= closingAt ? resolve(tx, week, row, "closing", closingAt)
          : resolve(tx, week, row, "normal", validatedAt, updated.state);
      }
      if (updated.state === row.state) return null;
      await tx.query(`UPDATE tournament_attempts SET state = $2, changed_at = $3, due_at = $4, disconnected_at = NULL,
        version = version + 1 WHERE id = $1`, [id, updated.state, updated.at, Math.min(closingAt, updated.due)]);
      return { accountId, id, accepted: updated.accepted };
    });
    if (output) publish([output]);
    return output;
  }

  async function resume(accountId, connected) {
    const id = await one(db, "SELECT id FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [accountId]);
    if (id) await updateAttempt(id.id, accountId, null, connected ? "resume" : "disconnect");
    if (connected) return readActive(accountId);
  }

  async function due() {
    return all(db, `SELECT id, account_id, due_at FROM tournament_attempts WHERE status = 'active'
      ORDER BY due_at NULLS FIRST LIMIT 32`);
  }

  async function recover() {
    const now = time();
    // At startup sockets from the earlier process are unavailable. Keep their saved distribution and allow resumption.
    await db.query(`UPDATE tournament_attempts SET disconnected_at = $1, due_at = $2, version = version + 1
      WHERE status = 'active' AND disconnected_at IS NULL`, [now, now + RECONNECT_MS]);
    return advance(now);
  }

  async function withdraw(account, expected) {
    const week = await advance();
    if (!week) throw unavailable();
    const updates = await db.transaction(async (tx) => {
      const current = await getWeek(tx, week.id, true);
      const now = time();
      const { phase, config } = current;
      if (!withdrawalOpen(current, now) || (expected?.id && (current.id !== expected.id || phase !== expected.phase))) {
        throw new TournamentError("Le délai de désistement est terminé.");
      }
      const entry = await one(tx, "SELECT * FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
      if (!entry || entry.phase !== phase || entry.withdrew) throw new TournamentError("Le désistement est indisponible.");
      await tx.query("UPDATE tournament_players SET withdrew = true WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
      const launched = await all(tx, "SELECT * FROM tournament_attempts WHERE tournament_id = $1 AND account_id = $2 AND phase = $3",
        [week.id, account.id, phase]);
      const active = launched.find(({ status }) => status === "active");
      const resolved = active ? [await resolve(tx, current, active, "abandoned", now)] : [];
      if (phase > 0 && !launched.length && now < config.boundaries[phase] + config.rescueHours * 3_600_000) {
        const participants = await all(tx, "SELECT account_id, phase, withdrew FROM tournament_players WHERE tournament_id = $1", [week.id]);
        const ids = new Map(participants.map((player) => [player.account_id, player]));
        const replacement = current.standings[phase - 1].find(({ id, rank }) => {
          const player = ids.get(id);
          return rank !== null && allowedId(id) && player && !player.withdrew && player.phase === phase - 1;
        });
        const count = participants.filter((player) => player.phase === phase && !player.withdrew).length;
        if (replacement && count < config.qualifications[phase - 1]) await qualify(tx, current, replacement.id, phase, now, true);
      }
      return resolved;
    });
    publish(updates);
    onUpdate();
  }

  async function seen(account, events) {
    const clean = Array.isArray(events) ? events.slice(0, 80).filter((entry) => typeof entry?.tournamentId === "string" &&
      typeof entry.key === "string" && entry.tournamentId.length <= 20 && entry.key.length <= 80) : [];
    await db.query(`UPDATE tournament_events e SET viewed_at = $3 FROM jsonb_to_recordset($2::jsonb) j(week text, key text)
      WHERE e.account_id = $1 AND e.tournament_id = j.week AND e.event_key = j.key AND e.viewed_at IS NULL`,
    [account.id, JSON.stringify(clean.map(({ tournamentId, key }) => ({ week: tournamentId, key }))), time()]);
  }

  async function classicStats(accountId) {
    return one(db, "SELECT * FROM tournament_classic_stats WHERE account_id = $1", [accountId]);
  }

  async function roundTotals(now = time()) {
    return one(db, `SELECT count(*)::int AS "roundsTotal",
      count(*) FILTER (WHERE ended_at > $1)::int AS "rounds24h"
      FROM tournament_attempts WHERE status = 'normal'`, [now - 86_400_000]);
  }

  return { advance, overview, start, readActive, hasActive, attempt, updateAttempt, resume, due, recover, withdraw, seen, classicStats, roundTotals };
}

module.exports = { createTournamentStore, TournamentError };
