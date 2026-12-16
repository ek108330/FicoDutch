const { tournamentNotifications } = require("../shared/tournamentNotifications.ts");
const { randomUUID } = require("node:crypto");
const { DEFAULT_BOT_DIFFICULTY, botDifficultyLabel } = require("../shared/botDifficulty.ts");
const { getRoundResultView } = require("../client/src/game/hands.ts");
const { POINT, newRewards, tournamentWeek, readConfig, performance, rankPhase } = require("./tournamentRules");
const { RECONNECT_MS, createGame, updateGame, resultFromGame, roundView } = require("./tournamentGame");
const { recordRoundRewards, rewardCardCounts, invalidateRewardReads } = require("./rewards");
const { creditTournamentRatings } = require("./roundRating");
const { permitBatch, signPermit, readPermit, readDeviceKey, verifyJournal } = require("./tournamentLocal");
const { replayTournament, localTournamentResult } = require("../client/src/game/localTournament.ts");
const { tournamentEngineVersion } = require("../shared/tournamentLocalProtocol.ts");
const { rescueDeadline, openRescue, rescueCandidates, previousStandings } = require("./tournamentRescue");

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
const localIntakeDrainMs = 5_000;
const executionFor = (config, phase, number) => config.offlinePilot && !config.onlineRounds?.[phase]?.includes(number) ? "local" : "server";

