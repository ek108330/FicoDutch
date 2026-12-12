const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../../server/database");
const { tournamentWeek } = require("../../server/tournamentRules");

const kevin = "fc0d0000-0000-4000-8000-000000000001";
const second = "fc0d0000-0000-4000-8000-000000000002";
const stranger = "fc0d0000-0000-4000-8000-000000000003";
const testPC = "fc0d0000-0000-4000-8000-000000000004";
const local = mkdtempSync(path.join(tmpdir(), "nkd-tournament-e2e-"));
const actualClock = Date.now.bind(Date);
const isolated = process.env.TEST_TOURNAMENT_ISOLATED === "1";
const offset = Date.parse(isolated ? "2026-12-07T10:00:00Z" : "2026-12-12T19:00:00Z") - actualClock();
Date.now = () => actualClock() + offset;

async function seed() {
  const db = await openDatabase({ local, url: "" });
  try {
    for (const [id, name, key] of [[kevin, "Kevin", "k"], [second, "Partenaire", "p"], [stranger, "Visiteur", "v"], [testPC, "TestPC", "t"]]) {
      await db.query("INSERT INTO accounts (id, handle, display_name, password_hash) VALUES ($1, $2, $2, 'unused')", [id, name]);
      await db.query("INSERT INTO player_stats (account_id) VALUES ($1)", [id]);
      const digest = createHash("sha256").update(key.repeat(43)).digest("hex");
      await db.query("INSERT INTO account_sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)",
        [digest, id, Math.max(actualClock(), Date.now()) + 14 * 86_400_000]);
    }
    await db.migrate(readFileSync(path.join(__dirname, "../../server/tournamentSchema.sql"), "utf8"));
    const config = { ...require("../../server/tournamentRules").defaults, ...tournamentWeek(Date.now()) };
    await db.query("INSERT INTO weekly_tournaments (id, start_at, end_at, config) VALUES ($1,$2,$3,$4)",
      [config.id, config.boundaries[0], config.boundaries[3], config]);
    const previous = { ...config, ...tournamentWeek(Date.now() - 7 * 86_400_000) };
    const podium = [{ id: kevin, name: "Kevin", rank: 1, count: 15, wins: 9, average: 9.18, eligible: true, withdrew: false },
      { id: second, name: "Partenaire", rank: 2, count: 13, wins: 7, average: 8.82, eligible: true, withdrew: false }];
    await db.query(`INSERT INTO weekly_tournaments (id, start_at, end_at, config, phase, status, standings, podium)
      VALUES ($1, $2, $3, $4, 3, 'finished', $5, $6)`, [previous.id, previous.boundaries[0], previous.boundaries[3], previous,
      JSON.stringify([[], [], podium]), JSON.stringify(podium)]);
    for (const { id, rank } of podium) {
      await db.query("INSERT INTO tournament_players (tournament_id, account_id, phase, phases) VALUES ($1,$2,2,'[0,1,2]')", [previous.id, id]);
      await db.query("INSERT INTO tournament_medals (account_id, tournament_id, place) VALUES ($1,$2,$3)", [id, previous.id, rank]);
      await db.query("INSERT INTO tournament_awards (tournament_id, account_id, category, earned_at) VALUES ($1,$2,'podiums',$3)",
        [previous.id, id, previous.boundaries[3]]);
    }
  } finally { await db.close(); }
}

seed().then(() => {
  process.env.DATABASE_URL = "";
  process.env.TOURNAMENT_DATABASE_URL = "";
  process.env.FICODUTCH_PRIVATE_TOURNAMENTS = isolated ? "1" : "0";
  process.env.FICODUTCH_LOCAL_DB = isolated ? "" : local;
  process.env.FICODUTCH_TOURNAMENT_LOCAL_DB = isolated ? local : "";
  process.env.TOURNAMENT_PREVIEW_HANDLES = "Kevin,TestPC";
  process.env.TOURNAMENT_PREVIEW_EDITION = "essai-2026-12";
  process.env.TOURNAMENT_PREVIEW_PHASE = "1";
  process.env.TOURNAMENT_ALLOWED_ACCOUNT_IDS = `${kevin},${second}`;
  require("../../server/index");
}).catch((error) => { console.error(error); process.exitCode = 1; });
