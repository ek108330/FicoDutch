const { createHash, randomInt, randomUUID } = require("node:crypto");
const { handle } = require("../shared/accountRules.json");
const { sessionLengthMs } = require("../shared/accountTiming.json");
const { guestNameInUse, withPlayerName } = require("./hubManager");

const adjectives = ["Bright", "Brisk", "Calm", "Clever", "Cool", "Crazy", "Daring", "Fast", "Fresh", "Funny",
  "Gentle", "Happy", "Jolly", "Kind", "Lazy", "Lively", "Lucky", "Merry", "Nimble", "Quiet", "Rapid", "Shy",
  "Silent", "Sleepy", "Smart", "Soft", "Sunny", "Swift", "Tiny", "Warm", "Wild", "Witty"];
const animals = ["Bear", "Cat", "Crab", "Crow", "Deer", "Dove", "Duck", "Elk", "Falcon", "Finch", "Fox",
  "Frog", "Gecko", "Goat", "Hare", "Koala", "Lion", "Lynx", "Mouse", "Newt", "Otter", "Owl", "Panda",
  "Pony", "Puma", "Quail", "Raven", "Seal", "Swan", "Tiger", "Whale", "Wolf"];
const tokenHash = (token) => typeof token === "string" && /^[0-9a-f]{64}$/.test(token)
  ? createHash("sha256").update(token).digest("hex") : null;

async function createGuestSessions(db, pick = randomInt) {
  const sessions = new Map();
  const names = new Map();
  const pending = new Map();
  const store = (hash, guest) => {
    sessions.set(hash, guest);
    names.set(guest.name.toLowerCase(), guest);
  };
  const fromRow = (row) => ({ id: row.id, name: row.name, initials: row.initials, expiresAt: Number(row.expires_at) });
  if (db) {
    await db.query("DELETE FROM guest_sessions WHERE expires_at <= $1", [Date.now()]);
    const { rows } = await db.query("SELECT * FROM guest_sessions");
    for (const row of rows) store(row.token_hash, fromRow(row));
  }
  const readHash = (hash) => {
    const guest = sessions.get(hash);
    return guest && guest.expiresAt > Date.now() ? guest : null;
  };
  const reserved = (name) => {
    const guest = names.get(name.toLowerCase());
    return Boolean(guest && guest.expiresAt > Date.now());
  };
  async function allocate(hash) {
    const adjective = adjectives[pick(adjectives.length)];
    const animal = animals[pick(animals.length)];
    const base = adjective + animal;
    for (let number = 1; ; number++) {
      const suffix = number === 1 ? "" : String(number);
      const name = base.slice(0, handle.maxLength - suffix.length) + suffix;
      const guest = await withPlayerName(name, async () => {
        if (reserved(name) || guestNameInUse(name)) return null;
        if (db) {
          const { rows } = await db.query("SELECT 1 FROM accounts WHERE NOT is_demo_bot AND (lower(handle) = lower($1) OR lower(display_name) = lower($1))", [name]);
          if (rows.length) return null;
        }
        const identity = { id: randomUUID(), name, initials: adjective[0] + animal[0], expiresAt: Date.now() + sessionLengthMs };
        if (db) {
          try {
            const result = await db.transaction(async (tx) => {
              await tx.query("DELETE FROM guest_sessions WHERE lower(name) = lower($1) AND expires_at <= $2", [name, Date.now()]);
              return tx.query(`
                INSERT INTO guest_sessions (token_hash, id, name, initials, expires_at) VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (token_hash) DO UPDATE SET id = EXCLUDED.id, name = EXCLUDED.name, initials = EXCLUDED.initials,
                  expires_at = EXCLUDED.expires_at WHERE guest_sessions.expires_at <= $6
                RETURNING *
              `, [hash, identity.id, name, identity.initials, identity.expiresAt, Date.now()]);
            });
            if (!result.rows.length) return lookup(hash);
          } catch (error) {
            if (error.code === "23505") return null;
            throw error;
          }
        }
        const previous = sessions.get(hash);
        if (previous && names.get(previous.name.toLowerCase()) === previous) names.delete(previous.name.toLowerCase());
        store(hash, identity);
        return identity;
      });
      if (guest) return guest;
    }
  }
  async function lookup(hash) {
    const active = readHash(hash);
    if (active || !hash || !db) return active;
    const { rows: [row] } = await db.query("SELECT * FROM guest_sessions WHERE token_hash = $1 AND expires_at > $2", [hash, Date.now()]);
    if (!row) return null;
    const guest = fromRow(row);
    store(hash, guest);
    return guest;
  }
  async function open(token) {
    const hash = tokenHash(token);
    if (!hash) return null;
    const active = await lookup(hash);
    if (active) return active;
    if (!pending.has(hash)) pending.set(hash, allocate(hash).finally(() => pending.delete(hash)));
    return pending.get(hash);
  }
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [hash, guest] of sessions) {
      if (guest.expiresAt > now) continue;
      sessions.delete(hash);
      if (names.get(guest.name.toLowerCase()) === guest) names.delete(guest.name.toLowerCase());
    }
    if (db) void db.query("DELETE FROM guest_sessions WHERE expires_at <= $1", [now]).catch(() => {});
  }, 600_000);
  sweep.unref();
  return { open, read: (token) => readHash(tokenHash(token)), lookup: (token) => lookup(tokenHash(token)), reserved };
}

module.exports = { createGuestSessions };
