import assert from "node:assert/strict";
import test from "node:test";
import { createRound } from "../src/game/createRound.ts";
import { getMemorizedCards, getOtherMemorizedPositions, memorizeBotCards, memorizeCard } from "../src/game/memorization.ts";
import { DEFAULT_VARIANTS } from "../src/game/variants.ts";

const players = [
  { id: "host", pseudo: "Alice", totalScore: 0 },
  { id: "guest", pseudo: "Bob", totalScore: 0 },
];

for (const sixCards of [false, true]) {
  const limit = sixCards ? 3 : 2;
  test(`un joueur ne reçoit que ${limit} de ses cartes pendant la mémorisation`, () => {
    const round = createRound(players, { ...DEFAULT_VARIANTS, sixCards }, 100);
    const positions = Array.from({ length: limit }, (_, index) => index);
    const deadline = 15_000;
    const checked = positions.reduce((state, position) => memorizeCard(state, "guest", position, 14_999, deadline), round);
    assert.deepEqual(getMemorizedCards(checked, "guest"), positions.map((position) => {
      const { rank, suit } = round.players[1].cards[position];
      return { position, face: { rank, suit }, revealed: true };
    }));
    assert.deepEqual(getMemorizedCards(checked, "host"), []);
    assert.deepEqual(getOtherMemorizedPositions(checked, "host"), { guest: positions });
    assert.deepEqual(getOtherMemorizedPositions(checked, "guest"), { host: [] });
    assert.deepEqual(getOtherMemorizedPositions(checked, "spectator"), { host: [], guest: positions });
    assert.equal(memorizeCard(checked, "guest", limit, 14_999, deadline), checked);
    assert.equal(memorizeCard(checked, "guest", 0, 14_999, deadline), checked);
    const flippedDown = memorizeCard(checked, "guest", 0, 14_999, deadline, false);
    assert.deepEqual(getOtherMemorizedPositions(flippedDown, "host"), { guest: positions.slice(1) });
    assert.equal(getMemorizedCards(flippedDown, "guest")[0].revealed, undefined);
    const flippedUp = memorizeCard(flippedDown, "guest", 0, 14_999, deadline);
    assert.deepEqual(getOtherMemorizedPositions(flippedUp, "spectator"), { host: [], guest: [...positions.slice(1), 0] });
    assert.equal(memorizeCard(round, "guest", -1, 14_999, deadline), round);
    assert.equal(memorizeCard(round, "guest", 100, 14_999, deadline), round);
    assert.equal(memorizeCard(round, "guest", [0, 1], 14_999, deadline), round);
    assert.equal(memorizeCard(round, "unknown-player", 0, 14_999, deadline), round);
    assert.equal(memorizeCard(round, "guest", 0, 15_000, deadline), round);
    assert.deepEqual(getMemorizedCards({ ...checked, phase: "playing" }, "guest"), []);
    assert.deepEqual(getOtherMemorizedPositions({ ...checked, phase: "playing" }, "spectator"), {});
  });
}

test("les bots mémorisent leurs cartes sans afficher de retournement", () => {
  const round = createRound([...players, { id: "bot", pseudo: "Bot", isBot: true, totalScore: 0 }],
    { ...DEFAULT_VARIANTS, sixCards: true }, 100);
  const bot = round.players[2];
  const positions = getOtherMemorizedPositions(round, "host").bot;
  assert.deepEqual(positions, []);
  assert.deepEqual(memorizeBotCards(round)[2].botMemory?.map(({ cardId }) => cardId),
    bot.cards.slice(0, 3).map(({ id }) => id));
});
