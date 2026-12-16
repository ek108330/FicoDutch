const { createHash, randomUUID } = require("node:crypto");
const { mkdtempSync, readFileSync, watchFile } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../../server/database");
const { POINT, firstNewWeek, performance, tournamentWeek } = require("../../server/tournamentRules");

const { manualDiagnosticsAccountId: kevin } = require("../../shared/manualDiagnostics.ts");
const second = "fc0d0000-0000-4000-8000-000000000002";
const stranger = "fc0d0000-0000-4000-8000-000000000003";
const testPC = "fc0d0000-0000-4000-8000-000000000004";
const local = mkdtempSync(path.join(tmpdir(), "nkd-tournament-e2e-"));
const actualClock = Date.now.bind(Date);
const isolated = process.env.TEST_TOURNAMENT_ISOLATED === "1";
const offlinePilot = process.env.TEST_TOURNAMENT_OFFLINE === "1";
const offlinePublic = offlinePilot && process.env.TEST_TOURNAMENT_OFFLINE_PUBLIC === "1";
const presentation = process.env.TEST_TOURNAMENT_PRESENTATION === "1";
const rescueMode = process.env.TEST_TOURNAMENT_RESCUE === "1";
const calendarClock = process.env.TEST_TOURNAMENT_CALENDAR_CLOCK;
const publicClock = process.env.TEST_TOURNAMENT_PUBLIC_CLOCK;
const controlledClock = calendarClock ?? publicClock;
let offset = Date.parse(rescueMode ? "2026-12-16T08:00:00Z" : offlinePublic ? "2026-12-14T09:00:00Z" : calendarClock ? "2026-12-19T22:55:00Z" : publicClock ? "2026-12-13T21:00:00Z" :
  isolated ? "2026-12-07T10:00:00Z" : "2026-12-12T19:00:00Z") - actualClock();
Date.now = () => actualClock() + offset;
if (controlledClock) watchFile(controlledClock, { interval: 50, persistent: false }, () => {
  const date = Date.parse(readFileSync(controlledClock, "utf8"));
  if (Number.isFinite(date)) offset = date - actualClock();
});

async function seedPresentation(db, config) {
  const { createTournamentStore } = require("../../server/tournamentStore");
  const { beginPlay } = require("../src/game/turn.ts");
  const { presentDiscard } = require("../src/game/reactions.ts");
  const now = Date.now();
  const preview = { id: "essai-2026-12", phase: 1 };
  const boundaries = [now - 86_400_000, now - 60_000, null, null];
  const quarters = [[second,"PartenaireAuPseudoLong",1,10,7,9.5],[kevin,"Kevin",2,10,6,9],[testPC,"TestPC",null,8,3,7.6]]
    .map(([id,name,rank,count,wins,average]) => ({ id, name, rank, withdrew: false, ...performance(
      Array.from({length:count}, (_, index) => ({ number:index+1, status:"normal", result:{points:average*POINT,won:index<wins} })), 10) }));
  await db.query("UPDATE accounts SET display_name = 'PartenaireAuPseudoLong' WHERE id = $1", [second]);
  await db.query(`INSERT INTO weekly_tournaments (id, start_at, end_at, config, phase, standings)
    VALUES ($1,$2,NULL,$3,1,$4)`, [preview.id, boundaries[0], { ...config, ...preview, boundaries, manual: true }, JSON.stringify([quarters])]);
  for (const [id, phase] of [[kevin,1],[second,1],[testPC,0]]) {
    await db.query("INSERT INTO tournament_players (tournament_id, account_id, phase, phases) VALUES ($1,$2,$3,$4)",
      [preview.id, id, phase, JSON.stringify(phase ? [0,1] : [0])]);
    if (!phase) continue;
    for (let number = 1; number <= 12; number++) {
      const points = (id === kevin ? 9 : 9.1) * POINT;
      await db.query(`INSERT INTO tournament_attempts (id,tournament_id,account_id,phase,number,bots,status,started_at,changed_at,ended_at,result)
        VALUES ($1,$2,$3,1,$4,$5,'normal',$6,$6,$6,$7)`,
      [randomUUID(),preview.id,id,number,(number-1)%5+1,now-30_000+number,{ points, positionPoints: points, first: 1, won: true }]);
    }
  }
  for (let oldest = 2; oldest <= 16; oldest++) {
    const week = tournamentWeek(now - oldest * 7 * 86_400_000);
    await db.query(`INSERT INTO weekly_tournaments (id,start_at,end_at,config,phase,status)
      VALUES ($1,$2,$3,$4,3,'cancelled')`, [week.id,week.boundaries[0],week.boundaries[3],{...config,...week}]);
  }
  const store = createTournamentStore(db, { schedule: () => ({}), preview, allowedId: () => true });
  const attempt = await store.start({ id: kevin, name: "Kevin" });
  const { rows: [saved] } = await db.query("SELECT state FROM tournament_attempts WHERE id = $1", [attempt.id]);
  const game = beginPlay({ ...saved.state.game, phase: "memorization", openingPlayerId: kevin }, now);
  const card = (rank,suit) => ({ id: `${suit}-${rank}`, rank, suit });
  game.players.find(({ id }) => id === kevin).cards = [card("K","clubs")];
  const opponents = game.players.filter(({ id }) => id !== kevin);
  for (const [index,suit] of ["hearts","diamonds","spades"].entries()) {
    opponents[index].cards = ["2","4","5","8"].map((rank) => card(rank,suit));
  }
  const ready = presentDiscard(game,[card("K","hearts")],now);
  await db.query("UPDATE tournament_attempts SET state = $2, due_at = $3 WHERE id = $1",
    [attempt.id,{ ...saved.state, game: ready },ready.turn.deadline]);
}

