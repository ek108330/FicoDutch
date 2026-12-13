export const POINT = 120;
type ScoredRound = { announcer: string | null; scores: { id: string; score: number; base: number; remainingCards?: number }[] };
type ScoredAttempt = { number: number; status: string; result: { points?: number; won?: boolean } | null };
export type ScoreConfig = { positionMaximum: number; bonuses: Record<string, { value: number; active: boolean }> };

export function scoreRound(round: ScoredRound, player: string, winners: string[], config: ScoreConfig) {
  const order = [...round.scores].sort((a, b) => a.score - b.score ||
    (a.score === 0 && a.remainingCards !== undefined && b.remainingCards !== undefined ? a.remainingCards - b.remainingCards : 0));
  const index = order.findIndex(({ id }) => id === player);
  const me = order[index];
  const equal = order.filter(({ score, remainingCards }) => score === me.score && (score !== 0 || remainingCards === me.remainingCards));
  const first = order.indexOf(equal[0]) + 1;
  const position = first + (equal.length - 1) / 2;
  const won = winners.includes(player);
  const positionPoints = config.positionMaximum * POINT * (order.length - position) / (order.length - 1);
  const conditions: Record<string, boolean> = { dutch: won && round.announcer === player, perfect: me.base === 0, domination: won && order[1].score - me.score >= 10 };
  const bonuses = Object.entries(conditions).flatMap(([key, achieved]) => achieved && config.bonuses[key].active
    ? [{ key, points: config.bonuses[key].value * POINT }] : []);
  return { first, tied: equal.length, positionPoints, bonuses, points: positionPoints + bonuses.reduce((sum, { points }) => sum + points, 0), won };
}

export function performance(attempts: ScoredAttempt[], minimum: number) {
  const rounds = attempts.filter(({ status }) => status !== "active" && status !== "incident").map(({ number, status, result }) =>
    ({ number, status, points: result?.points ?? 0, won: !!result?.won }));
  const ordered = rounds.toSorted((a, b) => b.points - a.points || Number(b.won) - Number(a.won) || a.number - b.number);
  const top = ordered.slice(0, minimum);
  const sum = (items: typeof rounds) => items.reduce((total, { points }) => total + points, 0);
  return {
    count: rounds.length, normal: rounds.filter(({ status }) => status === "normal").length,
    abandoned: rounds.filter(({ status }) => status === "abandoned").length,
    disconnected: rounds.filter(({ status }) => status === "disconnected").length,
    closing: rounds.filter(({ status }) => status === "closing").length,
    incidents: attempts.filter(({ status }) => status === "incident").length,
    wins: rounds.filter(({ won }) => won).length, topWins: top.filter(({ won }) => won).length,
    top: sum(top), all: sum(rounds), retained: top.map(({ number }) => number), sequence: top.map(({ points }) => points),
    average: top.length ? sum(top) / (POINT * top.length) : null,
    improveAbove: rounds.length >= minimum ? top.at(-1)!.points / POINT : null,
    eligible: rounds.length >= minimum,
  };
}
