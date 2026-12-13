const { createHmac, randomUUID, timingSafeEqual } = require("node:crypto");
const { uuidPattern } = require("./accounts");
const { ensureAvatar } = require("./pixelAvatars");

const pilotHandles = new Set(["kevin", "testpc"]);
const grantLifetime = 10 * 60_000;

function isPilotAccount(account) {
  return !!account && pilotHandles.has(account.handle.toLowerCase());
}

function signature(payload, key) {
  return createHmac("sha256", key).update(payload).digest();
}

function issuePilotGrant(account, key, audience, now = Date.now()) {
  if (!isPilotAccount(account)) return null;
  const { id, handle, name, avatarStyle } = account;
  const payload = Buffer.from(JSON.stringify({ jti: randomUUID(), id, handle, name, avatarStyle, audience, expires: now + grantLifetime })).toString("base64url");
  return `${payload}.${signature(payload, key).toString("base64url")}`;
}

function readPilotGrant(code, key, audience, now = Date.now()) {
  if (typeof code !== "string" || code.length > 1024 || !/^[\w-]+\.[\w-]{43}$/.test(code)) return null;
  const [payload, tag] = code.split(".");
  const actual = Buffer.from(tag, "base64url");
  if (!timingSafeEqual(signature(payload, key), actual)) return null;
  const grant = JSON.parse(Buffer.from(payload, "base64url"));
  if (grant.audience !== audience || !uuidPattern.test(grant.id) || !uuidPattern.test(grant.jti) ||
      typeof grant.handle !== "string" || typeof grant.name !== "string" || grant.name.length > 80 ||
      !isPilotAccount(grant) || !Number.isSafeInteger(grant.expires) || grant.expires <= now) return null;
  return grant;
}

async function provisionPilotAccount(db, grant) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(`INSERT INTO tournament_pilot_grants (id, expires_at) VALUES ($1, $2)
      ON CONFLICT DO NOTHING RETURNING id`, [grant.jti, grant.expires]);
    if (!rows.length) return null;
    await tx.query(`INSERT INTO accounts (id, handle, display_name, password_hash, avatar_style)
      VALUES ($1, $2, $3, 'pilot-sign-in-only', $4)
      ON CONFLICT (id) DO UPDATE SET handle=EXCLUDED.handle, display_name=EXCLUDED.display_name, avatar_style=EXCLUDED.avatar_style`,
    [grant.id, grant.handle, grant.name, grant.avatarStyle ?? null]);
    await tx.query("INSERT INTO player_stats (account_id) VALUES ($1) ON CONFLICT DO NOTHING", [grant.id]);
    await ensureAvatar(tx, grant.id);
    return (await tx.query("SELECT * FROM accounts WHERE id = $1", [grant.id])).rows[0];
  });
}

module.exports = { pilotHandles, isPilotAccount, issuePilotGrant, readPilotGrant, provisionPilotAccount };
