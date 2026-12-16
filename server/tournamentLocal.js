const { createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } = require("node:crypto");
const { tournamentEngineVersion } = require("../shared/tournamentLocalProtocol.ts");

const permitBatch = 3;
const maxJournalBytes = 90_000;

function signPermit(week, account, number, issuedAt, secret, closesAt = week.config.boundaries[week.phase + 1]) {
  const { phase, config } = week;
  const permit = {
    id: randomUUID(), tournamentId: week.id, phase, number, issuedAt,
    closesAt, gameUiVersion: 2, version: tournamentEngineVersion, seed: randomBytes(16).toString("hex"),
    player: { id: account.id, name: account.name }, bots: config.bots[phase][number - 1],
    config: { variants: config.variants, difficulty: config.difficulty, positionMaximum: config.positionMaximum, bonuses: config.bonuses },
  };
  const payload = Buffer.from(JSON.stringify(permit)).toString("base64url");
  return { permit, token: `${payload}.${signature(payload, secret).toString("base64url")}` };
}

function signature(payload, secret) {
  return createHmac("sha256", secret).update(payload).digest();
}

function readPermit(token, secret) {
  const [payload, tag, ...extra] = token.split(".");
  if (!payload || !tag || extra.length) return null;
  const expected = signature(payload, secret);
  const actual = Buffer.from(tag, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) return null;
  return JSON.parse(Buffer.from(payload, "base64url"));
}

function readDeviceKey(value) {
  if (typeof value !== "string" || !/^[\w-]{122}$/.test(value)) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(value, "base64url"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1" ? key : null;
  } catch {
    return null;
  }
}

function verifyJournal(device, token, journal, tag) {
  const key = readDeviceKey(device);
  return !!key && typeof tag === "string" && /^[\w-]{86}$/.test(tag) &&
    typeof journal === "string" && Buffer.byteLength(journal) <= maxJournalBytes &&
    verify("sha256", Buffer.from(`${token}\n${journal}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(tag, "base64url"));
}

module.exports = { permitBatch, signPermit, readPermit, readDeviceKey, verifyJournal };
