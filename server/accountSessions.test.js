const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const test = require("node:test");
const { mountAccounts } = require("./accounts");
const { openDatabase } = require("./database");

test("l’ouverture du jeu renouvelle une session valide proche de son échéance", async (t) => {
  const db = await openDatabase({ url: "", local: "memory://" });
  t.after(() => db.close());
  const day = 86_400_000;
  const now = Date.now();
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, $3)",
    [id, "Fidele", "fixture"]);
  await db.query("INSERT INTO account_sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)",
    [hash, id, now + 2 * day]);
  const routes = new Map();
  const app = { get(path, handler) { routes.set(path, handler); }, post() {}, delete() {}, patch() {}, put() {} };
  const room = new Map([["account:" + hash, new Set(["player"])]]);
  const cachedSession = { token: hash, expiresAt: now + 2 * day };
  const io = { use() {}, on() {}, sockets: { adapter: { rooms: room }, sockets: new Map([["player", { data: { session: cachedSession } }]]) } };
  const readAccount = mountAccounts(app, io, db, () => true, () => {});

  const headers = { cookie: "ficodutch_account=" + token };
  let cookie;
  let body;
  const response = {
    cookie(name, value, options) { cookie = { name, value, options }; },
    set() { return this; },
    json(value) { body = value; },
  };
  await routes.get("/api/session")({ headers }, response);
  assert.equal(body.account.id, id);
  assert.equal(cookie.name, "ficodutch_account");
  assert.equal(cookie.value, token);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.maxAge, 30 * day);
  assert.ok(cachedSession.expiresAt >= now + 30 * day);
  assert.equal((await readAccount(headers)).expiresAt, cachedSession.expiresAt);

  cookie = undefined;
  await routes.get("/api/session")({ headers }, response);
  assert.equal(cookie, undefined);
  await db.query("UPDATE account_sessions SET expires_at = $1 WHERE token_hash = $2", [now - 1, hash]);
  await routes.get("/api/session")({ headers }, response);
  assert.equal(body.account, null);
  assert.equal(cookie, undefined);
});
