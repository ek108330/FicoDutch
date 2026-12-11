import assert from "node:assert/strict";
import test from "node:test";
import { createRound } from "../src/game/createRound.ts";
import type { GameState } from "../src/game/gameTypes.ts";
import { readRoundPacket, roundPacket, type RoundView } from "../src/game/roundViewSync.ts";
import { beginPlay, getTurnView, playTurn } from "../src/game/turn.ts";
import { DEFAULT_VARIANTS } from "../src/game/variants.ts";

const players = [
  { id: "host", pseudo: "Alice", totalScore: 0 },
  { id: "guest", pseudo: "Bob", totalScore: 0 },
];
const start = () => beginPlay(createRound(players, DEFAULT_VARIANTS, 100), 1_000, () => 0);
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function project(state: GameState, viewer: string, time: number): RoundView {
  const turn = getTurnView(state, viewer, time)!;
  return { phase: "playing", clockVersion: 1, roundNumber: state.roundNumber, remainingMs: turn.remainingMs,
    playerIds: players.map(({ id }) => id), variants: state.variants, turn };
}

test("les mises à jour de pioche reconstruisent uniquement la vue autorisée pour le destinataire", () => {
  const before = start();
  const after = playTurn(before, "host", 1, { kind: "draw", source: "deck" }, 1_100);
  for (const { id } of players) {
    const snapshot = roundPacket(1, 1, project(before, id, 1_000));
    const baseline = readRoundPacket(wire(snapshot), 1)!;
    const view = project(after, id, 1_100);
    const message = roundPacket(1, 2, view, baseline);
    assert.equal(message.type, "round-delta");
    if (message.type !== "round-delta") assert.fail();
    assert.equal(message.turn.hasDrawn, true);
    assert.equal(Object.hasOwn(message.turn, "players"), false);
    assert.equal(Object.hasOwn(message.turn, "drawnCard"), id === "host");
    assert.deepEqual(readRoundPacket(wire(message), 1, baseline), { sequence: 2, view: wire(view) });
  }
});

test("un trou de séquence attend une vue complète et un changement d’horloge repart d’une nouvelle vue", () => {
  const state = start();
  const first = project(state, "guest", 1_000);
  const second = project(state, "guest", 1_200);
  const last = project(state, "guest", 1_300);
  const frozen = readRoundPacket(wire(roundPacket(2, 1, first)), 2)!;
  const missed = roundPacket(2, 3, last, { sequence: 2, view: second });
  assert.equal(missed.type, "round-delta");
  assert.equal(readRoundPacket(wire(missed), 2, frozen), null);
  assert.equal(readRoundPacket(wire(missed), 3, frozen), undefined);
  assert.equal(readRoundPacket(wire(roundPacket(2, 1, first)), 2, frozen), undefined);
  const recovered = readRoundPacket(wire(roundPacket(2, 4, last)), 2, frozen);
  assert.deepEqual(recovered, { sequence: 4, view: wire(last) });
  assert.equal(roundPacket(2, 5, { ...last, clockVersion: 2 }, recovered!).type, "round-view");
});
