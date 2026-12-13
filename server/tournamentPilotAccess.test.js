const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { openDatabase } = require("./database");
const { createTournamentStore } = require("./tournamentStore");
const { issuePilotGrant, readPilotGrant, provisionPilotAccount } = require("./tournamentPilotAccess");

test("les codes du tournoi sont limités à Kevin et TestPC, à l’origine d’essai et à un usage", async () => {
  const key = randomBytes(32);
  const audience = "https://tournoi-test.onrender.com";
  const now = Date.parse("2026-12-13T21:40:00Z");
  const account = { id: randomUUID(), handle: "TestPC", name: "TestPC", avatarStyle: 2 };
  assert.equal(issuePilotGrant({ ...account, handle: "Visiteur" }, key, audience, now), null);
  const code = issuePilotGrant(account, key, audience, now);
  assert.equal(readPilotGrant(code, key, "https://ficodutch-preprod.onrender.com", now), null);
  assert.equal(readPilotGrant(code, key, audience, now + 600_000), null);
  assert.equal(readPilotGrant(code + "x", key, audience, now), null);
  const grant = readPilotGrant(code, key, audience, now + 1);
  assert.equal(grant.id, account.id);
  const db = await openDatabase({ local: "memory://", url: "" });
  try {
    await db.migrate(readFileSync(join(__dirname, "tournamentSchema.sql"), "utf8"));
    const first = await provisionPilotAccount(db, grant);
    assert.equal(first.id, account.id);
    assert.equal(first.password_hash, "pilot-sign-in-only");
    assert.equal(await provisionPilotAccount(db, grant), null);
    const kevin = { ...account, id: randomUUID(), handle: "Kevin", name: "Kevin" };
    assert.equal(readPilotGrant(issuePilotGrant(kevin, key, audience, now), key, audience, now).id, kevin.id);
    const options = { schedule: () => ({}), offlineEdition: "essai-offline-01", offlineKey: key,
      allowedId: (id) => id === account.id, time: () => now };
    const store = createTournamentStore(db, options);
    const week = await store.advance();
    assert.equal(week.config.boundaries[1], now + 172_800_000);
    assert.equal(week.config.progressionV4, true);
    assert.equal((await store.overview(account)).next.execution, "local");
    assert.equal((await createTournamentStore(db, { ...options, time: () => now + 600_000 }).advance()).id, week.id);
  } finally { await db.close(); }
});
