const { randomInt, randomUUID } = require("node:crypto");
const engine = require("../client/src/game/tournamentEngine.ts");

const RECONNECT_MS = 120_000;
const random = () => randomInt(2 ** 32) / 2 ** 32;
const createGame = (account, number, bots, config, at) => engine.createGame(account, number, bots, config, at, random, () => randomUUID());
const updateGame = (saved, command, actor, previousAt, now, config, pausedFor = 0) =>
  engine.updateGame(saved, command, actor, previousAt, now, config, random, pausedFor);

module.exports = { RECONNECT_MS, createGame, updateGame, resultFromGame: engine.resultFromGame, roundView: engine.roundView };
