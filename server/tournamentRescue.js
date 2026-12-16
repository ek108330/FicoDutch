const { DAY, firstNewWeek, performance } = require("./tournamentRules");

function rescueDeadline(week, phase) {
  const standard = week.config.boundaries[phase + 1];
  const timedEdition = week.config.weeklyV3 || (/^\d{4}-W\d{2}$/.test(week.id) && week.id >= firstNewWeek);
  return phase < 2 && timedEdition && !week.config.manual && Number.isFinite(standard) ? standard + DAY : null;
}

function openRescue(week, phase, now) {
  const rescue = week.rescues[phase];
  return week.status === "open" && rescue?.closedAt == null && rescue?.openedAt <= now && rescue.qualified < rescue.quota &&
    now < rescue.deadline && now < (week.config.boundaries[phase + 2] ?? Infinity) && week.phase === phase + 1 ? rescue : null;
}

function rescueCandidates(rounds, minimum, standard, cutoff) {
  const accounts = Map.groupBy(rounds, ({ account_id }) => account_id);
  return [...accounts].flatMap(([id, entries]) => {
    const mandatory = entries.toSorted((a, b) => Number(a.ended_at) - Number(b.ended_at) || a.number - b.number);
    if (mandatory.length < minimum) return [];
    const at = Number(mandatory[minimum - 1].ended_at);
    if (at < standard || at >= cutoff) return [];
    return [{ id, at, first: Number(mandatory[0].ended_at), summary: performance(mandatory.slice(0, minimum), minimum) }];
  }).sort((a, b) => a.at - b.at || b.summary.top - a.summary.top || a.first - b.first || a.id.localeCompare(b.id));
}

function previousStandings(week, phase) {
  const rescued = week.rescues[phase - 1]?.performances;
  return week.standings[phase - 1]?.map((row) => rescued?.[row.id] ? { ...row, ...rescued[row.id] } : row);
}

module.exports = { rescueDeadline, openRescue, rescueCandidates, previousStandings };
