const { randomInt } = require("node:crypto");
const { DEFAULT_BOT_DIFFICULTY, isBotDifficulty } = require("../shared/botDifficulty.ts");

const DAY = 86_400_000;
const POINT = 120;
const phaseNames = ["Quarts", "Demi-finale", "Finale"];
const thresholds = [1, 2, 5, 10, 25, 50, 100];
const categories = ["tournaments", "quarters", "semifinals", "finals", "podiums", "victories"];
const firstNewWeek = "2026-W51";
const newRewards = require("../shared/tournamentRewards.json");
const defaults = {
  name: "Tournoi hebdomadaire",
  ruleVersion: "2.0",
  difficulty: DEFAULT_BOT_DIFFICULTY,
  variants: { sixCards: false, infinitePose: false, plusMinusOne: false, jokerPlus: false },
  bots: Array.from({ length: 3 }, () => Array.from({ length: 20 }, (_, i) => i % 5 + 1)),
  minimum: 10,
  maximum: 20,
  minimumPlayers: 2,
  qualifications: [8, 4, 1],
  rescueHours: 24,
  positionMaximum: 10,
  tiebreak: ["top", "topWins", "normal", "all", "previous", "wins", "sequence", "forfeits", "draw"],
  bonuses: { dutch: { value: 1, active: true }, perfect: { value: 1, active: true },
    domination: { value: 1, active: true }, counterDutch: { value: 1, active: false } },
};

const parisDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
const parisClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hourCycle: "h23",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });

function parisMidnight(day) {
  const parts = Object.fromEntries(parisClock.formatToParts(day).filter(({ type }) => type !== "literal").map(({ type, value }) => [type, Number(value)]));
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - day;
  return day - offset;
}

function tournamentWeek(now, newRules = false) {
  const parts = Object.fromEntries(parisDate.formatToParts(now).filter(({ type }) => type !== "literal").map(({ type, value }) => [type, Number(value)]));
  const midnight = Date.UTC(parts.year, parts.month - 1, parts.day);
  const monday = midnight - (new Date(midnight).getUTCDay() + 6) % 7 * DAY;
  const year = new Date(monday + 3 * DAY).getUTCFullYear();
  const jan4 = Date.UTC(year, 0, 4);
  const firstMonday = jan4 - (new Date(jan4).getUTCDay() + 6) % 7 * DAY;
  const week = 1 + (monday - firstMonday) / (7 * DAY);
  return { id: `${year}-W${String(week).padStart(2, "0")}`, year, week,
    nextStartsAt: parisMidnight(monday + 7 * DAY),
    boundaries: (newRules ? [0, 2, 4, 6] : [0, 3, 5, 7]).map((offset) => parisMidnight(monday + offset * DAY)) };
}

function readConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const config = { ...defaults, ...value };
  const integer = (n, low, high) => Number.isInteger(n) && n >= low && n <= high;
  const validBonuses = config.bonuses && Object.entries(defaults.bonuses).every(([key]) => {
    const bonus = config.bonuses[key];
    return bonus && typeof bonus.active === "boolean" && integer(bonus.value, 0, 100)
      && (key !== "counterDutch" || !bonus.active);
  });
  if (typeof config.name !== "string" || !config.name.trim() || config.name.length > 100 ||
      typeof config.ruleVersion !== "string" || !config.ruleVersion.trim() || config.ruleVersion.length > 32 ||
      !isBotDifficulty(config.difficulty) ||
      !config.variants || !Object.keys(defaults.variants).every((key) => typeof config.variants[key] === "boolean") ||
      !integer(config.minimum, 1, 20) || !integer(config.maximum, config.minimum, 20) ||
      !integer(config.minimumPlayers, 2, 1000) || !integer(config.rescueHours, 0, 24) ||
      !integer(config.positionMaximum, 1, 100) || !validBonuses ||
      !Array.isArray(config.qualifications) || config.qualifications.length !== 3 ||
      !integer(config.qualifications[0], 1, 8) || !integer(config.qualifications[1], 1, Math.min(4, config.qualifications[0])) ||
      config.qualifications[2] !== 1 || JSON.stringify(config.tiebreak) !== JSON.stringify(defaults.tiebreak) ||
      !Array.isArray(config.bots) || config.bots.length !== 3 || !config.bots.every((phase) =>
        Array.isArray(phase) && phase.length === 20 && phase.every((bots) => integer(bots, 1, 5)))) return null;
  // The private V2 rules use standard speed, standard cards, and the same 20 tables every phase.
  if (config.ruleVersion === "2.0" && (!["standard", DEFAULT_BOT_DIFFICULTY].includes(config.difficulty) || Object.keys(defaults.variants).some((key) => config.variants[key]) ||
      JSON.stringify(config.bots) !== JSON.stringify(defaults.bots))) return null;
  return Object.fromEntries(Object.keys(defaults).map((key) => [key, config[key]]));
}

