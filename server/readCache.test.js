const assert = require("node:assert/strict");
const test = require("node:test");
const { createReadCache } = require("./readCache");

test("les lectures en cours sont partagées et une invalidation empêche le retour d’une valeur périmée", async () => {
  const cache = createReadCache({ maxEntries: 2, ttlMs: 200 });
  let release;
  const deferred = new Promise((resolve) => { release = resolve; });
  const first = cache.get("compte", () => deferred);
  assert.strictEqual(cache.get("compte", () => assert.fail("lecture dupliquée")), first);
  cache.delete("compte");
  assert.equal(await cache.get("compte", () => "après modification"), "après modification");
  release("avant modification");
  assert.equal(await first, "avant modification");
  assert.equal(await cache.get("compte", () => assert.fail("écrasement du cache")), "après modification");
});

test("les échéances de classement, les erreurs et la limite d’entrées se gèrent séparément", async () => {
  let now = 100;
  const cache = createReadCache({ maxEntries: 2, ttlMs: 200, expiresAt: (value) => value.until ?? Infinity, now: () => now });
  const before = { until: 125, position: null };
  await cache.get("classement", () => before);
  now = 124;
  assert.equal(await cache.get("classement", () => assert.fail("expiration précoce")), before);
  now = 125;
  assert.equal((await cache.get("classement", () => ({ position: 1 }))).position, 1);
  await assert.rejects(cache.get("amis", () => { throw Error("indisponible"); }));
  await cache.get("amis", () => ({ count: 2 }));
  await cache.get("podium", () => ({}));
  assert.equal((await cache.get("classement", () => ({ position: 3 }))).position, 3);
});
