const fs = require("node:fs");
const path = require("node:path");
const { migrateAvatars, purgeLegacyAvatarPhotos } = require("./pixelAvatars");

async function openDatabase({ url = process.env.DATABASE_URL, local = process.env.FICODUTCH_LOCAL_DB, metrics } = {}) {
  let db;
  const query = (source) => metrics ? metrics.query(source) : source.query.bind(source);
  const transaction = (work) => metrics ? metrics.transaction(work) : work();
  if (url) {
    const { Pool } = require("pg");
    const pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5_000 });
    pool.on("error", (error) => console.error("Connexion PostgreSQL inactive :", error.code));
    metrics?.database("postgresql", pool);
    db = {
      query: query(pool),
      close: pool.end.bind(pool),
      migrate: query(pool),
      transaction: (work) => transaction(async () => {
        const client = await (metrics ? metrics.acquire(() => pool.connect()) : pool.connect());
        const clientQuery = query(client);
        try {
          await clientQuery("BEGIN");
          const value = await work(metrics ? { query: clientQuery } : client);
          await clientQuery("COMMIT");
          return value;
        } catch (error) {
          await clientQuery("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      }),
    };
  } else if (local) {
    const { PGlite } = require("@electric-sql/pglite");
    const embedded = new PGlite(local);
    metrics?.database("pglite");
    db = {
      query: query(embedded),
      close: embedded.close.bind(embedded),
      migrate: metrics ? metrics.query({ query: embedded.exec.bind(embedded) }) : embedded.exec.bind(embedded),
      transaction: metrics ? (work) => transaction(() => embedded.transaction((tx) => work({ query: query(tx) }))) :
        embedded.transaction.bind(embedded),
    };
  }
  if (db) {
    await db.migrate(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
    const migrated = await migrateAvatars(db);
    if (migrated) console.info("Migration des avatars Pixel Art terminée", { comptes: migrated });
    if (process.env.FICODUTCH_PURGE_LEGACY_AVATAR_PHOTOS === "1") {
      const removed = await purgeLegacyAvatarPhotos(db);
      if (removed) console.info("Photos de profil retirées après validation des avatars", removed);
    }
  }
  return db;
}

module.exports = { openDatabase };
