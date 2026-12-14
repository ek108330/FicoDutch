import assert from "node:assert/strict";
import test from "node:test";
import { createRound } from "../src/game/createRound.ts";
import { seededRandom } from "../src/game/seededRandom.ts";
import { beginPlay, expireTurn } from "../src/game/turn.ts";
import { DEFAULT_VARIANTS } from "../src/game/variants.ts";

test("le mélange distribue équitablement les places sans dissocier les scores des identifiants", () => {
  const random = seededRandom("7d092d47bb004e458e134bb4e1fbbb03");
  for (let size = 2; size <= 6; size++) {
    const players = Array.from({ length: size }, (_, i) => ({
      id: String(i), pseudo: String(i), totalScore: i * 7,
      ...(i % 2 ? { isBot: true as const } : {}),
    }));
    const counts = players.map(() => Array<number>(size).fill(0));
    const trials = 1200;
    for (let i = 0; i < trials; i++) {
      const round = createRound(players, DEFAULT_VARIANTS, null, i + 1, random, true);
      const playing = beginPlay(round, 0, () => 0);
      const completed = expireTurn(playing, playing.turn!.number, playing.turn!.deadline);
      const next = completed.turn!.completed
        ? expireTurn(completed, completed.turn!.number, completed.turn!.deadline) : completed;
      assert.equal(next.currentPlayerId, round.players[1].id);
      round.players.forEach(({ id, totalScore }, seat) => {
        assert.equal(totalScore, Number(id) * 7);
        counts[Number(id)][seat]++;
      });
    }
    const expected = trials / size;
    for (const row of counts) for (const count of row) {
      assert.ok(Math.abs(count - expected) < expected * 0.23, JSON.stringify(counts));
    }
  }
});