function scoreRound(round, player, winners, config) {
  const order = [...round.scores].sort((a, b) => a.score - b.score || (a.score === 0 ? a.remainingCards - b.remainingCards : 0));
  const index = order.findIndex(({ id }) => id === player);
  const me = order[index];
  const equal = order.filter(({ score, remainingCards }) => score === me.score && (score !== 0 || remainingCards === me.remainingCards));
  const first = order.indexOf(equal[0]) + 1;
  const position = first + (equal.length - 1) / 2;
  const won = winners.includes(player);
  const positionPoints = config.positionMaximum * POINT * (order.length - position) / (order.length - 1);
  const conditions = { dutch: won && round.announcer === player, perfect: me.base === 0, domination: won && order[1].score - me.score >= 10 };
  const bonuses = Object.entries(conditions).flatMap(([key, achieved]) => achieved && config.bonuses[key].active
    ? [{ key, points: config.bonuses[key].value * POINT }] : []);
  return { first, tied: equal.length, positionPoints, bonuses, points: positionPoints + bonuses.reduce((sum, { points }) => sum + points, 0), won };
}

function performance(attempts, minimum) {
  const rounds = attempts.filter(({ status }) => status !== "active" && status !== "incident").map(({ number, status, result }) =>
    ({ number, status, points: result?.points ?? 0, won: !!result?.won }));
  const ordered = rounds.toSorted((a, b) => b.points - a.points || Number(b.won) - Number(a.won) || a.number - b.number);
  const top = ordered.slice(0, minimum);
  const sum = (items) => items.reduce((total, { points }) => total + points, 0);
  return {
    count: rounds.length, normal: rounds.filter(({ status }) => status === "normal").length,
    abandoned: rounds.filter(({ status }) => status === "abandoned").length,
    disconnected: rounds.filter(({ status }) => status === "disconnected").length,
    closing: rounds.filter(({ status }) => status === "closing").length,
    incidents: attempts.filter(({ status }) => status === "incident").length,
    wins: rounds.filter(({ won }) => won).length, topWins: top.filter(({ won }) => won).length,
    top: sum(top), all: sum(rounds), retained: top.map(({ number }) => number), sequence: top.map(({ points }) => points),
    average: top.length ? sum(top) / (POINT * top.length) : null,
    improveAbove: rounds.length >= minimum ? top.at(-1).points / POINT : null,
    eligible: rounds.length >= minimum,
  };
}

function compareFirst(a, b) {
  return b.top - a.top || b.topWins - a.topWins || b.normal - a.normal || b.all * a.count - a.all * b.count;
}

function compareRemaining(a, b) {
  return b.wins - a.wins || (a.sequence.map((score, i) => b.sequence[i] - score).find(Boolean) ?? 0) ||
    a.abandoned + a.disconnected - b.abandoned - b.disconnected;
}

function rankPhase(players, previous = [], frozen = false) {
  const previousById = new Map(previous.map((player) => [player.id, player]));
  const compare = (a, b) => {
    const oldA = previousById.get(a.id);
    const oldB = previousById.get(b.id);
    return compareFirst(a, b) || (oldA && oldB ? compareFirst(oldA, oldB) || compareRemaining(oldA, oldB) : 0) ||
      compareRemaining(a, b);
  };
  const eligible = players.filter(({ eligible, withdrew }) => eligible && !withdrew).sort(compare);
  if (frozen) {
    for (let begin = 0; begin < eligible.length;) {
      let end = begin + 1;
      while (end < eligible.length && compare(eligible[begin], eligible[end]) === 0) end++;
      for (let i = end - 1; i > begin; i--) {
        const j = randomInt(begin, i + 1);
        [eligible[i], eligible[j]] = [eligible[j], eligible[i]];
      }
      if (end - begin > 1) for (let i = begin; i < end; i++) eligible[i] = { ...eligible[i], drawOrder: i + 1 };
      begin = end;
    }
  }
  return [...eligible.map((player, index) => ({ ...player,
    rank: frozen ? index + 1 : eligible.findIndex((other) => compare(player, other) === 0) + 1 })),
  ...players.filter(({ eligible, withdrew }) => !eligible || withdrew).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map((player) => ({ ...player, rank: null }))];
}

module.exports = { POINT, DAY, phaseNames, thresholds, categories, firstNewWeek, newRewards, defaults,
  tournamentWeek, readConfig, scoreRound, performance, rankPhase };
