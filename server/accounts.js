const { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } = require("node:crypto");
const { promisify } = require("node:util");
const { findPlayerHub, guestNameInUse, withPlayerName } = require("./hubManager");
const { colors, legacyStyleCount } = require("../shared/avatarPalette.json");
const { handle: handleRules, password: passwordRules } = require("../shared/accountRules.json");
const { sessionLengthMs: sessionLength, helpForNewAccountMs } = require("../shared/accountTiming.json");
const avatarStyleCount = legacyStyleCount + 4 * colors.length * (colors.length - 1);

const derive = promisify(scrypt);
const cookie = "ficodutch_account";
const dayMs = 24 * 60 * 60 * 1_000;
const namePattern = new RegExp(`^${handleRules.pattern}$`);
const validLength = (value, { minLength, maxLength }) =>
  typeof value === "string" && value.length >= minLength && value.length <= maxLength;
const validName = (value) => validLength(value, handleRules) && namePattern.test(value);
const capitalizeName = (name) => name[0].toUpperCase() + name.slice(1);
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hashOptions = { N: 131_072, r: 8, p: 1, maxmem: 144 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

function publicAccount(row) {
  return row && { id: row.id, handle: row.handle, name: row.display_name,
    ...(row.registered_at != null && { registeredAt: Number(row.registered_at), helpUntil: Number(row.registered_at) + helpForNewAccountMs }),
    ...(row.avatar_style != null && { avatarStyle: row.avatar_style }),
    ...(row.avatar_photo_id && { avatarPhotoId: row.avatar_photo_id }) };
}

function readAvatarPhoto(data) {
  if (typeof data !== "string" || data.length > 96_000 || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const png = Buffer.from(data, "base64");
  if (png.length < 45 || !png.subarray(0, 8).equals(pngSignature) || png.readUInt32BE(8) !== 13 ||
      png.toString("ascii", 12, 16) !== "IHDR" || png.readUInt32BE(16) !== 128 || png.readUInt32BE(20) !== 128) return null;
  let hasImage = false;
  for (let offset = 33; offset + 12 <= png.length;) {
    const type = png.toString("ascii", offset + 4, offset + 8);
    const size = png.readUInt32BE(offset);
    offset += 12 + size;
    if (offset > png.length) return null;
    if (type === "IDAT") hasImage ||= size > 0;
    if (type === "IEND") return size === 0 && offset === png.length && hasImage ? png : null;
  }
  return null;
}

function sessionCookie(headers) {
  const token = headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(cookie + "="))
    ?.slice(cookie.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

const hashToken = (token) => createHash("sha256").update(token).digest("hex");

function mountAccounts(app, io, db, acceptsOrigin, broadcastHubs, guestReserved = () => false, onProfileChange = () => {},
  canPlayTournament = () => false, tournamentPublicAt, pilot = {}) {
  const sessionAccount = (account) => account && { ...account, ...(canPlayTournament(account.id) && { tournaments: true }),
    ...(pilot.mayIssue?.(account) && { tournamentPilotAccess: true }) };
  const secure = Boolean(process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === "production");
  const cookieOptions = { httpOnly: true, secure, sameSite: "strict", path: "/" };
  const attempts = new Map();
  let hashing = false;
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [ip, attempt] of attempts) if (attempt.end < now) attempts.delete(ip);
    void db.query("DELETE FROM account_sessions WHERE expires_at <= $1", [now]).catch(() => {});
  }, 10 * 60_000);
  sweep.unref();

  async function readAccount(headers, response) {
    const rawToken = sessionCookie(headers);
    if (!rawToken) return null;
    const token = hashToken(rawToken);
    const now = Date.now();
    const { rows } = await db.query(`
      SELECT a.id, a.handle, a.display_name, a.avatar_style, a.avatar_photo_id, a.registered_at, s.expires_at FROM account_sessions s
      JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1 AND s.expires_at > $2 AND NOT a.is_demo_bot
    `, [token, now]);
    const row = rows[0];
    if (!row) return null;
    let expiresAt = Number(row.expires_at);
    if (response && expiresAt <= now + sessionLength - dayMs) {
      const { rows: renewed } = await db.query(`
        UPDATE account_sessions SET expires_at = GREATEST(expires_at, $2)
        WHERE token_hash = $1 AND expires_at > $3 RETURNING expires_at
      `, [token, now + sessionLength, now]);
      if (!renewed.length) return null;
      expiresAt = Number(renewed[0].expires_at);
      response.cookie(cookie, rawToken, { ...cookieOptions, maxAge: sessionLength });
      for (const id of io.sockets.adapter.rooms.get("account:" + token) ?? []) {
        const session = io.sockets.sockets.get(id)?.data.session;
        if (session?.token === token) session.expiresAt = Math.max(session.expiresAt, expiresAt);
      }
    }
    return { account: sessionAccount(publicAccount(row)), token, expiresAt };
  }

  async function openSession(response, row) {
    const rawToken = randomBytes(32).toString("base64url");
    const hash = hashToken(rawToken);
    const expiresAt = Date.now() + sessionLength;
    await db.query("INSERT INTO account_sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)",
      [hash, row.id, expiresAt]);
    response.cookie(cookie, rawToken, { ...cookieOptions, maxAge: sessionLength });
    response.json({ enabled: true, account: sessionAccount(publicAccount(row)), tournamentPublicAt, expiresAt,
      ...(pilot.redeem && { tournamentPilot: true }) });
  }

  function requireOrigin(request, response, next) {
    if (!request.headers.origin || !acceptsOrigin(request.headers.origin)) {
      return response.status(403).json({ error: "Origine non autorisée." });
    }
    next();
  }

  function limited(request, response, next) {
    const now = Date.now();
    const ip = request.ip;
    const current = attempts.get(ip);
    const attempt = current && current.end > now ? current : { count: 0, end: now + 10 * 60_000 };
    if ((!current && attempts.size >= 4_096) || attempt.count >= 24 || hashing) {
      return response.status(429).json({ error: "Réessaie dans un instant." });
    }
    attempt.count++;
    attempts.set(ip, attempt);
    next();
  }

  async function authenticate(request, response, register) {
    const { handle: input, password } = request.body ?? {};
    if (!validName(input) || !validLength(password, passwordRules)) {
      return response.status(400).json({ error: "Identifiant de 5 à 15 caractères et mot de passe de 5 à 128 caractères requis." });
    }
    const handle = register ? capitalizeName(input) : input;

    hashing = true;
    let row;
    try {
      const { rows } = await db.query(
        "SELECT id, handle, display_name, password_hash, avatar_style, avatar_photo_id, registered_at FROM accounts WHERE NOT is_demo_bot AND lower(handle) = lower($1)", [handle]);
      if (register) {
        if (rows.length) return response.status(409).json({ error: "Ce nom est déjà utilisé." });
        const salt = randomBytes(16);
        const key = await derive(password, salt, 32, hashOptions);
        const id = randomUUID();
        row = await withPlayerName(handle, () => db.transaction(async (tx) => {
          if (guestNameInUse(handle) || guestReserved(handle)) return null;
          const { rows: created } = await tx.query(`
            INSERT INTO accounts (id, handle, display_name, password_hash, avatar_style) VALUES ($1, $2, $2, $3, $4)
            RETURNING id, handle, display_name, registered_at, avatar_style
          `, [id, handle, salt.toString("hex") + ":" + key.toString("hex"),
            Number.isInteger(request.body?.avatarStyle) && request.body.avatarStyle >= 0 && request.body.avatarStyle < avatarStyleCount
              ? request.body.avatarStyle : null]);
          await tx.query("INSERT INTO player_stats (account_id) VALUES ($1)", [id]);
          return created[0];
        }));
        if (!row) return response.status(409).json({ error: "Ce nom est déjà utilisé." });
      } else {
        row = rows.find(({ password_hash }) => password_hash);
        const [salt, expected] = row?.password_hash.split(":") ?? [];
        const key = await derive(password, salt ? Buffer.from(salt, "hex") : dummySalt, 32, hashOptions);
        if (!row || !timingSafeEqual(key, Buffer.from(expected, "hex"))) {
          return response.status(401).json({ error: "Identifiant ou mot de passe incorrect." });
        }
      }
    } catch (error) {
      if (error.code === "23505") return response.status(409).json({ error: "Ce nom est déjà utilisé." });
      throw error;
    } finally {
      hashing = false;
    }
    if (register) onProfileChange();
    await openSession(response, row);
  }

  app.get("/api/session", async (request, response) => {
    const session = await readAccount(request.headers, response);
    response.set("Cache-Control", "no-store").json({
      enabled: true, tournamentPublicAt,
      account: session?.account ?? null, expiresAt: session?.expiresAt,
      ...(pilot.redeem && { tournamentPilot: true }),
    });
  });
  if (pilot.redeem) {
    app.post("/api/session", requireOrigin, limited, async (request, response) => {
      const row = await pilot.redeem(request.body?.code);
      if (!row) return response.status(401).json({ error: "Ce code d’essai est invalide, expiré ou déjà utilisé." });
      await openSession(response, row);
    });
  } else {
    app.post("/api/accounts", requireOrigin, limited, (request, response) => authenticate(request, response, true));
    app.post("/api/session", requireOrigin, limited, (request, response) => authenticate(request, response, false));
  }
  if (pilot.issue) app.post("/api/tournament/pilot-grant", requireOrigin, limited, async (request, response) => {
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    const code = session && pilot.mayIssue(session.account) && pilot.issue(session.account);
    if (!code) return response.status(404).json({ error: "Cet essai est indisponible." });
    response.json({ code, origin: pilot.origin });
  });
  app.delete("/api/session", requireOrigin, async (request, response) => {
    const rawToken = sessionCookie(request.headers);
    if (rawToken) {
      const token = hashToken(rawToken);
      await db.query("DELETE FROM account_sessions WHERE token_hash = $1", [token]);
      io.in("account:" + token).disconnectSockets(true);
    }
    response.clearCookie(cookie, cookieOptions).json({ enabled: true, account: null, tournamentPublicAt,
      ...(pilot.redeem && { tournamentPilot: true }) });
  });
  app.get("/api/account/name-availability", async (request, response) => {
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour modifier ton pseudo." });
    const { name } = request.query;
    if (!validName(name) || guestNameInUse(name) || guestReserved(name)) {
      return response.json({ available: false });
    }
    const { rows } = await db.query(`
      SELECT 1 FROM accounts WHERE NOT is_demo_bot AND id <> $2 AND (lower(handle) = lower($1) OR lower(display_name) = lower($1))
      LIMIT 1
    `, [name, session.account.id]);
    response.json({ available: rows.length === 0 });
  });

  app.patch("/api/account", requireOrigin, async (request, response) => {
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour modifier ton pseudo." });
    const input = request.body?.name;
    if (!validName(input)) {
      return response.status(400).json({ error: "Saisis 5 à 15 lettres ou chiffres, en commençant par une lettre." });
    }
    const name = capitalizeName(input);
    try {
      const { rows } = await withPlayerName(name, () => guestNameInUse(name) || guestReserved(name) ? { rows: [] } : db.query(`
        UPDATE accounts SET display_name = $1 WHERE id = $2
        AND NOT EXISTS (SELECT 1 FROM accounts WHERE NOT is_demo_bot AND lower(handle) = lower($1) AND id <> $2)
        RETURNING id, handle, display_name, avatar_style, avatar_photo_id, registered_at
      `, [name, session.account.id]));
      if (rows.length) {
        onProfileChange();
        return response.json({ enabled: true, account: sessionAccount(publicAccount(rows[0])), tournamentPublicAt });
      }
    } catch (error) {
      if (error.code !== "23505") throw error;
    }
    response.status(409).json({ error: "Ce nom est déjà utilisé." });
  });

  async function publishAvatar(response, account) {
    account = sessionAccount(account);
    onProfileChange();
    let seated = false;
    for (const socket of await io.in("profile:" + account.id).fetchSockets()) {
      if (!socket.data.session) continue;
      socket.data.session.account = account;
      const current = findPlayerHub(socket.id);
      if (current?.player.accountId === account.id) {
        current.player.avatarStyle = account.avatarStyle;
        current.player.avatarPhotoId = account.avatarPhotoId;
        seated = true;
      }
    }
    if (seated) broadcastHubs();
    response.set("Cache-Control", "no-store").json({ enabled: true, account, tournamentPublicAt });
  }

  app.patch("/api/account/avatar", requireOrigin, async (request, response) => {
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour modifier ton icône." });
    const style = request.body?.style;
    if (style !== null && (!Number.isInteger(style) || style < 0 || style >= avatarStyleCount)) {
      return response.status(400).json({ error: "Cette icône est invalide." });
    }
    const { rows } = await db.query(`
      UPDATE accounts SET avatar_style = $1, avatar_photo = NULL, avatar_photo_id = NULL WHERE id = $2
      RETURNING id, handle, display_name, avatar_style, avatar_photo_id, registered_at
    `, [style, session.account.id]);
    await publishAvatar(response, publicAccount(rows[0]));
  });

  app.put("/api/account/avatar/photo", requireOrigin, async (request, response) => {
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour modifier ta photo." });
    const image = request.body?.image;
    const photo = image === null ? null : readAvatarPhoto(image);
    if (image !== null && !photo) return response.status(400).json({ error: "Envoie une image de profil valide." });
    const { rows } = await db.query(`
      UPDATE accounts SET avatar_photo = $1, avatar_photo_id = $2 WHERE id = $3
      RETURNING id, handle, display_name, avatar_style, avatar_photo_id, registered_at
    `, [photo, photo ? randomUUID() : null, session.account.id]);
    await publishAvatar(response, publicAccount(rows[0]));
  });

  app.get("/api/avatars/:id", async (request, response) => {
    if (!uuidPattern.test(request.params.id)) return response.sendStatus(404);
    const { rows } = await db.query("SELECT avatar_photo FROM accounts WHERE avatar_photo_id = $1", [request.params.id]);
    if (!rows[0]?.avatar_photo) return response.sendStatus(404);
    response.set({ "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" })
      .type("png").send(Buffer.from(rows[0].avatar_photo));
  });

  io.use((socket, next) => {
    readAccount(socket.request.headers).then((session) => {
      socket.data.session = session;
      if (session) socket.join(["account:" + session.token, "profile:" + session.account.id]);
      next();
    }, next);
  });
  return readAccount;
}

module.exports = { mountAccounts, uuidPattern };
