const { completedRoundsAfter } = require("../client/src/game/matchJournal.ts");
const { cleanRound } = require("./roundRating");

const eventKinds = new Set(["deal", "replace", "discard", "reaction", "incorrect", "penalty", "swap", "gift",
  "power", "turn-start", "dutch", "round-result"]);
const cardPattern = /^(?:(?:hearts|diamonds|clubs|spades)-(?:[2-9]|10|[AJQK])|joker-[12])$/;
const validCard = (card) => cardPattern.test(card?.id ?? "") && Number.isInteger(card.points) &&
  card.points >= -1 && card.points <= 15 && typeof card.blackKing === "boolean";

function readHubBoundary(hub, request, seats, starts, localUnranked) {
  const { entries, nextVariants } = request ?? {};
  const roundNumber = hub.resultsRound;
  const keys = Object.keys(hub.variants);
  if (!roundNumber || !Array.isArray(entries) || entries.length > 10_000 ||
      !keys.every((key) => typeof nextVariants?.[key] === "boolean")) return null;
  const roster = new Map(seats.map(({ id, isBot, starting, departure, zeroScoreRound }) =>
    [id, { seat_id: id, isBot, starting, departure, zeroScoreRound }]));
  const historyByMode = [new Map(), new Map()];
  let players = new Map();
  let journal, last, totals, previous;
  let number = 0;
  for (const raw of entries) {
    if (!raw || !eventKinds.has(raw.kind) || !Number.isFinite(raw.at)) return null;
    if (raw.kind === "deal") {
      if (number && last?.round !== number || raw.round !== number + 1 || raw.round > roundNumber ||
          !Array.isArray(raw.players) || raw.players.length < 2 || raw.players.length > 6 ||
          !!raw.isUnranked !== !!localUnranked?.has(raw.round) || starts && !starts.has(raw.round)) return null;
      number++;
      totals = historyByMode[raw.isUnranked ? 1 : 0];
      players = new Map();
      for (const player of raw.players) {
        const seat = roster.get(player?.id);
        const member = seats.find(({ id }) => id === player?.id);
        if (!seat || players.has(player.id) || !Array.isArray(player.cards) || player.cards.length > 6 ||
            !player.cards.every(validCard)) return null;
        const entry = { id: player.id, pseudo: member.pseudo, accountId: member.accountId, isBot: member.isBot };
        players.set(entry.id, entry);
      }
      if ([...players.values()].filter(({ isBot }) => !isBot).length !== 1) return null;
    } else if (raw.round !== number || !number || last?.round === number || ("playerId" in raw && !players.has(raw.playerId))) return null;

    let entry = { ...raw, matchId: `${hub.id}:${hub.gameNumber}`, sequence: (journal?.entry.sequence ?? 0) + 1 };
    if (raw.kind === "deal") {
      entry.players = raw.players.map(({ id, cards }) => {
        const { pseudo: name, accountId, isBot } = players.get(id);
        return { id, cards, name, accountId, isBot };
      });
    } else if (raw.kind === "round-result") {
      const bounds = { ...raw, scores: raw.scores, emptyHand: raw.emptyHand ?? null };
      if (!Array.isArray(raw.scores) || raw.scores.length !== players.size || !raw.scores.every((score) => players.has(score?.id))) return null;
      const registered = new Map([...roster].map(([id, seat]) => [id, { ...seat, departure: seat.departure ?? !hub.players.some((player) => player.id === id) }]));
      const cleaned = cleanRound(bounds, registered, previous);
      if (!cleaned) return null;
      const startingScore = Math.max(0, ...[...totals.values()].map(({ totalScore }) => totalScore));
      const scores = raw.scores.map((score) => {
        const old = totals.get(score.id);
        const startsAtZero = number === 1 || roster.get(score.id)?.zeroScoreRound === number;
        const total = (old?.totalScore ?? (startsAtZero ? 0 : startingScore)) + score.score;
        return { ...score, total, scoreHistory: [...(old?.scoreHistory ?? []), total] };
      });
      if (scores.some(({ total }, index) => total !== raw.scores[index].total)) return null;
      const best = Math.min(...scores.map(({ score }) => score));
      const fewest = Math.min(...scores.filter(({ score }) => score === best).map(({ remainingCards }) => remainingCards ?? 0));
      const winners = scores.filter(({ score, remainingCards }) => score === best && (best !== 0 || (remainingCards ?? 0) === fewest)).map(({ id }) => id);
      for (const { id, scoreHistory, total } of scores) totals.set(id, { totalScore: total, scoreHistory, displayName: players.get(id).pseudo });
      entry = { ...entry, scores, winners, dutchPenalty: raw.scores.some(({ id, base, score }) => id === raw.announcer && score > base) };
      last = entry;
      previous = cleaned;
    } else {
      if ("card" in raw && !validCard(raw.card) || raw.kind === "replace" && (!validCard(raw.added) || !validCard(raw.removed)) ||
          raw.kind === "swap" && (!Array.isArray(raw.cards) || raw.cards.length !== 2 ||
            raw.cards.some((target) => !players.has(target?.playerId) || !validCard(target.card))) ||
          raw.kind === "gift" && !players.has(raw.recipient) ||
          ["discard", "incorrect", "reaction", "penalty", "gift"].includes(raw.kind) && !validCard(raw.card) ||
          raw.kind === "reaction" && raw.openedAt !== null && (!Number.isFinite(raw.openedAt) || raw.openedAt > raw.at)) return null;
    }
    journal = { entry, previous: journal };
  }
  if (last?.round !== roundNumber || hub.endThreshold !== null && last.scores.some(({ total }) => total >= hub.endThreshold)) return null;
  const ids = new Set(last.scores.map(({ id }) => id));
  const history = (values) => Object.fromEntries([...values].filter(([id]) => !ids.has(id)));
  const next = Object.fromEntries(keys.map((key) => [key, nextVariants[key]]));
  return {
    matchId: `${hub.id}:${hub.gameNumber}`, journal, roundNumber, phase: "results", phaseDeadline: null,
    isUnranked: hub.isUnranked, openingPlayerId: null, variants: hub.variants, endThreshold: hub.endThreshold,
    departedScores: history(totals), otherModeScores: Object.fromEntries(historyByMode[hub.isUnranked ? 0 : 1]),
    players: last.scores.map(({ id, score, total, scoreHistory, left }) => ({
      ...players.get(id), roundScore: score, totalScore: total, scoreHistory, hasLeft: !!left, cards: [], handVersion: 0,
    })),
    drawPile: [], discardPile: [], currentPlayerId: null, turn: null, dutch: null,
    reaction: { reference: 0, presentedAt: null, notice: null },
    result: { emptyHandPlayerId: last.emptyHand ?? null, dutchAnnouncerId: last.announcer, dutchPenalty: last.dutchPenalty,
      winnerIds: last.winners, gameWinnerIds: [], nextVariants: next },
  };
}

function handoffRounds(state) { return completedRoundsAfter(state.journal, 0); }

module.exports = { readHubBoundary, handoffRounds };