async function seedWeeklyFinal(db) {
  const { createTournamentStore } = require("../../server/tournamentStore");
  const dates = tournamentWeek(Date.now(), true).boundaries;
  const accounts = [{ id: kevin, points: 10 * POINT }, { id: testPC, points: 8 * POINT }];
  await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [dates[0] - 1]);
  await db.query("UPDATE player_stats SET rn = CASE WHEN account_id = $1 THEN 98 ELSE 100 END WHERE account_id IN ($1, $2)", [kevin, testPC]);
  const store = createTournamentStore(db, { schedule: () => ({}), newCalendarFrom: firstNewWeek, publicFrom: dates[0],
    allowedId: (id) => accounts.some((account) => account.id === id), time: () => dates[0] });
  const week = await store.advance();
  await db.query("UPDATE weekly_tournaments SET phase = 2 WHERE id = $1", [week.id]);
  for (const { id, points } of accounts) {
    await db.query("INSERT INTO tournament_players (tournament_id, account_id, phase, phases) VALUES ($1,$2,2,'[0,1,2]')", [week.id, id]);
    for (let number = 1; number <= (id === kevin ? 20 : 19); number++) {
      await db.query(`INSERT INTO tournament_attempts (id,tournament_id,account_id,phase,number,bots,status,started_at,changed_at,ended_at,result)
        VALUES ($1,$2,$3,2,$4,$5,'normal',$6,$6,$6,$7)`,
      [randomUUID(), week.id, id, number, (number - 1) % 5 + 1, dates[2] + number, { points, first: 1, won: true }]);
    }
    for (const category of ["semifinals", "finals"]) {
      await db.query("INSERT INTO tournament_awards VALUES ($1,$2,$3,$4)", [week.id, id, category, dates[2]]);
      await db.query("INSERT INTO tournament_reward_totals VALUES ($1,$2,1)", [id, category]);
    }
  }
  await db.query("INSERT INTO tournament_reward_totals VALUES ($1,'rounds',63)", [kevin]);
  await db.query(`INSERT INTO tournament_events (tournament_id,account_id,event_key,kind,created_at,payload)
    VALUES ($1,$2,'badge:rounds:25','badge',$3,$4)`, [week.id, kevin, dates[2], { category: "rounds", threshold: 25 }]);
}

async function seedRescue(db, config) {
  const calendar = tournamentWeek(Date.now(), true);
  const started = calendar.boundaries[0];
  await db.query("INSERT INTO weekly_tournaments (id,start_at,end_at,config) VALUES ($1,$2,$3,$4)",
    [calendar.id, started, calendar.boundaries[3], { ...config, ...calendar, weeklyV3: true, minimum: 2, maximum: 3 }]);
  for (const [id, count] of [[kevin, 1], [second, 2]]) {
    await db.query("INSERT INTO tournament_players (tournament_id,account_id) VALUES ($1,$2)", [calendar.id, id]);
    await db.query(`INSERT INTO tournament_attempts (id,tournament_id,account_id,phase,number,bots,status,started_at,changed_at,ended_at,result)
      SELECT gen_random_uuid(), $1, $2, 0, number, number, 'normal', $3, $3, $3, $4
      FROM generate_series(1, $5) AS number`, [calendar.id, id, started + 100, { points: 6 * POINT, won: true }, count]);
  }
}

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
    if (publicClock) {
      await db.query("UPDATE tournament_reward_epoch SET released_at = $1 WHERE version = 4", [Date.now()]);
    }
    const config = { ...require("../../server/tournamentRules").defaults, ...tournamentWeek(Date.now()), ...(offlinePilot && { offlinePilot }) };
    if (!calendarClock && !offlinePublic && !rescueMode) await db.query("INSERT INTO weekly_tournaments (id, start_at, end_at, config) VALUES ($1,$2,$3,$4)",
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
    }
    if (presentation) await seedPresentation(db, config);
    if (calendarClock) await seedWeeklyFinal(db);
    if (rescueMode) await seedRescue(db, config);
  } finally { await db.close(); }
}

seed().then(() => {
  process.env.DATABASE_URL = "";
  process.env.TOURNAMENT_DATABASE_URL = "";
  process.env.FICODUTCH_PRIVATE_TOURNAMENTS = isolated ? "1" : "0";
  process.env.FICODUTCH_LOCAL_DB = isolated ? "" : local;
  process.env.FICODUTCH_TOURNAMENT_LOCAL_DB = isolated ? local : "";
  process.env.TOURNAMENT_PREVIEW_HANDLES = presentation ? "Kevin,TestPC,Partenaire" : "Kevin,TestPC";
  process.env.TOURNAMENT_PREVIEW_EDITION = calendarClock ? "" : "essai-2026-12";
  process.env.TOURNAMENT_PREVIEW_PHASE = presentation ? "2" : "1";
  process.env.TOURNAMENT_PUBLIC_FROM = controlledClock || offlinePublic || rescueMode ? "2026-12-13T23:00:00Z" : "";
  if (offlinePublic) process.env.TOURNAMENT_OFFLINE_PUBLIC_FROM = process.env.TOURNAMENT_PUBLIC_FROM;
  process.env.TOURNAMENT_ALLOWED_ACCOUNT_IDS = `${kevin},${second}`;
  if (offlinePilot) process.env.TOURNAMENT_OFFLINE_KEY = "local-e2e-signing-key-not-for-production";
  require("../../server/index");
}).catch((error) => { console.error(error); process.exitCode = 1; });
