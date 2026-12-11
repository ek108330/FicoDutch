const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const test = require("node:test");
const { createGuestSessions } = require("./guestSessions");
const { openDatabase } = require("./database");
const { sessionLengthMs } = require("../shared/accountTiming.json");

test("les sessions invitées simultanées partagent leur identité par jeton et réservent des pseudos distincts", async () => {
  const sessions = await createGuestSessions(null);
  const token = () => randomBytes(32).toString("hex");
  const shared = token();
  const [first, second, ...others] = await Promise.all([sessions.open(shared), sessions.open(shared),
    ...Array.from({ length: 60 }, () => sessions.open(token()))]);
  assert.deepEqual(first, second);
  assert.deepEqual(first, sessions.read(shared));
  assert.equal(new Set([first, ...others].map(({ name }) => name.toLowerCase())).size, 61);
  for (const { name, initials } of [first, ...others]) {
    assert.match(name, /^[A-Z][a-z]+[A-Z][a-z]+\d*$/);
    assert.ok(name.length <= 15);
    assert.equal(initials, name.match(/[A-Z]/g).join(""));
    assert.ok(sessions.reserved(name.toLowerCase()));
  }
});

test("un compte hors ligne réserve son pseudo et une session expirée reçoit une nouvelle identité", async (t) => {
  const db = await openDatabase({ local: "memory://" });
  t.after(() => db.close());
  await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES (gen_random_uuid(), 'brightbear', 'BrightBear', 'test')");
  const guests = await createGuestSessions(db, () => 0);
  const token = () => randomBytes(32).toString("hex");
  const firstToken = token();
  const [first, second] = await Promise.all([guests.open(firstToken), guests.open(token())]);
  assert.deepEqual([first.name, second.name].sort(), ["BrightBear2", "BrightBear3"]);
  assert.equal(first.initials, "BB");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + sessionLengthMs + 1 });
  assert.equal(guests.read(firstToken), null);
  assert.equal(guests.reserved(first.name), false);
  const renewed = await guests.open(firstToken);
  assert.notEqual(renewed.id, first.id);
  assert.equal(renewed.name, "BrightBear2");
});
