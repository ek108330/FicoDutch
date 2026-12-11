import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import database from "../../server/database.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [label = "apres", output = resolve(root, "client/test-results/mesures-lectures")] = process.argv.slice(2);
const port = Number(process.env.NOK_READS_PORT ?? 15536);
const url = `http://127.0.0.1:${port}`;
const players = Array.from({ length: 100 }, (_, i) => ({
  id: `b8000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  name: `JoueurMesure${String(i + 1).padStart(3, "0")}`, token: randomBytes(32).toString("base64url"), rating: 50 + i / 10,
}));
const scratch = resolve(root, "client/test-results");
await mkdir(scratch, { recursive: true });
await mkdir(output, { recursive: true });
const local = await mkdtemp(resolve(scratch, "lectures-db-"));
const db = await database.openDatabase({ url: "", local });
try {
  const rows = JSON.stringify(players.map(({ id, name, token, rating }) =>
    ({ id, name, token: createHash("sha256").update(token).digest("hex"), rating })));
  const input = "jsonb_to_recordset($1::jsonb) AS p(id uuid, name text, token text, rating double precision)";
  const now = Date.now();
  await db.query(`INSERT INTO accounts (id, handle, display_name, password_hash, registered_at)
    SELECT id, name, name, '', $2 FROM ${input}`, [rows, now - 7 * 86400000]);
  await db.query(`INSERT INTO player_stats (account_id, rn, rounds, round_wins, matches)
    SELECT id, rating, 1, 1, 1 FROM ${input}`, [rows]);
  await db.query(`INSERT INTO account_sessions (account_id, token_hash, expires_at) SELECT id, token, $2 FROM ${input}`, [rows, now + 86400000]);
  await db.query(`INSERT INTO reward_totals (account_id, category, total) SELECT id, 'rounds', 1 FROM ${input}`, [rows]);
  await db.query(`INSERT INTO reward_badges (account_id, category, tier, unlocked_at) SELECT id, 'rounds', 0, $2 FROM ${input}`, [rows, now]);
  await db.query(`INSERT INTO friendships (first_id, second_id, requester_id, accepted)
    SELECT least(a, b), greatest(a, b), a, true FROM unnest($1::uuid[], $2::uuid[]) AS relation(a, b)`,
  [players.map(({ id }) => id), players.map((_, i) => players[(i + 1) % players.length].id)]);
} finally {
  await db.close();
}

const server = spawn(process.execPath, ["server/index.js"], {
  cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SERVE_CLIENT: "1",
    CLIENT_ORIGINS: url, DATABASE_URL: "", FICODUTCH_LOCAL_DB: local, FICODUTCH_DEMO: "0",
    FICODUTCH_METRICS_INTERVAL_SECONDS: "5" },
});
const lines = createInterface({ input: server.stdout });
const reports = [];
let ready = false;
let browser;
lines.on("line", (line) => {
  if (line.startsWith('{"type":"ficodutch-metrics"')) reports.push(JSON.parse(line));
  if (line.startsWith("FicoDutch Server démarré")) ready = true;
});

async function phase(name, task) {
  await expect.poll(() => reports.length, { timeout: 9000 }).toBeGreaterThan(reports.length);
  const start = reports.length;
  await task();
  await expect.poll(() => reports.length, { timeout: 9000 }).toBeGreaterThan(reports.length);
  const windows = reports.slice(start);
  const http = {};
  const sql = { reads: 0, writes: 0, other: 0 };
  for (const window of windows) {
    sql.reads += window.sql?.read?.count ?? 0;
    sql.writes += window.sql?.write?.count ?? 0;
    sql.other += window.sql?.other?.count ?? 0;
    for (const [route, totals] of Object.entries(window.http ?? {})) {
      if (!/^[A-Z]+ \/api\//.test(route)) continue;
      const current = http[route] ??= { count: 0, inBytes: 0, outBytes: 0 };
      for (const key of Object.keys(current)) current[key] += totals[key] ?? 0;
    }
  }
  assert.equal(windows.at(-1)?.connections, players.length, "Les 100 joueurs restent connectés pendant le relevé");
  const result = { name, http, sql, windows };
  console.log(name, JSON.stringify({ http, sql }));
  return result;
}

try {
  await expect.poll(() => ready || server.exitCode !== null, { timeout: 20000 }).toBe(true);
  assert.ok(ready, "Serveur local indisponible");
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge", args: ["--renderer-process-limit=16"], timeout: 60000 });
  const pages = [];
  for (let begin = 0; begin < players.length; begin += 10) {
    pages.push(...await Promise.all(players.slice(begin, begin + 10).map(async (player) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await context.addCookies([{ name: "ficodutch_account", value: player.token, url }]);
      await context.addInitScript(() => {
        localStorage.setItem("ficodutch-music-volume", "0");
        localStorage.setItem("ficodutch-effects-volume", "0");
      });
      return context.newPage();
    })));
  }
  const home = await phase("Accueil connecté", () => Promise.all(pages.map(async (page) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
    await expect(page.getByRole("list", { name: "Liste d’amis" })).toBeVisible({ timeout: 60000 });
  })));
  await pages[0].screenshot({ path: resolve(output, `${label}-accueil.png`) });
  const ranking = await phase("Première page du classement", () => Promise.all(pages.map(async (page) => {
    const podium = page.getByRole("region", { name: "Podium RN" });
    const podiumOnHome = await podium.isVisible();
    await page.getByRole("button", { name: "Classement", exact: true }).click({ timeout: 60000 });
    await expect(page.getByRole("table", { name: "Classement des joueurs" })).toBeVisible({ timeout: 60000 });
    if (!podiumOnHome) await expect(podium).toBeVisible({ timeout: 60000 });
  })));
  await pages[0].screenshot({ path: resolve(output, `${label}-classement.png`) });
  const duplicates = await phase("Lectures privées simultanées", () => Promise.all(pages.map((page, i) =>
    page.evaluate(async ({ own, friend }) => {
      const rewards = "/api/players/" + own + "/rewards";
      const urls = ["/api/friends", "/api/friends", "/api/friends/" + friend, rewards, rewards];
      await Promise.all(urls.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw Error(`${url} HTTP ${response.status}`);
        await response.json();
      }));
    }, { own: players[i].id, friend: players[(i + 1) % players.length].id }))));
  const result = { label, players: players.length, phases: [home, ranking, duplicates] };
  await writeFile(resolve(output, label + ".json"), JSON.stringify(result, null, 2) + "\n");
} finally {
  if (browser) await browser.close();
  if (server.exitCode === null && server.signalCode === null) {
    const closed = once(server, "close");
    server.kill();
    await closed;
  }
  lines.close();
}