function createTournamentStore(db, { schedule, preview, publicFrom, newCalendarFrom, allowedId, canSeeTrial = allowedId,
  offlineKey, offlineEdition, offlinePublicFrom, hasLocalIntake = () => false,
  notifications = tournamentNotifications, time = Date.now, onRewards = () => {}, onUpdate = () => {}, onRatings = () => {} }) {
  const warnedWeeks = new Set();
  let publishedWeek;

  async function addEvent(tx, week, id, key, kind, now, payload = {}) {
    if (!notifications && kind !== "rescue-open" && kind !== "rescue-qualified") return;
    await tx.query(`INSERT INTO tournament_events (tournament_id, account_id, event_key, kind, created_at, payload)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [week.id, id, key, kind, now, payload]);
  }

  async function award(tx, week, id, category, now) {
    if (!week.config.progressionV4) return;
    const earned = await one(tx, `INSERT INTO tournament_awards (tournament_id, account_id, category, earned_at)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING category`, [week.id, id, category, now]);
    if (!earned) return;
    await creditReward(tx, week, id, category, now);
  }

  async function creditReward(tx, week, id, category, now) {
    const { total } = await one(tx, `INSERT INTO tournament_reward_totals (account_id, category, total) VALUES ($1, $2, 1)
      ON CONFLICT (account_id, category) DO UPDATE SET total = tournament_reward_totals.total + 1 RETURNING total`, [id, category]);
    const threshold = Number(total);
    if (!notifications || !newRewards[category]?.thresholds.includes(threshold)) return;
    const badge = { category, threshold };
    await addEvent(tx, week, id, `badge:${category}:${total}`, "badge", now, badge);
    return badge;
  }

  async function getWeek(tx, id, lock = false) {
    return one(tx, `SELECT * FROM weekly_tournaments WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id]);
  }

  async function standings(tx, week, phase, frozen = false, includeProvisional = false, cutoff = null, historical = false) {
    const players = await all(tx, `SELECT p.account_id AS id, p.withdrew, p.phases, a.display_name AS name,
      a.avatar_style AS "avatarStyle"
      FROM tournament_players p JOIN accounts a ON a.id = p.account_id WHERE p.tournament_id = $1`, [week.id]);
    const rounds = await all(tx, `SELECT id, account_id, number, status, result -> 'points' AS points, result -> 'won' AS won
      FROM tournament_attempts WHERE tournament_id = $1 AND phase = $2
        AND ($3::bigint IS NULL OR ended_at < $3 OR ($4 AND status = 'closing' AND ended_at = $3))`,
    [week.id, phase, cutoff, historical]);
    const byAccount = new Map();
    for (const attempt of rounds) {
      if (!byAccount.has(attempt.account_id)) byAccount.set(attempt.account_id, []);
      byAccount.get(attempt.account_id).push({ ...attempt, result: { points: attempt.points, won: attempt.won } });
    }
    return rankPhase(players.filter(({ id, phases }) => phases.includes(phase) && allowedId(id)).map(({ phases: _phases, ...player }) => {
      const entries = byAccount.get(player.id) ?? [];
      return { ...player, ...performance(entries, week.config.minimum),
        ...(cutoff !== null && { results: entries.filter(({ status }) => status !== "incident").map(({ id }) => id) }) };
    }), previousStandings(week, phase), frozen, includeProvisional);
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
      const frozen = week.phase > attempt.phase || at >= closesAt(week, attempt.phase);
      const previousRank = frozen ? null : ranks.find(({ id }) => id === attempt.account_id)?.rank ?? null;
      const ranking = rankPhase(ranks.map((player) => player.id === attempt.account_id ? { ...player, ...next } : player),
        previousStandings(week, attempt.phase));
      rewardUpdates = await creditClassicRound(tx, attempt, round, scored, reactions, at);
      result = { ...scored, average: next.average, provisional: frozen || !next.eligible, retained: next.retained.includes(attempt.number),
        gain: old.eligible ? (next.top - old.top) / (POINT * week.config.minimum) : null,
        previousAverage: old.eligible ? old.average : null, previousRank, count: next.count,
        rank: frozen ? null : ranking.find(({ id }) => id === attempt.account_id)?.rank ?? null,
        gameUiVersion: state.gameUiVersion, hands: getRoundResultView(state.game),
        announcedDutch: round.announcer === attempt.account_id,
        rewards: rewardUpdates.unlocked.filter(({ accountId }) => accountId === attempt.account_id) };
    } else if (status !== "incident") {
      result = { points: 0, won: false };
    }
    if (week.config.progressionV4 && ["normal", "abandoned", "disconnected"].includes(status)) {
      const badge = await creditReward(tx, week, attempt.account_id, "rounds", at);
      if (badge) result.tournamentBadge = badge;
    }
    await tx.query(`UPDATE tournament_attempts SET status = $2, ended_at = $3, changed_at = $3, result = $4, state = NULL,
      due_at = NULL, version = version + 1 WHERE id = $1 AND status = 'active'`, [attempt.id, status, at, result]);
    return { rewardUpdates, accountId: attempt.account_id, id: attempt.id, status, result };
  }

  async function qualify(tx, week, id, phase, at, method = "standard") {
    const changed = await one(tx, `UPDATE tournament_players SET phase = $3, rescued = $4, phases = phases || $5::jsonb,
      qualifications = qualifications || $6::jsonb WHERE tournament_id = $1 AND account_id = $2
        AND phase = $3 - 1 AND NOT withdrew RETURNING account_id`,
    [week.id, id, phase, method !== "standard", JSON.stringify([phase]), JSON.stringify({ [phase]: { method, at } })]);
    if (!changed) return false;
    await addEvent(tx, week, id, `phase:${phase}:entry`, method === "deadline" ? "rescue-qualified" :
      method === "withdrawal" ? "rescued" : "qualified", at, { phase });
    await award(tx, week, id, phase === 1 ? "semifinals" : "finals", at);
    return true;
  }

  async function beginRescue(tx, week, phase, now) {
    const deadline = rescueDeadline(week, phase);
    if (deadline === null || week.rescues[phase] || now >= deadline || now >= closesAt(week, phase + 1)) return;
    const entrants = await all(tx, "SELECT account_id AS id, phase, phases, withdrew FROM tournament_players WHERE tournament_id = $1", [week.id]);
    const qualified = entrants.filter(({ phases }) => phases.includes(phase + 1)).length;
    const quota = week.config.qualifications[phase];
    if (qualified >= quota) return;
    week.rescues[phase] = { openedAt: now, deadline, qualified, quota };
    for (const { id, phase: entryPhase, withdrew } of entrants) {
      if (entryPhase !== phase || withdrew || !allowedId(id) ||
        week.standings[phase].some((row) => row.id === id && row.rank !== null)) continue;
      await addEvent(tx, week, id, `phase:${phase}:rescue`, "rescue-open", now, { phase, deadline });
    }
  }

  async function settleRescues(tx, week, now, creditedAccounts, cutoff = now) {
    const resolved = [];
    for (const phase of [0, 1]) {
      const rescue = week.rescues[phase];
      if (!rescue || rescue.closedAt != null) continue;
      const nextClose = closesAt(week, phase + 1);
      const end = Math.min(rescue.deadline, nextClose);
      if (rescue.qualified >= rescue.quota) {
        rescue.closedAt = now;
        rescue.reason = "quota";
        continue;
      }
      if (week.status === "open" && week.phase === phase + 1 && rescue.qualified < rescue.quota) {
        const rounds = await all(tx, `SELECT a.account_id, a.number, a.ended_at, a.status, a.result - 'hands' AS result
          FROM tournament_attempts a JOIN tournament_players p USING (tournament_id, account_id)
          WHERE a.tournament_id = $1 AND a.phase = $2 AND p.phase = $2 AND NOT p.withdrew AND a.number <= $3
            AND a.status IN ('normal', 'abandoned', 'disconnected') AND a.ended_at < $4`,
        [week.id, phase, week.config.minimum, Math.min(end, cutoff)]);
        const ranked = new Set(week.standings[phase].filter(({ rank }) => rank !== null).map(({ id }) => id));
        for (const { id, at, summary } of rescueCandidates(rounds, week.config.minimum, closesAt(week, phase), Math.min(end, cutoff))) {
          if (!allowedId(id) || ranked.has(id) || !await qualify(tx, week, id, phase + 1, at, "deadline")) continue;
          rescue.qualified++;
          (rescue.performances ??= {})[id] = summary;
          await tx.query(`UPDATE tournament_local_permits SET cancelled_at = $4
            WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 AND status = 'reserved' AND cancelled_at IS NULL`,
          [week.id, id, phase, at]);
          const active = await all(tx, `SELECT * FROM tournament_attempts
            WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 AND status = 'active' FOR UPDATE`, [week.id, id, phase]);
          for (const attempt of active) {
            // Attempts belong to one human. Keep this cancellation scoped to the qualifying player's bot rounds.
            if (attempt.state?.game?.players?.some((player) => player.id !== id && !player.isBot)) continue;
            resolved.push(await resolve(tx, week, attempt, "incident", at));
          }
          if (rescue.qualified === rescue.quota) {
            rescue.closedAt = at;
            rescue.reason = "quota";
            break;
          }
        }
      }
      if (rescue.closedAt == null && (now >= end || week.status !== "open" || week.phase > phase + 1)) {
        rescue.closedAt = Math.min(now, end);
        rescue.reason = now >= rescue.deadline && rescue.deadline <= nextClose ? "deadline" : "next-phase-closed";
        if (week.status === "open" && !rescue.qualified) {
          week.status = "finished";
          week.end_at = rescue.closedAt;
          week.podium = await finishWeek(tx, week, [], rescue.closedAt, now, creditedAccounts);
        }
      }
    }
    return resolved;
  }

  async function persistWeek(tx, week) {
    await tx.query(`UPDATE weekly_tournaments SET phase = $2, status = $3, standings = $4, podium = $5,
      end_at = $6, rescues = $7 WHERE id = $1`,
    [week.id, week.phase, week.status, JSON.stringify(week.standings), JSON.stringify(week.podium), week.end_at, week.rescues]);
  }

  async function recoverStandings(tx, week, phase) {
    const players = await all(tx, "SELECT account_id AS id, phases, withdrew FROM tournament_players WHERE tournament_id = $1", [week.id]);
    if (!players.some(({ phases }) => phases.includes(phase)) || players.some(({ withdrew }) => withdrew) ||
      phase > 0 && !week.standings[phase - 1]) return false;
    const ranking = await standings(tx, week, phase, false, false, closesAt(week, phase), true);
    const ranked = ranking.filter(({ rank }) => rank !== null);
    if (new Set(ranked.map(({ rank }) => rank)).size !== ranked.length) return false;
    const expected = new Set(ranked.slice(0, week.config.qualifications[phase]).map(({ id }) => id));
    if (week.status === "cancelled") expected.clear();
    if (players.some(({ id, phases }) => phases.includes(phase + 1) !== expected.has(id))) return false;
    week.standings[phase] = ranking.map((row) => ({ ...row, qualified: expected.has(row.id) }));
    return true;
  }

  function reportMissingStandings(week, phase) {
    const key = `${week.id}/${phase}`;
    if (warnedWeeks.has(key)) return;
    console.error("Repêchage indisponible : classement historique non vérifiable", week.id, phase + 1);
    warnedWeeks.add(key);
  }

  async function finishWeek(tx, week, ranking, at, now, creditedAccounts) {
    const podium = ranking.filter(({ rank }) => rank !== null && rank <= 3);
    if (week.config.progressionV4) {
      const changes = await creditTournamentRatings(tx, week.id, podium, now);
      const gains = new Map(changes.map(({ id, promised, credited }) => [id, { promised, credited }]));
      for (const player of podium) {
        const rnGain = gains.get(player.id);
        if (!rnGain) continue;
        player.rnGain = rnGain;
        if (rnGain.credited > 0) creditedAccounts.push(player.id);
        await addEvent(tx, week, player.id, "rating", "rating", at, { rnGain });
      }
    }
    if (podium.length) {
      await tx.query("DELETE FROM tournament_medals");
      for (const player of podium) {
        await tx.query("INSERT INTO tournament_medals (account_id, tournament_id, place) VALUES ($1, $2, $3)", [player.id, week.id, player.rank]);
        await award(tx, week, player.id, "podiums", at);
        if (player.rank === 1) await award(tx, week, player.id, "victories", at);
        await addEvent(tx, week, player.id, "medal", "medal", at, { place: player.rank });
      }
    }
    const players = await all(tx, "SELECT account_id AS id FROM tournament_players WHERE tournament_id = $1", [week.id]);
    for (const { id } of players) {
      if (!allowedId(id)) continue;
      await addEvent(tx, week, id, "end", "finished", at);
    }
    return podium;
  }

  async function finalComplete(tx, week) {
    const finalists = await all(tx, `SELECT count(a.id)::int AS completed
      FROM tournament_players p
      LEFT JOIN tournament_attempts a ON a.tournament_id = p.tournament_id AND a.account_id = p.account_id AND a.phase = 2
        AND a.status IN ('normal', 'abandoned', 'disconnected')
      WHERE p.tournament_id = $1 AND p.phase = 2 AND NOT p.withdrew GROUP BY p.account_id`, [week.id]);
    return finalists.length > 0 && finalists.every(({ completed }) => completed === week.config.maximum);
  }

  async function closePhases(tx, week, now, creditedAccounts, allowEarlyCompletion = false, cutoff = now) {
    const resolved = [];
    const before = JSON.stringify(week.rescues);
    let restored = false;
    const previous = week.phase - 1;
    const deadline = previous >= 0 ? rescueDeadline(week, previous) : null;
    if (week.status === "open" && deadline !== null && now < deadline) {
      if (!week.standings[previous]) restored = await recoverStandings(tx, week, previous);
      if (week.standings[previous]) await beginRescue(tx, week, previous, now);
      else reportMissingStandings(week, previous);
    }
    resolved.push(...await settleRescues(tx, week, now, creditedAccounts, cutoff));
    if (restored || before !== JSON.stringify(week.rescues)) await persistWeek(tx, week);
    while (week.status === "open") {
      const phase = week.phase;
      const deadline = closesAt(week);
      if (now < deadline && !(allowEarlyCompletion && week.config.weeklyV3 && phase === 2 && await finalComplete(tx, week))) break;
      // Stop play at the official deadline and let already-received HTTP requests finish admission before freezing.
      if (week.config.offlinePilot && now >= deadline &&
        (now < deadline + localIntakeDrainMs || hasLocalIntake(deadline))) break;
      if (week.config.offlinePilot && await one(tx, `SELECT id FROM tournament_local_permits
        WHERE tournament_id = $1 AND phase = $2 AND status = 'received' AND official LIMIT 1`, [week.id, phase])) break;
      const at = Math.min(now, deadline);
      const active = await all(tx, `SELECT * FROM tournament_attempts
        WHERE tournament_id = $1 AND phase = $2 AND status = 'active' ORDER BY id FOR UPDATE`, [week.id, phase]);
      const timed = rescueDeadline(week, phase) !== null;
      const completed = timed && await standings(tx, week, phase, false, false, deadline);
      const needsRescue = timed && completed.filter(({ rank }) => rank !== null).length < week.config.qualifications[phase];
      if (!needsRescue) for (const attempt of active) resolved.push(await resolve(tx, week, attempt, "closing", at));
      const ranking = await standings(tx, week, phase, true, false, timed ? deadline : null, timed && !needsRescue);
      week.standings[phase] = ranking;
      if (!timed && phase === 0 && ranking.filter(({ eligible }) => eligible).length < week.config.minimumPlayers) {
        week.status = "cancelled";
        for (const player of ranking) await addEvent(tx, week, player.id, "end", "cancelled", at);
      } else {
        if (phase < 2) {
          const qualified = ranking.filter(({ rank }) => rank !== null).slice(0, week.config.qualifications[phase]);
          const ids = new Set(qualified.map(({ id }) => id));
          for (const player of ranking) {
            player.qualified = ids.has(player.id);
            await addEvent(tx, week, player.id, `phase:${phase}:closed`, "phase-closed", at, { phase });
            if (!ids.has(player.id) && !player.withdrew && (!timed || player.rank !== null)) {
              await addEvent(tx, week, player.id, `phase:${phase}:eliminated`, "eliminated", at, { phase });
            }
          }
          for (const { id } of qualified) await qualify(tx, week, id, phase + 1, at);
          if (timed) {
            await beginRescue(tx, week, phase, now);
            for (const attempt of needsRescue ? active : []) {
              if (!week.rescues[phase] || attempt.number > week.config.minimum || ids.has(attempt.account_id)) {
                resolved.push(await resolve(tx, week, attempt, "closing", at));
              }
            }
            if (!qualified.length && !week.rescues[phase]) {
              week.status = "finished";
              week.end_at = Math.min(rescueDeadline(week, phase), closesAt(week, phase + 1));
              week.podium = await finishWeek(tx, week, [], week.end_at, now, creditedAccounts);
            }
          }
        } else {
          for (const player of ranking) await addEvent(tx, week, player.id, `phase:${phase}:closed`, "phase-closed", at, { phase });
          week.podium = await finishWeek(tx, week, ranking, at, now, creditedAccounts);
          week.status = "finished";
        }
      }
      week.phase++;
      if ((week.status === "finished" && phase === 2) || (week.end_at === null && week.status !== "open")) week.end_at = at;
      resolved.push(...await settleRescues(tx, week, now, creditedAccounts, cutoff));
      await persistWeek(tx, week);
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
    if (offlineEdition) {
      const existing = await getWeek(tx, offlineEdition, true);
      if (existing) return existing;
      const config = { ...readConfig({}), ...calendar, id: offlineEdition, name: "Essai du tournoi hors ligne",
        boundaries: [now, now + 172_800_000, now + 345_600_000, now + 518_400_000],
        offlinePilot: true, weeklyV3: true, progressionV4: true, ruleVersion: "4.0" };
      return await one(tx, `INSERT INTO weekly_tournaments (id, start_at, end_at, config)
        VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *`, [offlineEdition, now, config.boundaries[3], config])
        ?? getWeek(tx, offlineEdition, true);
    }
    const weeklyV3 = !!newCalendarFrom && calendar.id >= newCalendarFrom;
    const published = publicFrom !== undefined && now >= publicFrom;
    const trial = preview && await getWeek(tx, preview.id, true);
    if (published && trial?.status === "open") await retireTrial(tx, trial, resolved);
    if (!published && trial && (!weeklyV3 || trial.status === "open" || Number(trial.end_at) >= calendar.boundaries[0])) return trial;
    const window = !published && preview && !trial ? { ...calendar, id: preview.id, boundaries: [now, null, null, null], manual: true }
      : weeklyV3 ? { ...tournamentWeek(now, true), weeklyV3: true } : calendar;
    const existing = await getWeek(tx, window.id, true);
    if (existing) {
      // The former rules cancelled the week at the first standard deadline when too few players finished.
      // Recover only that transition, while its original extension is still available.
      const deadline = rescueDeadline(existing, 0);
      if (existing.status === "cancelled" && existing.phase === 1 && deadline !== null && now < deadline &&
        Number(existing.end_at) === closesAt(existing, 0) && !existing.rescues[0]) {
        if (existing.standings[0] || await recoverStandings(tx, existing, 0)) {
          existing.status = "open";
          existing.end_at = existing.config.boundaries[3];
          for (const { id, rank } of existing.standings[0]) {
            if (rank !== null && rank <= existing.config.qualifications[0] && allowedId(id)) {
              await qualify(tx, existing, id, 1, now);
            }
          }
          await beginRescue(tx, existing, 0, now);
          await persistWeek(tx, existing);
        } else reportMissingStandings(existing, 0);
      }
      return existing;
    }
    const previous = await one(tx, `SELECT config FROM weekly_tournaments WHERE start_at < $1
      AND id NOT LIKE 'essai-%' ORDER BY start_at DESC LIMIT 1`, [window.boundaries[0]]);
    const selected = readConfig(schedule(window.id)) ?? readConfig(previous?.config);
    if (!selected) {
      if (!warnedWeeks.has(window.id)) console.error("Configuration de tournoi indisponible", window.id);
      warnedWeeks.add(window.id);
      return null;
    }
    const { offlinePilot: pilotRequested, ...rules } = selected;
    const pilot = !!offlineKey && !published && !window.manual && pilotRequested;
    const offline = pilot || (!!offlineKey && published && weeklyV3 &&
      offlinePublicFrom !== undefined && window.boundaries[0] >= offlinePublicFrom);
    const release = window.weeklyV3 && (published || pilot) && await one(tx, "SELECT released_at FROM tournament_reward_epoch WHERE version = 4");
    const progressionV4 = release?.released_at != null && window.boundaries[0] >= Number(release.released_at);
    const config = { ...rules, ...window, difficulty: DEFAULT_BOT_DIFFICULTY,
      difficultyLabel: botDifficultyLabel(DEFAULT_BOT_DIFFICULTY), ...(window.weeklyV3 && { ruleVersion: progressionV4 ? "4.0" : "3.0" }),
      ...(progressionV4 && { progressionV4 }),
      ...(offline && { offlinePilot: true }) };
    const created = await one(tx, `INSERT INTO weekly_tournaments (id, start_at, end_at, config)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING *`, [window.id, window.boundaries[0], window.boundaries[3], config]);
    if (!created) return getWeek(tx, window.id, true);
    if (!notifications) return created;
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
        if (notifications) onRewards(update.rewardUpdates);
      }
      onUpdate(update.accountId, update.id, update.status);
    }
  }

  async function advance(now = time(), validatedBefore = now) {
    const output = await db.transaction(async (tx) => {
      const stale = await all(tx, `SELECT * FROM weekly_tournaments WHERE status = 'open' AND start_at <= $1 AND
        (config->'boundaries'->>(phase + 1))::bigint <= $1 AND id <> $2 ORDER BY start_at FOR UPDATE`,
      [now, publicFrom !== undefined && now >= publicFrom ? preview?.id ?? "" : ""]);
      const resolved = [];
      const creditedAccounts = [];
      for (const week of stale) resolved.push(...await closePhases(tx, week, now, creditedAccounts));
      const week = await activateWeek(tx, now, resolved);
      const manualAdvance = week?.status === "open" && week.config.manual && week.phase + 1 === preview?.phase;
      if (manualAdvance) {
        week.config.boundaries[week.phase + 1] ??= now;
        await tx.query("UPDATE weekly_tournaments SET config = $2 WHERE id = $1", [week.id, week.config]);
      }
      if (week?.status === "open") resolved.push(...await closePhases(tx, week, now, creditedAccounts, true, validatedBefore));
      return { week, resolved, creditedAccounts, changed: manualAdvance || stale.length > 0 || resolved.length > 0 };
    });
    publish(output.resolved);
    if (output.creditedAccounts.length) onRatings(output.creditedAccounts);
    const stamp = output.week && `${output.week.id}/${output.week.status}/${output.week.phase}/${resultsDay(output.week, now)}/${withdrawalOpen(output.week, now)}/${JSON.stringify(output.week.rescues)}`;
    if (output.changed || stamp !== publishedWeek) onUpdate();
    publishedWeek = stamp;
    return output.week;
  }

  function playWindow(week, player, accountId, now) {
    if (week.status !== "open" || player?.withdrew || !allowedId(accountId)) return null;
    const phase = player?.phase ?? 0;
    if (phase === week.phase && now >= week.config.boundaries[phase] && now < closesAt(week, phase)) {
      return { phase, maximum: week.config.maximum, rescue: null };
    }
    const rescue = openRescue(week, phase, now);
    if (!rescue || week.standings[phase].some(({ id, rank }) => id === accountId && rank !== null)) return null;
    return { phase, maximum: week.config.minimum, rescue };
  }

  async function frozenRanking(week, phase, now, live) {
    const saved = week.standings[phase] ?? [];
    if (rescueDeadline(week, phase) === null || !week.standings[phase]) return saved;
    const official = saved.filter(({ rank }) => rank !== null);
    const ranked = new Set(official.map(({ id }) => id));
    const active = openRescue(week, phase, now);
    const entries = await all(db, "SELECT account_id AS id, qualifications FROM tournament_players WHERE tournament_id = $1", [week.id]);
    const qualificationById = new Map(entries.map(({ id, qualifications }) => [id, qualifications[phase + 1]]));
    return [...official, ...live.filter(({ id }) => !ranked.has(id)).map((row) => {
      const qualified = qualificationById.get(row.id)?.method === "deadline";
      return { ...row, rank: null, horsClassement: true, qualified: qualified || (active && !row.withdrew ? undefined : false) };
    })];
  }

  async function overview(account) {
    const now = time();
    const calendar = tournamentWeek(now, true);
    const publicEdition = publicFrom !== undefined && now >= publicFrom;
    let latest = publicEdition ? await getWeek(db, calendar.id) : undefined;
    if (!latest || latest.status === "open" && (now >= closesAt(latest) ||
      Object.values(latest.rescues).some(({ closedAt, deadline }) => closedAt == null && now >= deadline))) latest = await advance(now);
    if (!latest) return { now, week: null, nextStartsAt: publicFrom !== undefined && now < publicFrom ? publicFrom : undefined };
    const week = latest;
    const config = latest.config;
    if (latest.status === "open" && latest.phase === 0) await addEvent(db, latest, account.id, "open", "open", now);
    const player = await one(db, "SELECT * FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
    const currentPhase = Math.min(latest.phase, 2);
    const window = playWindow(latest, player, account.id, now);
    const phase = player?.phase ?? window?.phase ?? currentPhase;
    const rescue = window?.rescue;
    const rankingFrozen = !!latest.standings[phase] && rescueDeadline(latest, phase) !== null;
    const canReadLive = rankingFrozen || (latest.status === "open" && (phase === currentPhase || rescue));
    const liveRanking = canReadLive ? await standings(db, latest, phase, false, true) : [];
    const ranking = latest.standings[phase] ? await frozenRanking(latest, phase, now, liveRanking) : liveRanking;
    const mine = ranking.find(({ id }) => id === account.id);
    const attempts = player ? await all(db, `SELECT id, phase, number, bots, status, result - 'hands' AS result FROM tournament_attempts
      WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 ORDER BY number, started_at`, [week.id, account.id, phase]) : [];
    const active = attempts.find(({ status }) => status === "active");
    const summary = mine ?? performance([], config.minimum);
    const eliminated = !rescue && (phase !== currentPhase || latest.status !== "open" && !mine?.eligible && !!player);
    const canPlay = window && !active && summary.count < window.maximum;
    const next = canPlay ? { number: summary.count + 1, bots: config.bots[phase][summary.count],
      execution: executionFor(config, phase, summary.count + 1) } : null;
    const visibleRanking = rankingFrozen ||
      !eliminated && !player?.withdrew && (player || currentPhase === 0 || latest.status !== "open") ? ranking : [];
    const completedPhase = eliminated ? phase : phase - 1;
    const closedRanking = player && completedPhase >= 0 && latest.standings[completedPhase] ?
      (completedPhase === phase ? ranking : await frozenRanking(latest, completedPhase, now,
        await standings(db, latest, completedPhase))) : undefined;
    const closedResult = latest.status === "open" && player && !player.withdrew && closedRanking?.find(({ id }) => id === account.id);
    const phaseOutcome = closedResult ? { phase: completedPhase, rank: closedResult.rank,
      average: closedResult.eligible || closedResult.horsClassement ? closedResult.average : null,
      nextPhase: eliminated ? null : phase, rescued: player.rescued, horsClassement: closedResult.horsClassement,
      qualification: player.qualifications[phase] } : undefined;
    const closedRankings = [];
    for (const past of [0, 1]) {
      if (!latest.standings[past] || (past === phase && !resultsDay(latest, now)) || rescueDeadline(latest, past) === null) continue;
      const rows = past === phase ? ranking : past === completedPhase && closedRanking ? closedRanking :
        await frozenRanking(latest, past, now, await standings(db, latest, past));
      closedRankings.push({ phase: past, rows: rows.map(publicStanding) });
    }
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
    const rewardRows = await all(db, "SELECT account_id, category, total FROM tournament_reward_totals");
    const rewards = Object.entries(newRewards).map(([category, { thresholds: targets }]) => ({
      category,
      thresholds: targets,
      total: Number(rewardRows.find((row) => row.account_id === account.id && row.category === category)?.total ?? 0),
      population: targets.map((threshold) => rewardRows.filter((row) => row.category === category && Number(row.total) >= threshold && allowedId(row.account_id)).length),
    }));
    const events = await all(db, `SELECT tournament_id AS "tournamentId", event_key AS key, kind, payload, created_at AS at
      FROM tournament_events WHERE account_id = $1 AND viewed_at IS NULL AND kind <> 'badge'
        AND ($2::boolean OR kind IN ('rescue-open', 'rescue-qualified')) ORDER BY created_at DESC LIMIT 80`, [account.id, notifications]);
    const rewardEvents = !notifications ? [] : await all(db, `SELECT e.tournament_id AS "tournamentId", e.event_key AS key, e.kind, e.payload,
      e.created_at AS at, e.viewed_at IS NULL AS unseen FROM tournament_events e JOIN weekly_tournaments w ON w.id = e.tournament_id
      WHERE e.account_id = $1 AND e.kind = 'badge' AND w.config->>'progressionV4' = 'true'
        AND e.payload->>'category' <> 'victories'`, [account.id]);
    const medals = await all(db, "SELECT account_id AS id, place FROM tournament_medals");
    const status = latest.status === "cancelled" ? "cancelled" : player?.withdrew ? "withdrawn" : eliminated ?
      summary.eligible ? "eliminated" : "unranked" : latest.status === "finished" ?
        mine?.rank === 1 ? "winner" : "finished" : !player ? phase === 0 ? "not-registered" : "not-qualified"
        : summary.count >= config.maximum ? "maximum" : summary.eligible ? "eligible" : summary.count ? "registered"
          : player.rescued ? "rescued" : phase === 2 ? "finalist" : phase ? "qualified" : "registered";
    const sunday = resultsDay(latest, now);
    const nextStartsAt = publicFrom !== undefined && now < publicFrom ? publicFrom : sunday ? calendar.nextStartsAt : undefined;
    return {
      now, viewer: account.id, nextStartsAt, refreshAt: rescue?.deadline ?? nextStartsAt ??
        (weeklyV3 ? Math.min(closesAt(latest), config.boundaries[3]) : undefined),
      week: { id: latest.id, name: config.name, week: config.week, year: config.year, dates: config.boundaries, manual: !!config.manual,
        weeklyV3, resultsDay: sunday, progressionV4: !!config.progressionV4, offlinePilot: !!config.offlinePilot,
        ...(config.offlinePilot && { botSchedule: config.bots[phase], serverRounds: config.onlineRounds?.[phase] ?? [] }),
        globalPhase: currentPhase, phase: latest.status === "open" ? phase : currentPhase, status: latest.status,
        rules: { version: config.ruleVersion, minimum: config.minimum, maximum: config.maximum, minimumPlayers: config.minimumPlayers,
          qualifications: config.qualifications, rescueHours: config.rescueHours, positionMaximum: config.positionMaximum,
          difficulty: config.difficulty === DEFAULT_BOT_DIFFICULTY ? "standard" : config.difficulty,
          difficultyEngine: config.difficulty, difficultyLabel: config.difficultyLabel ?? botDifficultyLabel(config.difficulty, true),
          variants: config.variants, bonuses: Object.entries(config.bonuses)
            .filter(([, bonus]) => bonus.active).map(([key, { value }]) => ({ key, value })) },
      },
      player: { ...summary, phase, rank: mine?.rank ?? null, provisionalRank: mine?.provisionalRank ?? null, status, canWithdraw: !!player && player.phase === currentPhase &&
        withdrawalOpen(latest, now) && !player.withdrew, registered: !!player },
      eligibleCount: ranking.filter(({ count, withdrew }) => count >= config.minimum && !withdrew).length,
      ranking: visibleRanking.map(publicStanding), rankingFrozen, phaseOutcome, next, active: active?.id ?? null,
      ...(rescue && { rescue: { phase, deadline: rescue.deadline, qualified: rescue.qualified, quota: rescue.quota } }),
      closedRankings,
      attempts: attempts.map(({ id, status: attemptStatus, result, ...row }) => ({
        id, ...row, status: attemptStatus, result, retained: summary.retained.includes(row.number) && !["incident", "active"].includes(attemptStatus),
      })),
      history: personalHistory, events, rewards, rewardEvents,
      tournamentWins: Number(rewardRows.find(({ account_id, category }) => account_id === account.id && category === "victories")?.total ?? 0),
      medals: Object.fromEntries(medals.filter(({ id }) => allowedId(id)).map(({ id, place }) => [id, place])),
    };
  }

  function publicStanding({ id, name, avatarStyle, rank, count, wins, average, eligible, withdrew, rnGain, horsClassement, qualified }) {
    return { id, name, avatarStyle, rank, count, wins, average, eligible, withdrew, rnGain, horsClassement, qualified };
  }

  async function start(account) {
    const week = await advance();
    if (!week) throw unavailable();
    const attempt = await db.transaction(async (tx) => {
      const current = await getWeek(tx, week.id, true);
      const now = time();
      const { config } = current;
      if (current.status !== "open") throw unavailable();
      if (await one(tx, "SELECT id FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [account.id])) {
        throw new TournamentError("Une manche est déjà en cours.");
      }
      const entry = await one(tx, "SELECT phase, withdrew FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
      const window = playWindow(current, entry, account.id, now);
      if (!window) throw new TournamentError("Cette phase du tournoi est verrouillée.");
      const { phase, maximum } = window;
      if (!entry) await tx.query(`INSERT INTO tournament_players (tournament_id, account_id) VALUES ($1, $2)
        ON CONFLICT DO NOTHING`, [week.id, account.id]);
      const { played } = await one(tx, `SELECT count(*)::int AS played FROM tournament_attempts WHERE
        tournament_id = $1 AND account_id = $2 AND phase = $3 AND status <> 'incident'`, [week.id, account.id, phase]);
      if (played >= maximum) throw new TournamentError("Toutes les manches de cette phase ont été jouées.");
      const number = played + 1;
      if (config.offlinePilot && await one(tx, `SELECT id FROM tournament_local_permits
        WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 AND number = $4`, [week.id, account.id, phase, number])) {
        throw new TournamentError("Cette manche est réservée à l’appareil Android qui a reçu son autorisation.");
      }
      const bots = config.bots[phase][played];
      const state = { ...createGame(account, number, bots, config, now), gameUiVersion: 2 };
      return one(tx, `INSERT INTO tournament_attempts
        (id, tournament_id, account_id, phase, number, bots, status, started_at, changed_at, due_at, state)
        VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $7, $8, $9) RETURNING *`,
      [randomUUID(), week.id, account.id, phase, number, bots, now, state.game.phaseDeadline, state]);
    });
    onUpdate(account.id, attempt.id, "active");
    return roundView(attempt, time());
  }

  async function prepareLocal(account, device, version) {
    if (!offlineKey || version !== tournamentEngineVersion || !readDeviceKey(device)) throw unavailable();
    const week = await advance();
    if (!week?.config.offlinePilot) throw unavailable();
    return db.transaction(async (tx) => {
      const current = await getWeek(tx, week.id, true);
      const now = time();
      const { config } = current;
      if (current.status !== "open") throw unavailable();
      if (await one(tx, "SELECT id FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [account.id])) {
        throw new TournamentError("Une manche est déjà en cours.");
      }
      const entry = await one(tx, "SELECT phase, withdrew FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
      const window = playWindow(current, entry, account.id, now);
      if (!window) throw new TournamentError("Cette phase du tournoi est verrouillée.");
      const { phase, maximum, rescue } = window;
      if (!entry) await tx.query(`INSERT INTO tournament_players (tournament_id, account_id) VALUES ($1, $2)
        ON CONFLICT DO NOTHING`, [week.id, account.id]);
      const { played } = await one(tx, `SELECT count(*)::int AS played FROM tournament_attempts
        WHERE tournament_id = $1 AND account_id = $2 AND phase = $3 AND status <> 'incident'`, [week.id, account.id, phase]);
      if (played < maximum && executionFor(config, phase, played + 1) === "server") {
        throw new TournamentError("Cette manche nécessite une connexion au serveur.");
      }
      const existing = await all(tx, `SELECT number, device_key, token FROM tournament_local_permits WHERE
        tournament_id = $1 AND account_id = $2 AND phase = $3 AND number > $4 ORDER BY number`, [week.id, account.id, phase, played]);
      if (existing.some(({ device_key }) => device_key !== device)) {
        throw new TournamentError("Les prochaines manches sont autorisées sur un autre appareil.");
      }
      const permits = [];
      for (let number = played + 1; number <= Math.min(maximum, played + permitBatch); number++) {
        if (executionFor(config, phase, number) === "server") break;
        const previous = existing.find((row) => row.number === number);
        if (previous) {
          permits.push({ permit: readPermit(previous.token, offlineKey), token: previous.token });
          continue;
        }
        const signed = signPermit({ ...current, phase }, account, number, now, offlineKey, rescue?.deadline);
        await tx.query(`INSERT INTO tournament_local_permits (id, tournament_id, account_id, phase, number, device_key, token)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [signed.permit.id, week.id, account.id, phase, number, device, signed.token]);
        permits.push(signed);
      }
      return { now, permits };
    });
  }

  async function receiveLocal(account, { token, journal, signature } = {}, receivedAt = time()) {
    if (!offlineKey || typeof token !== "string" || token.length > 4096) throw unavailable();
    const permit = readPermit(token, offlineKey);
    if (!permit || permit.player.id !== account.id || ![1, tournamentEngineVersion].includes(permit.version)) throw unavailable();
    const issued = await one(db, "SELECT device_key, token FROM tournament_local_permits WHERE id = $1", [permit.id]);
    if (!issued || issued.token !== token || !verifyJournal(issued.device_key, token, journal, signature)) throw unavailable();
    let proof;
    try { proof = JSON.parse(journal); }
    catch { throw new TournamentError("Journal de manche invalide.", 422); }
    if (!proof || !["normal", "abandoned", "disconnected"].includes(proof.outcome) ||
        !Number.isSafeInteger(proof.elapsed) || proof.elapsed < 0 || proof.elapsed > receivedAt - permit.issuedAt + 5_000) {
      throw new TournamentError("Durée ou résultat de manche invalide.", 422);
    }
    await db.transaction(async (tx) => {
      const week = await getWeek(tx, permit.tournamentId, true);
      if (!week?.config.offlinePilot) throw unavailable();
      const row = await one(tx, "SELECT status, received_at FROM tournament_local_permits WHERE id = $1 FOR UPDATE", [permit.id]);
      if (!["reserved", "invalid"].includes(row.status)) return;
      const previous = await one(tx, `SELECT id FROM tournament_local_permits WHERE tournament_id = $1 AND account_id = $2
        AND phase = $3 AND number < $4 AND cancelled_at IS NULL AND status NOT IN ('official', 'late') LIMIT 1`,
      [week.id, account.id, permit.phase, permit.number]);
      if (previous) throw new TournamentError("La manche précédente doit être validée en premier.");
      const entry = await one(tx, "SELECT phase, withdrew FROM tournament_players WHERE tournament_id = $1 AND account_id = $2", [week.id, account.id]);
      const official = week.status === "open" && week.phase === permit.phase && entry.phase === permit.phase && !entry.withdrew &&
        receivedAt < closesAt(week, permit.phase);
      await tx.query(`UPDATE tournament_local_permits SET received_at = $2, official = $3, journal = $4,
        outcome = $5, status = 'received' WHERE id = $1`, [permit.id, receivedAt, official, proof, proof.outcome]);
    });
    return settleLocal(permit.id);
  }

  const settling = new Map();
  function settleLocal(id) {
    const previous = settling.get(id);
    if (previous) return previous;
    const pending = finishLocal(id).finally(() => settling.delete(id));
    settling.set(id, pending);
    return pending;
  }

  async function finishLocal(id) {
    const stored = await one(db, "SELECT * FROM tournament_local_permits WHERE id = $1", [id]);
    if (stored.status !== "received") return { status: stored.status, result: stored.result };
    const permit = readPermit(stored.token, offlineKey);
    let state;
    if (permit) {
      try { state = replayTournament(permit, stored.journal).state; }
      catch { /* Invalid journals cannot change the standings or award any progress. */ }
    }
    const outcome = await db.transaction(async (tx) => {
      const week = await getWeek(tx, stored.tournament_id, true);
      const row = await one(tx, "SELECT * FROM tournament_local_permits WHERE id = $1 FOR UPDATE", [id]);
      if (row.status !== "received" || row.received_at !== stored.received_at) return { status: row.status, result: row.result };
      const at = Number(row.received_at);
      const validatedAt = time();
      const player = await one(tx, "SELECT phase, withdrew FROM tournament_players WHERE tournament_id = $1 AND account_id = $2",
        [week.id, row.account_id]);
      if (!row.official && week.status === "open" && week.phase === row.phase && row.number <= week.config.minimum &&
        at >= closesAt(week, row.phase) && validatedAt < (rescueDeadline(week, row.phase) ?? 0)) {
        // The standard intake drain may still be running. Revisit this journal after freezing the phase.
        return { status: "received", result: null };
      }
      const window = playWindow(week, player, row.account_id, validatedAt);
      const duringRescue = window?.rescue && row.phase === window.phase && row.number <= window.maximum;
      let updates;
      let result = null;
      const status = !state ? "invalid" : row.official || duringRescue ? "official" : "late";
      if (status === "official") {
        await tx.query(`INSERT INTO tournament_attempts
          (id, tournament_id, account_id, phase, number, bots, status, started_at, changed_at)
          VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$7)`,
        [id, week.id, row.account_id, row.phase, row.number, permit.bots, at]);
        updates = await resolve(tx, week, row, row.outcome, row.official ? at : validatedAt, state);
        result = updates.result;
      } else if (status === "late" && row.outcome === "normal") {
        const { round, reactions, result: scored } = localTournamentResult(permit, { state, at: 0, sequence: 0 });
        const rewardUpdates = await creditClassicRound(tx, row, round, scored, reactions, at);
        result = { ...scored, rewards: rewardUpdates.unlocked.filter(({ accountId }) => accountId === row.account_id) };
        updates = { accountId: row.account_id, id, status: "normal", rewardUpdates };
      }
      await tx.query("UPDATE tournament_local_permits SET status = $2, result = $3, journal = NULL WHERE id = $1", [id, status, result]);
      return { status, result, updates, rescueAt: status === "official" && !row.official ? validatedAt : undefined };
    });
    if (outcome.updates) publish([outcome.updates]);
    if (outcome.rescueAt !== undefined) await settleValidatedRescue(outcome.rescueAt);
    return { status: outcome.status, result: outcome.result };
  }

  async function recoverLocal() {
    if (!offlineKey) return;
    const rows = await all(db, `SELECT id FROM tournament_local_permits WHERE status = 'received'
      ORDER BY official DESC, received_at LIMIT 32`);
    for (const { id } of rows) await settleLocal(id);
  }

  async function readActive(accountId) {
    const row = await one(db, "SELECT * FROM tournament_attempts WHERE account_id = $1 AND status = 'active'", [accountId]);
    return row && roundView(row, time());
  }

  async function hasLocalPermit(id, accountId) {
    return !!await one(db, `SELECT id FROM tournament_local_permits
      WHERE id = $1 AND account_id = $2 AND status = 'reserved' AND cancelled_at IS NULL`, [id, accountId]);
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
    const reference = await one(db, "SELECT tournament_id, phase FROM tournament_attempts WHERE id = $1 AND account_id = $2", [id, accountId]);
    if (!reference) throw new TournamentError(failure, 404);
    const phaseUpdates = [];
    const creditedAccounts = [];
    let transition = false;
    let rescueAt;
    const output = await db.transaction(async (tx) => {
      const week = await getWeek(tx, reference.tournament_id, true);
      const now = time();
      if (week.status === "open" && week.phase === reference.phase && now >= closesAt(week)) {
        const before = week.phase;
        phaseUpdates.push(...await closePhases(tx, week, now, creditedAccounts));
        transition = before !== week.phase;
      }
      const row = await one(tx, "SELECT * FROM tournament_attempts WHERE id = $1 FOR UPDATE", [id]);
      if (row.status !== "active") return null;
      const standard = closesAt(week, row.phase);
      const mandatoryRescueRound = row.number <= week.config.minimum && (week.rescues[row.phase] ||
        (rescueDeadline(week, row.phase) !== null && week.phase === row.phase && now >= standard));
      const closingAt = mandatoryRescueRound ? Infinity : standard;
      async function complete(status, at, state) {
        if (row.number <= week.config.minimum && openRescue(week, row.phase, at)) rescueAt = at;
        return resolve(tx, week, row, status, at, state);
      }
      if (now >= closingAt) return resolve(tx, week, row, "closing", closingAt);
      if (row.disconnected_at !== null && now >= Number(row.disconnected_at) + RECONNECT_MS) {
        const disconnectedAt = Number(row.disconnected_at) + RECONNECT_MS;
        return complete("disconnected", now >= standard ? now : disconnectedAt);
      }
      if (mode === "abandon") return complete("abandoned", now);
      if (mode === "disconnect" && row.disconnected_at === null) {
        await tx.query(`UPDATE tournament_attempts SET disconnected_at = $2, due_at = $3, version = version + 1 WHERE id = $1`,
          [id, now, Math.min(closingAt, now + RECONNECT_MS)]);
        return { accountId, id, accepted: true };
      }
      const manualAt = row.manual_paused_at == null ? null : Number(row.manual_paused_at);
      if (mode === "pause" && manualAt !== null || mode === "unpause" && manualAt === null) return null;
      if (mode === "pause" && row.disconnected_at !== null) return null;
      if (manualAt !== null && mode !== "unpause") {
        if (mode !== "resume" || row.disconnected_at === null) {
          if (mandatoryRescueRound && row.disconnected_at === null && Number(row.due_at) <= now) {
            await tx.query("UPDATE tournament_attempts SET due_at = $2 WHERE id = $1", [id, Number.MAX_SAFE_INTEGER]);
          }
          return null;
        }
        await tx.query("UPDATE tournament_attempts SET disconnected_at = NULL, due_at = $2, version = version + 1 WHERE id = $1",
          [id, Number.isFinite(closingAt) ? closingAt : Number.MAX_SAFE_INTEGER]);
        return { accountId, id, accepted: true };
      }
      const paused = row.disconnected_at !== null;
      const frozenAt = manualAt ?? (paused ? Number(row.disconnected_at) : null);
      if (paused && mode !== "resume") return null;
      if (!row.state?.game || !row.state.game.players?.some(({ id: player }) => player === accountId)) {
        console.error("État de manche tournoi invalide", id);
        return resolve(tx, week, row, "incident", now);
      }
      let updated;
      try {
        updated = updateGame(row.state, command, accountId, Number(row.changed_at), now, week.config,
          frozenAt === null ? 0 : Math.max(1, now - frozenAt));
      } catch (error) {
        if (command) throw error;
        console.error("Incident du moteur de tournoi", id, error.name);
        return resolve(tx, week, row, "incident", now);
      }
      if (updated.state.game.phase === "results") {
        const validatedAt = time();
        if (validatedAt >= closingAt) {
          if (week.phase !== row.phase || row.number > week.config.minimum || rescueDeadline(week, row.phase) === null) {
            return resolve(tx, week, row, "closing", closingAt);
          }
          const before = week.phase;
          phaseUpdates.push(...await closePhases(tx, week, validatedAt, creditedAccounts));
          transition = transition || before !== week.phase;
          if (week.phase !== row.phase && !week.rescues[row.phase]) return null;
        }
        return complete("normal", validatedAt, updated.state);
      }
      if (updated.state === row.state && mode !== "pause") {
        if (mandatoryRescueRound && mode === "tick" && Number(row.due_at) <= now) {
          await tx.query("UPDATE tournament_attempts SET due_at = $2 WHERE id = $1",
            [id, updated.due == null ? Number.MAX_SAFE_INTEGER : Math.max(now + 12, updated.due)]);
        }
        return null;
      }
      const pausing = mode === "pause";
      const nextDue = pausing ? closingAt : Math.min(closingAt, updated.due ?? Infinity);
      await tx.query(`UPDATE tournament_attempts SET state = $2, changed_at = $3, due_at = $4, disconnected_at = NULL, manual_paused_at = $5,
        version = version + 1 WHERE id = $1`, [id, updated.state, updated.at,
        Number.isFinite(nextDue) ? nextDue : Number.MAX_SAFE_INTEGER, pausing ? now : null]);
      return { accountId, id, accepted: pausing || mode === "unpause" || updated.accepted };
    });
    publish(phaseUpdates);
    if (output) publish([output]);
    if (creditedAccounts.length) onRatings(creditedAccounts);
    if (transition) onUpdate();
    if (rescueAt !== undefined) await settleValidatedRescue(rescueAt);
    return output;
  }

  async function settleValidatedRescue(at) {
    // Let every validation from this server millisecond commit before assigning its places.
    await new Promise((resolve) => setTimeout(resolve, 1));
    await advance(time(), at + 1);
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
    // Restore the weekly phase and its original rescue window before replaying waiting local journals.
    await advance();
    await recoverLocal();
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
        const rescue = current.rescues[phase - 1];
        if (replacement && count < config.qualifications[phase - 1] && (!rescue || rescue.qualified < rescue.quota) &&
          await qualify(tx, current, replacement.id, phase, now, "withdrawal") && rescue) {
          rescue.qualified++;
          await settleRescues(tx, current, now, []);
          await persistWeek(tx, current);
        }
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
      FROM (SELECT ended_at FROM tournament_attempts WHERE status = 'normal'
        UNION ALL SELECT received_at FROM tournament_local_permits WHERE status = 'late' AND outcome = 'normal') AS rounds`, [now - 86_400_000]);
  }

  return { advance, overview, start, prepareLocal, receiveLocal, recoverLocal, readActive, hasActive, hasLocalPermit, attempt, updateAttempt,
    resume, due, recover, withdraw, seen, classicStats, roundTotals };
}

module.exports = { createTournamentStore, TournamentError };
