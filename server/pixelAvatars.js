const { decodeAvatar, generatePixelAvatar, avatarReportReasons, avatarPaletteVersion } = require("../shared/pixelAvatar.ts");

function publicAvatar(row) {
  if (!row?.pixels) return undefined;
  return { palette: row.palette, revision: String(row.revision), pixels: Buffer.from(row.pixels).toString("base64url") };
}

const moderators = new Set((process.env.FICODUTCH_AVATAR_MODERATORS ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean));
const isAvatarModerator = (id) => moderators.has(id?.toLowerCase());

function ensureAvatar(db, id) {
  return db.query(`INSERT INTO account_avatars (account_id, pixels) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [id, Buffer.from(generatePixelAvatar(id))]);
}

async function migrateAvatars(db) {
  let migrated = 0;
  for (;;) {
    const { rows } = await db.query(`SELECT id FROM accounts WHERE NOT is_demo_bot
      AND NOT EXISTS (SELECT 1 FROM account_avatars WHERE account_id = accounts.id) ORDER BY id LIMIT 250`);
    if (!rows.length) return migrated;
    const values = rows.flatMap(({ id }) => [id, Buffer.from(generatePixelAvatar(id))]);
    const parameters = rows.map((_, index) => `($${2 * index + 1}, $${2 * index + 2})`).join(", ");
    const inserted = await db.query(`INSERT INTO account_avatars (account_id, pixels) VALUES ${parameters}
      ON CONFLICT DO NOTHING RETURNING account_id`, values);
    migrated += inserted.rows.length;
  }
}

async function readAvatar(db, id) {
  const { rows } = await db.query("SELECT palette, revision, pixels FROM account_avatars WHERE account_id = $1", [id]);
  return publicAvatar(rows[0]);
}

async function purgeLegacyAvatarPhotos(db) {
  return db.transaction(async (tx) => {
    await tx.query("LOCK TABLE accounts IN ACCESS EXCLUSIVE MODE");
    await tx.query("LOCK TABLE account_avatars IN SHARE MODE");
    const { rows } = await tx.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema()
      AND table_name='accounts' AND column_name IN ('avatar_photo','avatar_photo_id')`);
    if (!rows.length) return undefined;
    const { rows: owners } = await tx.query(`SELECT a.id, v.palette, v.pixels, v.revision FROM accounts a
      LEFT JOIN account_avatars v ON v.account_id=a.id WHERE NOT a.is_demo_bot`);
    for (const owner of owners) {
      const avatar = publicAvatar(owner);
      if (!avatar || !decodeAvatar(avatar.pixels, avatar.palette)) throw new Error("Purge des photos interrompue : couverture Pixel Art incomplète.");
    }
    // Both names come from a fixed whitelist in the catalog query above.
    const counters = rows.map(({ column_name }) => `count(${column_name})::int AS ${column_name}`).join(", ");
    const { rows: [removed] } = await tx.query(`SELECT ${counters} FROM accounts`);
    await tx.query("ALTER TABLE accounts DROP COLUMN IF EXISTS avatar_photo, DROP COLUMN IF EXISTS avatar_photo_id");
    return { comptes: owners.length, photos: removed.avatar_photo ?? 0, references: removed.avatar_photo_id ?? 0 };
  });
}

async function savePixelAvatar(db, id, revision, palette, pixels, operation) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(`SELECT palette, revision, pixels, operation_id FROM account_avatars
      WHERE account_id = $1 FOR UPDATE`, [id]);
    const current = publicAvatar(rows[0]);
    if (!current) return { status: 404 };
    if (current.pixels === pixels && current.palette === palette) return { status: 200, avatar: current };
    if (rows[0].operation_id === operation || current.revision !== revision) return { status: 412, avatar: current };
    const { rows: updated } = await tx.query(`UPDATE account_avatars SET pixels = $2, revision = revision + 1, operation_id = $3
      WHERE account_id = $1 RETURNING palette, revision, pixels`, [id, Buffer.from(pixels, "base64url"), operation]);
    return { status: 200, avatar: publicAvatar(updated[0]), changed: true };
  });
}

function mountPixelAvatars(app, io, db, readAccount, requireOrigin, uuidPattern, onProfileChange) {
  function publish(id, avatar) {
    onProfileChange();
    io.to(`avatar:${id}`).emit("avatar:updated", id, avatar);
  }

  function expireClosedReports() {
    return db.query("DELETE FROM avatar_reports WHERE resolved_at <= $1", [Date.now() - 90 * 86_400_000]);
  }
  // Pending cases stay available for a moderator; closed evidence has a bounded retention.
  if (moderators.size) setInterval(() => void expireClosedReports().catch(() => {}), 86_400_000).unref();

  async function checkModerator(request, response, next) {
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    if (!isAvatarModerator(session?.account.id)) return response.status(403).json({ error: "Accès réservé à la modération." });
    request.avatarModerator = session.account.id;
    next();
  }

  app.get("/api/avatars", async (request, response) => {
    const ids = typeof request.query.ids === "string" ? [...new Set(request.query.ids.split(","))] : [];
    if (!ids.length || ids.length > 64 || ids.some((id) => !uuidPattern.test(id))) {
      return response.status(400).json({ error: "Identifiants d’avatar invalides." });
    }
    const { rows } = await db.query(`SELECT v.account_id, v.palette, v.revision, v.pixels FROM account_avatars v
      JOIN accounts a ON a.id = v.account_id AND NOT a.is_demo_bot WHERE account_id = ANY($1::uuid[])`, [ids]);
    response.set("Cache-Control", "no-store").json(Object.fromEntries(rows.map((row) => [row.account_id, publicAvatar(row)])));
  });

  app.put("/api/account/avatar/pixels", requireOrigin, async (request, response) => {
    response.set("Cache-Control", "no-store");
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour enregistrer ton avatar." });
    const { accountId, pixels, palette, operationId } = request.body ?? {};
    if (accountId !== session.account.id) return response.status(403).json({ error: "La session a changé." });
    const revision = /^"([1-9][0-9]{0,18})"$/.exec(request.get("If-Match") ?? "")?.[1];
    if (!revision || typeof operationId !== "string" || !uuidPattern.test(operationId) ||
        palette !== avatarPaletteVersion || !decodeAvatar(pixels, palette)) {
      return response.status(400).json({ error: "Cet avatar est invalide." });
    }
    const result = await savePixelAvatar(db, accountId, revision, palette, pixels, operationId);
    if (!result.avatar) return response.status(result.status).json({ error: "Avatar indisponible." });
    if (result.changed) {
      publish(accountId, result.avatar);
    }
    response.status(result.status).set("ETag", `"${result.avatar.revision}"`).json({ avatar: result.avatar });
  });

  io.on("connection", (socket) => {
    let watched = [];
    socket.on("avatar:watch", (ids) => {
      if (!Array.isArray(ids) || ids.length > 64 || ids.some((id) => typeof id !== "string" || !uuidPattern.test(id))) return;
      const next = [...new Set(ids)];
      for (const id of watched) if (!next.includes(id)) socket.leave(`avatar:${id}`);
      const added = next.filter((id) => !watched.includes(id));
      if (added.length) socket.join(added.map((id) => `avatar:${id}`));
      watched = next;
    });
  });

  app.post("/api/players/:id/avatar-report", requireOrigin, async (request, response) => {
    const session = await readAccount(request.headers);
    if (!session) return response.status(401).json({ error: "Connecte-toi pour signaler cet avatar." });
    const target = request.params.id;
    const { reason, revision } = request.body ?? {};
    if (!uuidPattern.test(target) || target === session.account.id || !Number.isInteger(reason) ||
        reason < 0 || reason >= avatarReportReasons.length || typeof revision !== "string" || !/^[1-9][0-9]{0,18}$/.test(revision)) {
      return response.status(400).json({ error: "Signalement invalide." });
    }
    const reporter = session.account.id;
    const now = Date.now();
    const status = await db.transaction(async (tx) => {
      await tx.query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE", [reporter]);
      const { rows: targetRows } = await tx.query(`SELECT v.revision FROM account_avatars v JOIN accounts a ON a.id=v.account_id
        WHERE v.account_id=$1 AND NOT a.is_demo_bot FOR SHARE OF v`, [target]);
      if (String(targetRows[0]?.revision) !== revision) return 409;
      const inserted = await tx.query(`INSERT INTO avatar_reports (reporter_id, account_id, revision, palette, pixels, reason, reported_at)
        SELECT $1, account_id, revision, palette, pixels, $3, $4 FROM account_avatars WHERE account_id=$2
        AND (SELECT count(*) FROM avatar_reports WHERE reporter_id=$1 AND reported_at > $4::bigint - 86400000) < 10
        ON CONFLICT DO NOTHING RETURNING revision`, [reporter, target, reason, now]);
      return inserted.rows.length ? 201 : 429;
    });
    if (status === 409) return response.status(status).json({ error: "L’avatar a changé. Vérifie le nouvel avatar." });
    if (status === 429) return response.status(status).json({ error: "Signalement déjà envoyé ou limite quotidienne atteinte." });
    response.status(status).json({ ok: true });
  });

  app.get("/api/account/avatar-reports", checkModerator, async (_request, response) => {
    await expireClosedReports();
    const { rows } = await db.query(`SELECT r.account_id, r.revision, r.palette, r.pixels, a.display_name,
      array_agg(DISTINCT r.reason) AS reasons, count(*)::int AS reports, min(r.reported_at) AS first_report
      FROM avatar_reports r JOIN accounts a ON a.id=r.account_id WHERE r.resolved_at IS NULL
      GROUP BY r.account_id, r.revision, r.palette, r.pixels, a.display_name ORDER BY first_report LIMIT 50`);
    response.json(rows.map((row) => ({ accountId: row.account_id, name: row.display_name, avatar: publicAvatar(row),
      reasons: row.reasons, reports: row.reports })));
  });

  app.patch("/api/account/avatar-reports/:id", requireOrigin, checkModerator, async (request, response) => {
    const id = request.params.id;
    const { revision, action } = request.body ?? {};
    if (!uuidPattern.test(id) || typeof revision !== "string" || !/^[1-9][0-9]{0,18}$/.test(revision) ||
        BigInt(revision) > 9_223_372_036_854_775_807n || !["dismiss", "replace"].includes(action)) {
      return response.status(400).json({ error: "Décision invalide." });
    }
    const outcome = await db.transaction(async (tx) => {
      const { rows: [current] } = await tx.query("SELECT revision, palette, pixels FROM account_avatars WHERE account_id=$1 FOR UPDATE", [id]);
      const decision = action === "replace" && String(current?.revision) !== revision ? "changed" : action;
      const closed = await tx.query(`UPDATE avatar_reports SET resolved_at=$3, resolved_by=$4, resolution=$5
        WHERE account_id=$1 AND revision=$2 AND resolved_at IS NULL RETURNING revision`,
      [id, revision, Date.now(), request.avatarModerator, decision]);
      if (!closed.rows.length) return undefined;
      if (decision !== "replace") return { decision };
      let candidate = 0;
      let bytes;
      do { bytes = Buffer.from(generatePixelAvatar(`${id}:${revision}:${candidate++}`)); }
      while (bytes.equals(current.pixels));
      const { rows } = await tx.query(`UPDATE account_avatars SET pixels=$2, revision=revision+1, operation_id=NULL
        WHERE account_id=$1 RETURNING palette, revision, pixels`, [id, bytes]);
      return { decision, avatar: publicAvatar(rows[0]) };
    });
    if (!outcome) return response.status(404).json({ error: "Ce signalement a déjà été traité." });
    if (outcome.avatar) {
      publish(id, outcome.avatar);
      io.to(`profile:${id}`).emit("avatar:moderated", id);
    }
    response.json({ decision: outcome.decision });
  });
}

module.exports = { ensureAvatar, isAvatarModerator, migrateAvatars, mountPixelAvatars, publicAvatar, purgeLegacyAvatarPhotos, readAvatar, savePixelAvatar };
