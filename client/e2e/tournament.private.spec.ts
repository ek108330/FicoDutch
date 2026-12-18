import { expect, test } from "@playwright/test";
import { io } from "socket.io-client";
import { writeFileSync } from "node:fs";

const cookie = (origin: string, key: string) => ({ name: "ficodutch_account", value: key.repeat(43), url: origin });

test("repêchage mobile, qualification et classement HC après rechargement", async ({ browser, baseURL }, testInfo) => {
  test.skip(process.env.TEST_TOURNAMENT_RESCUE !== "1", "Édition publique avec repêchage");
  const layouts = [
    { width: 360, height: 640, dpr: 3 }, { width: 360, height: 780, dpr: 3 },
    { width: 360, height: 800, dpr: 3 }, { width: 780, height: 360, dpr: 3 },
    { width: 1280, height: 800, dpr: 1 },
  ];
  for (const { width, height, dpr } of layouts) {
    const context = await browser.newContext({ baseURL, viewport: { width, height }, deviceScaleFactor: dpr,
      isMobile: dpr === 3, hasTouch: dpr === 3 });
    try {
      await context.addCookies([cookie(baseURL!, "k")]);
      const page = await context.newPage();
      await page.goto("/tournoi");
      await expect(page.getByRole("heading", { name: "Quarts · Repêchage" })).toBeVisible();
      await expect(page.getByText("1/8 qualifiés · 7 places disponibles")).toBeVisible();
      await expect(page.getByText("Manches obligatoires jouées · 1/2")).toBeVisible();
      await expect(page.getByRole("button", { name: /Lancer la manche suivante, n°2\/2/ })).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`repechage-${width}x${height}.png`), scale: "css", fullPage: true });
      if (width === 780) {
        await page.addStyleTag({ content: ":root { --native-safe-left: 32px; --native-safe-right: 32px; --native-safe-bottom: 16px; }" });
        const note = page.getByText("Le classement officiel est figé.");
        await note.scrollIntoViewIfNeeded();
        await expect(note).toBeInViewport();
      }
      if (width !== 1280) continue;
      const headers = { Origin: baseURL! };
      const attempt = await page.request.post("/api/tournament/start", { headers });
      expect(attempt.ok()).toBe(true);
      const { id } = await attempt.json() as { id: string };
      expect((await page.request.post(`/api/tournament/attempt/${id}/abandon`, { headers })).ok()).toBe(true);
      await expect(page.getByRole("button", { name: /Lancer la manche suivante, n°1\/3/ })).toBeEnabled();
      await page.reload();
      await expect(page.getByRole("button", { name: /Lancer la manche suivante, n°1\/3/ })).toBeEnabled();
      await page.getByText("Quarts · classement définitif", { exact: true }).last().click();
      const table = page.getByRole("table", { name: "Classement définitif" });
      const mine = table.getByRole("row").filter({ hasText: "Kevin" });
      await expect(mine).toContainText("HC");
      await expect(mine).toContainText("Qualifié");
      await page.screenshot({ path: testInfo.outputPath("repechage-qualifie-hc.png"), fullPage: true });
    } finally { await context.close(); }
  }
});

test("repêchage mobile ouvert à TestPC sans inscription préalable", async ({ page, baseURL }, testInfo) => {
  test.skip(process.env.TEST_TOURNAMENT_RESCUE !== "1", "Édition publique avec repêchage");
  await page.context().addCookies([cookie(baseURL!, "t")]);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/tournoi");
  await expect(page.getByRole("heading", { name: "Quarts · Repêchage" })).toBeVisible();
  await expect(page.getByText("Manches obligatoires jouées · 0/2")).toBeVisible();
  const start = page.getByRole("button", { name: "Lancer la manche suivante, n°1/2 · 1 bot", exact: true });
  await expect(start).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("repechage-testpc-non-inscrit.png"), scale: "css" });
  await start.click();
  await expect(page.getByRole("button", { name: "Abandonner", exact: true })).toBeVisible();
  const snapshot = await (await page.request.get("/api/tournament")).json();
  expect(snapshot.player.registered).toBe(true);
  expect(snapshot.player.phase).toBe(0);
  expect(snapshot.active).toBeTruthy();
});

test("Kevin rejoint la table privée, reprend la même manche et voit son forfait au classement", async ({ page, baseURL }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().addCookies([cookie(baseURL!, "k")]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const tile = page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" });
  await expect(tile).toBeVisible();
  await expect(tile).toContainText("Non inscrit");
  await page.screenshot({ path: testInfo.outputPath("tournoi-accueil-mobile.png") });
  await tile.click();
  const start = page.getByRole("button", { name: "Lancer la manche suivante, n°1/" });
  await expect(start).toBeEnabled();
  await expect(start).toContainText("Lancer la manche suivante");
  await expect(page.locator(".tournament-notices")).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Détails du tournoi" });
  expect((await start.boundingBox())!.y + (await start.boundingBox())!.height).toBeLessThan((await nav.boundingBox())!.y);
  await expect(page.getByRole("button", { name: "Autoriser le jeu en ligne", exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Phases du tournoi" })).toContainText("Verrouillée");
  const checkFit = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(await checkFit()).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("tournoi-phases-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.screenshot({ path: testInfo.outputPath("tournoi-phases-ordinateur.png") });
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await checkFit()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  const headers = { Origin: baseURL! };
  await start.click();
  const abandon = page.getByRole("button", { name: "Abandonner", exact: true });
  await expect(abandon).toHaveCSS("background-color", "rgb(145, 59, 54)");
  await expect(abandon).toHaveCSS("color", "rgb(255, 255, 255)");
  await page.screenshot({ path: testInfo.outputPath("tournoi-prechargement-mobile.png"), scale: "css" });
  const api = await page.request.get("/api/tournament");
  const { active } = await api.json() as { active: string };
  expect(active).toBeTruthy();
  for (const [key, allowed] of [["k", true], ["t", false], ["", false]] as const) {
    const peer = io(baseURL!, { forceNew: true, transports: ["websocket"],
      extraHeaders: { Origin: baseURL!, ...(key && { Cookie: `ficodutch_account=${key.repeat(43)}` }) } });
    try {
      expect(await peer.timeout(5000).emitWithAck("tournament:card-blocked", { hubId: active, turn: 1 })).toBe(allowed);
    } finally { peer.disconnect(); }
  }
  expect((await page.request.post("/api/tournament/start", { headers })).status()).toBe(409);
  const memory = page.getByRole("region", { name: "Mémorisation", exact: true });
  await expect(memory).toBeVisible({ timeout: 12_000 });
  for (const [width, height] of [[360, 640], [360, 780], [360, 800], [780, 360], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    const [left, options] = await Promise.all([
      abandon.boundingBox(), page.getByRole("button", { name: "Options", exact: true }).boundingBox(),
    ]);
    expect(left!.height).toBe(options!.height);
    expect(left!.y).toBe(options!.y);
    if (height === 780 || width === 1280) {
      await page.locator(".table-options").screenshot({ path: testInfo.outputPath(`abandon-alignement-${width}.png`) });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("Quarts · Manche 1/20")).toBeVisible();
  const pause = page.getByRole("button", { name: "Mettre la partie en pause" });
  await expect(page.locator(".leader-crown")).toHaveCount(0);
  await pause.click();
  await page.locator(".table-pause-panel .settings-trigger").click();
  await page.getByRole("button", { name: "Fermer les paramètres" }).click();
  await expect(page.getByRole("heading", { name: "Partie en pause" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("pause-tournoi-mobile.png") });
  await page.getByRole("button", { name: "Reprendre la partie" }).click();
  await expect(memory).toBeVisible();
  const emoji = page.getByRole("button", { name: "Émojis de la table" });
  await emoji.click();
  await page.getByRole("group", { name: "Choisir un émoji de table" }).getByRole("button").first().click();
  await expect(emoji).toHaveAttribute("aria-expanded", "false");
  await emoji.click();
  await page.screenshot({ path: testInfo.outputPath("smileys-tournoi-mobile.png") });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  await emoji.click();
  await page.screenshot({ path: testInfo.outputPath("smileys-tournoi-pc.png") });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const hand = page.locator(".position-bottom");
  await hand.getByRole("button", { name: "Carte 1 face cachée", exact: true }).click();
  const card = hand.getByRole("button", { name: /^Carte 1 (?!face cachée)/ });
  await expect(card).toBeVisible();
  const face = await card.getAttribute("aria-label");
  await page.screenshot({ path: testInfo.outputPath("tournoi-manche-mobile.png") });
  await page.reload();
  await expect(page.getByText("Quarts · Manche 1/20")).toBeVisible();
  await expect(card).toHaveAttribute("aria-label", face!);
  await page.getByRole("button", { name: "Abandonner", exact: true }).click({ trial: true });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Abandonner", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Manche 1", exact: true })).toBeVisible();
  await expect(page.getByText("Abandon", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tournoi-resultat-mobile.png") });
  const nativeBack = () => page.evaluate(() => window.dispatchEvent(new Event("ficodutch:back", { cancelable: true })));
  await nativeBack();
  await expect(page.getByRole("button", { name: "Lancer la manche suivante, n°2/" })).toBeEnabled();
  await page.getByRole("button", { name: "Mes manches" }).click();
  const log = page.getByRole("table", { name: "Historique des manches" });
  await expect(log.locator("tbody")).toHaveCount(1);
  await expect(log.getByText("Abandon", { exact: true })).toBeVisible();
  await log.getByRole("button", { name: "Détail de la manche 1 · Abandon" }).click();
  await expect(log.locator(".tournament-round-expansion")).toContainText("0,00 pts");
  await page.screenshot({ path: testInfo.outputPath("retour-detail-manche.png"), scale: "css" });
  await nativeBack();
  await expect(log.locator(".tournament-round-expansion")).toHaveCount(0);
  await expect(log).toBeVisible();
  await nativeBack();
  await expect(start).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lancer la manche suivante, n°2/" })).toBeVisible();
  const history = page.getByRole("button", { name: "Historique" });
  await history.click();
  const originalHistory = await page.evaluate(() => window.history.length);
  await history.click();
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistory);
  await page.getByRole("button", { name: /Semaine 49/ }).click();
  await expect(page.getByRole("heading", { name: "Podium final" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tournoi-podium-mobile.png") });
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Historique des tournois" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Podium final" })).toHaveCount(0);
  await page.goForward();
  await expect(page.getByRole("table", { name: "Classement définitif" })).toBeVisible();
  await page.getByRole("region", { name: "Podium final" }).getByRole("link", { name: /Partenaire/ }).click();
  await page.getByRole("link", { name: "Retour au classement" }).click();
  await expect(page.getByRole("table", { name: "Classement définitif" })).toBeVisible();
  await page.getByRole("button", { name: "Retour à l’historique" }).click();
  await expect(page.getByRole("heading", { name: "Podium final" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("retour-historique.png"), scale: "css" });
  await expect(page.getByRole("button", { name: "Médailles", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retour à la vue du tournoi" }).click();
  await page.getByRole("button", { name: "Règlement" }).click();
  await nativeBack();
  await expect(page.getByRole("button", { name: "Retour à l’accueil" })).toBeVisible();
  await nativeBack();
  await tile.waitFor();
  await expect(tile.locator(".tournament-home-rank")).toContainText(/1er\s*\/ 0/);
  await expect(tile.locator(".tournament-home-rank")).toContainText("Provisoire");
  await expect(tile.locator(".tournament-home-meter")).toHaveAttribute("aria-valuenow", "1");
  await page.getByRole("button", { name: "Médailles", exact: true }).click();
  await expect(page.getByRole("region", { name: "Tournois", exact: true })).toContainText("0 médailles débloquées");
  await page.getByRole("button", { name: /Podiums/ }).click();
  await expect(page.getByRole("group", { name: "Sept paliers" }).getByRole("button")).toHaveCount(7);
  await page.screenshot({ path: testInfo.outputPath("tournoi-badges-mobile.png") });
  await nativeBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Tournois", exact: true })).toContainText("0 médailles débloquées");
  await nativeBack();
  await tile.click();
  await page.getByRole("button", { name: "Règlement" }).click();
  await page.getByRole("button", { name: "Paramètres du jeu" }).click();
  await expect(page.getByRole("dialog", { name: "Paramètres du jeu" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("retour-parametres-mobile.png"), scale: "css" });
  await nativeBack();
  await expect(page.getByRole("dialog", { name: "Paramètres du jeu" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Règlement · version/ })).toBeVisible();
  await expect(page.locator(".tournament-rules .bot-difficulty-badge")).toHaveText("Bot standard");
  await expect(page.locator(".tournament-rules .bot-difficulty-badge")).toHaveCSS("background-color", "rgb(234, 181, 45)");
  await page.screenshot({ path: testInfo.outputPath("tournoi-bot-standard.png") });
  await page.screenshot({ path: testInfo.outputPath("retour-reglement-mobile.png"), scale: "css" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goBack();
  await expect(page.getByRole("button", { name: "Lancer la manche suivante, n°2/" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("retour-tournoi-ordinateur.png"), scale: "css" });
  await page.goBack();
  await expect(tile).toBeVisible();
  await expect(page).toHaveURL("/");
  expect(errors).toEqual([]);
});

test("l’accueil sépare le rang du quota et affiche la progression vers dix manches", async ({ page, baseURL }, testInfo) => {
  await page.context().addCookies([cookie(baseURL!, "t")]);
  const tile = page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" });
  let count = 0;
  await page.route("**/api/tournament", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    Object.assign(data.player, { count, average: count ? 9.2 : null, rank: count >= 10 ? 3 : null,
      provisionalRank: count > 0 && count < 10 ? 3 : null, status: count >= 10 ? "eligible" : count ? "registered" : "not-registered" });
    await route.fulfill({ response, json: { ...data, eligibleCount: count > 3 ? 12 : 0 } });
  });
  for (const [played, width, height] of [[0, 360, 640], [3, 360, 640], [6, 360, 780], [10, 360, 800], [14, 780, 360], [20, 1280, 800]]) {
    count = played;
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const meter = tile.locator(".tournament-home-meter");
    const rank = tile.locator(".tournament-home-rank");
    await expect(meter).toHaveAttribute("aria-valuenow", String(Math.min(played, 10)));
    await expect(meter).toHaveAttribute("aria-valuemax", "10");
    await expect(meter).toContainText(`${played} manches jouées`);
    await expect(meter.locator(".tournament-home-meter-fill")).toHaveAttribute("style", `width: ${Math.min(played * 10, 100)}%;`);
    await expect(meter.locator("svg")).toHaveCount(played >= 10 ? 1 : 0);
    if (played) {
      await expect(rank).toContainText(new RegExp(`3e\\s*/ ${played > 3 ? 12 : 0}`));
      await expect(rank.getByText("Provisoire")).toHaveCount(played < 10 ? 1 : 0);
    } else await expect(rank).toHaveCount(0);
    await expect(tile).not.toContainText(/Minimum atteint|\d+\/20 manches/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await tile.screenshot({ path: testInfo.outputPath(`accueil-tournoi-${played}-manches.png`), scale: "css" });
  }
});

test("les vingt manches remplacent le lancement et le repêchage rétablit les phases", async ({ page, baseURL }, testInfo) => {
  await page.context().addCookies([cookie(baseURL!, "t")]);
  let complete = true;
  await page.route("**/api/tournament", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    Object.assign(data.week, { phase: 1, globalPhase: 1 });
    Object.assign(data.player, { phase: 1, count: complete ? 20 : 0, registered: true, eligible: complete,
      status: complete ? "maximum" : "rescued", canWithdraw: false });
    data.ranking = [];
    data.next = complete ? null : { number: 1, bots: 1, execution: "server" };
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/tournoi");
  await expect(page.locator(".tournament-complete")).toHaveText("20/20 manches jouées");
  await expect(page.locator(".tournament-next")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("compact-20.png"), scale: "css" });
  complete = false;
  await page.reload();
  await expect(page.locator(".tournament-complete")).toHaveCount(0);
  await expect(page.locator(".tournament-next")).toContainText("n°1/20");
  await expect(page.locator('[data-phase-state="done"]')).toContainText("Quarts");
  await expect(page.locator('[data-phase-state="active"]')).toContainText("Demies");
});

test("le tournoi et ses événements sont cachés aux invités et comptes hors liste", async ({ page, baseURL }) => {
  expect((await page.request.get("/api/tournament")).status()).toBe(404);
  expect((await page.request.get("/tournoi")).status()).toBe(404);
  await page.context().addCookies([cookie(baseURL!, "v")]);
  await page.goto("/");
  await expect(page.locator(".home-identity")).toContainText("Visiteur");
  await expect(page.getByRole("button", { name: /Tournoi hebdomadaire/ })).toHaveCount(0);
  await expect(page.locator(".tournament-medal")).toHaveCount(0);
  expect((await page.request.get("/api/tournament")).status()).toBe(404);
  expect((await page.request.post("/api/tournament/start", { headers: { Origin: baseURL! } })).status()).toBe(404);
  const socket = io(baseURL!, { autoConnect: false, extraHeaders: { Cookie: `ficodutch_account=${"v".repeat(43)}` } });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
      socket.connect();
    });
    expect(await socket.timeout(2_000).emitWithAck("tournament:watch")).toBeNull();
    expect(await socket.timeout(2_000).emitWithAck("tournament:action", { id: "fc0d0000-0000-4000-8000-000000000001", command: { type: "turn-action" } })).toBe(false);
  } finally { socket.disconnect(); }
});

test("Partenaire peut voir le tournoi uniquement sur le service d’essai", async ({ page, baseURL }, testInfo) => {
  const isolated = process.env.TEST_TOURNAMENT_ISOLATED === "1";
  await page.context().addCookies([cookie(baseURL!, "p")]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".home-identity")).toContainText("Partenaire");
  const tile = page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" });
  if (isolated) await expect(tile).toBeVisible();
  else await expect(tile).toHaveCount(0);
  expect((await page.request.get("/api/tournament")).status()).toBe(isolated ? 200 : 404);
  expect((await page.request.get("/tournoi")).status()).toBe(isolated ? 200 : 404);
  await page.screenshot({ path: testInfo.outputPath(isolated ? "partenaire-tournoi-essai.png" : "partenaire-accueil-principal.png") });
});

test("TestPC peut lancer les quarts, tandis que la demi-finale attend son annonce", async ({ page, baseURL }, testInfo) => {
  test.skip(process.env.TEST_TOURNAMENT_ISOLATED === "1", "Édition d’essai de la branche principale");
  await page.context().addCookies([cookie(baseURL!, "t")]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".home-identity")).toContainText("TestPC");
  await page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" }).click();
  await expect(page.getByText("Clôture à annoncer")).toBeVisible();
  await expect(page.getByRole("list", { name: "Phases du tournoi" }).locator("li").nth(1)).toContainText("Verrouillée");
  const start = page.getByRole("button", { name: "Lancer la manche suivante, n°1/" });
  await expect(start).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("testpc-quarts-ouverts-demifinale-verrouillee.png") });
  await start.click();
  await expect(page.getByText("Quarts · Manche 1/20")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("testpc-premiere-manche.png") });
});

test.describe("édition mobile du tournoi", () => {
  test.skip(process.env.TEST_TOURNAMENT_PRESENTATION !== "1", "Jeu de données de présentation privé");
  test.use({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

  test("les mains standard, les bonus, la moyenne et les historiques tiennent sur smartphone", async ({ page, baseURL }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.context().addCookies([cookie(baseURL!, "k")]);
    await page.goto("/tournoi");
    const table = page.locator(".game-table");
    await expect(table.locator(".tournament-table-caption")).toHaveText("Demies · Manche 13/20");
    await expect(page.getByRole("button", { name: "Abandonner", exact: true })).toHaveCSS("background-color", "rgb(145, 59, 54)");
    await expect(table.locator(".table-player")).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath("03-table-bordure-portrait.png"), scale: "css" });
    await table.locator(".position-bottom button[data-reactable=true]").press("r");
    const result = page.locator(".tournament-result");
    await expect(page.getByRole("heading", { name: "Manche 13", exact: true })).toBeVisible();
    await expect(result.getByRole("heading", { name: "Score du tournoi" })).toBeVisible();
    await expect(result.getByRole("heading", { name: "Score du tournoi" })).toHaveCSS("color", "rgb(255, 223, 145)");
    await expect(result).toHaveCSS("background-color", "rgb(28, 73, 55)");
    await expect(page.getByRole("region", { name: "Détail de la manche" }).getByRole("region", { name: /Main de/ })).toHaveCount(4);
    await expect(page.locator(".round-reward-banner")).toHaveCount(0);
    await expect(page.locator(".reward-toast")).toHaveCount(0);
    await expect(result.locator(".lucide-crown")).toHaveCount(0);
    for (const [symbol, color] of [["♥", "rgb(192, 13, 38)"], ["♦", "rgb(192, 13, 38)"], ["♠", "rgb(17, 17, 17)"]]) {
      const face = page.locator(".result-cards .card-face").filter({ hasText: symbol }).first();
      await expect(face.locator("b")).toHaveCSS("color", color);
      await expect(face.locator("span")).toHaveCSS("color", color);
    }
    await expect(page.locator(".result-hands[data-personalized] .result-hand").first()).toContainText("Kevin");
    await expect(result).toContainText("12,00 pts");
    await expect(result).toContainText("Top 10");
    await expect(result.getByText("Perfect-0", { exact: true })).toHaveCount(1);
    await expect(result.getByText("Domination", { exact: true })).toHaveCount(1);
    await expect(result).toContainText(/9,00 → 9,30\s*\(\+0,30\)/);
    await expect(result.locator(".tournament-rank-delta")).toHaveAttribute("data-direction", "up");
    await expect(result.getByRole("progressbar").locator("> span")).toHaveCount(20);
    await expect(result.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "13");
    const next = page.getByRole("button", { name: "Manche suivante" });
    await expect(next).toBeEnabled();
    const fit = () => page.evaluate(() => {
      const doc = document.scrollingElement!;
      return [
        Math.max(0, doc.scrollWidth - doc.clientWidth - 1),
        Math.max(0, document.body.scrollHeight - doc.clientHeight - 1),
      ];
    });
    for (const [width, height] of [[360,640], [360,780], [360,800], [320,540], [780,360], [1280,800]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate((landscape) => {
        document.documentElement.style.setProperty("--native-safe-left", landscape ? "30px" : "0px");
        document.documentElement.style.setProperty("--native-safe-right", landscape ? "30px" : "0px");
      }, height === 360);
      await expect.poll(fit, { message: `Débordement extérieur à ${width} × ${height} CSS` }).toEqual([0, 0]);
      await expect(next).toBeInViewport({ ratio: 1 });
      if (width === 360 || width === 1280) {
        expect(await page.locator(".tournament-result-body").evaluate((body) => body.scrollHeight - body.clientHeight)).toBeLessThanOrEqual(1);
      }
      if (height === 780 || width === 1280 || height === 360) await page.screenshot({
        path: testInfo.outputPath(`04-resultat-${width}x${height}.png`), scale: "css",
      });
    }
    await page.setViewportSize({ width: 360, height: 780 });
    await page.getByRole("button", { name: "Retour au tournoi", exact: true }).click();
    await expect(page.getByRole("region", { name: "Résultat de phase" })).toContainText("Qualifié");
    await expect(page.getByRole("region", { name: "Résultat de phase" })).toContainText("Demi-finale");
    await expect(page.getByRole("button", { name: "Lancer la manche suivante, n°14/" })).toBeEnabled();
    await expect(page.locator(".tournament-next .tournament-bots")).toHaveText("4");
    await page.screenshot({ path: testInfo.outputPath("01-02-tournoi-et-prochaine-manche.png"), scale: "css" });
    await expect(page.getByRole("table", { name: "Classement", exact: true })).toContainText("Places qualificatives");
    await expect(page.locator('.tournament-ranks [data-me="true"]')).toContainText("Kevin");
    await page.screenshot({ path: testInfo.outputPath("06-07-classement-et-qualification.png"), scale: "css" });
    await page.getByRole("button", { name: "Mes manches" }).click();
    const tableLog = page.getByRole("table", { name: "Historique des manches" });
    await expect(tableLog.locator("tbody")).toHaveCount(13);
    await expect(tableLog.locator(".tournament-round-row").first()).toHaveCSS("height", "24px");
    await page.screenshot({ path: testInfo.outputPath("compact-manches.png"), scale: "css" });
    const row = tableLog.getByRole("row").filter({ has: page.getByRole("button", { name: /Détail de la manche 13/ }) });
    const status = row.getByText("Terminée", { exact: true });
    await status.scrollIntoViewIfNeeded();
    const box = (await status.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(tableLog.locator(".tournament-round-expansion")).toContainText("12,00 pts");
    await expect(tableLog.locator(".tournament-round-expansion")).toContainText("Perfect-0");
    await expect(tableLog.getByRole("row").filter({ has: page.getByRole("button", { name: /Détail de la manche 12/ }) })
      .getByLabel("Retenue dans le Top 10")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("05-historique-manches.png"), scale: "css" });
    await page.getByRole("button", { name: "Historique", exact: true }).click();
    await expect(page.locator(".tournament-history-row")).toHaveCount(17);
    await page.screenshot({ path: testInfo.outputPath("09-historique-tournois.png"), scale: "css" });
    await page.getByRole("button", { name: /Semaine 49/ }).click();
    await expect(page.getByRole("region", { name: "Podium final" }).locator(".podium-step")).toHaveCount(2);
    await expect(page.getByRole("table", { name: "Classement définitif" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("08-podium-et-classement-final.png"), scale: "css" });
    await page.getByRole("button", { name: "Retour à l’historique" }).click();
    await page.getByRole("button", { name: "Retour à la vue du tournoi" }).click();
    const themes = ["pokemon", "one-piece", "noel", "ghibli", "presidentielle", "standard"];
    for (const theme of themes) {
      await page.getByRole("button", { name: "Paramètres du jeu" }).click();
      await page.getByRole("combobox", { name: "Thème" }).selectOption(theme);
      await page.getByRole("button", { name: "Fermer les paramètres" }).click();
      await expect(page.locator(".tournament-page")).toHaveAttribute("data-theme", theme);
      await expect.poll(fit).toEqual([0, 0]);
    }
    await page.getByRole("button", { name: "Lancer la manche suivante, n°14/" }).click();
    await expect(table.locator(".table-player")).toHaveCount(5);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Abandonner", exact: true }).click();
    await page.getByRole("button", { name: "Manche suivante" }).click();
    await expect(table.locator(".table-player")).toHaveCount(6);
    await page.screenshot({ path: testInfo.outputPath("03-table-six-joueurs.png"), scale: "css" });
    expect(errors).toEqual([]);
  });

  test("l’élimination affiche le bilan personnel sans ouvrir la phase suivante", async ({ page, baseURL }, testInfo) => {
    await page.context().addCookies([cookie(baseURL!, "t")]);
    await page.goto("/tournoi");
    const outcome = page.getByRole("region", { name: "Résultat de phase" });
    await expect(outcome).toContainText("Éliminé");
    await expect(outcome).toContainText("Quarts");
    await expect(page.locator('.tournament-phases [data-phase-state="eliminated"]')).toContainText("Quarts");
    await expect(page.locator('.tournament-phases [aria-current="step"]')).toContainText("Demies");
    await expect(page.getByRole("table", { name: "Classement", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Lancer la manche/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("07-bilan-elimination.png"), scale: "css" });
  });

  test("le désistement se confirme dans le jeu et peut être annulé par les trois moyens", async ({ page, baseURL }, testInfo) => {
    await page.context().addCookies([cookie(baseURL!, "p")]);
    await page.goto("/tournoi");
    const navigation = page.getByRole("navigation", { name: "Détails du tournoi" });
    const withdraw = navigation.getByRole("button", { name: "Se désister", exact: true });
    const dialog = page.getByRole("dialog", { name: "Se désister du tournoi ?" });
    await expect(navigation.getByRole("button")).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath("a1-actions-tournoi.png"), scale: "css" });
    for (const dismiss of [
      () => dialog.getByRole("button", { name: "Annuler" }).click(),
      () => page.mouse.click(2, 2),
      () => page.evaluate(() => window.dispatchEvent(new Event("ficodutch:back", { cancelable: true }))),
    ]) {
      await withdraw.click();
      await expect(dialog).toBeVisible();
      await dismiss();
      await expect(dialog).toHaveCount(0);
      await expect(withdraw).toBeVisible();
    }
    await withdraw.click();
    await page.screenshot({ path: testInfo.outputPath("c1-confirmation-mobile.png"), scale: "css" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: testInfo.outputPath("c1-confirmation-ordinateur.png"), scale: "css" });
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await withdraw.click();
    await dialog.getByRole("button", { name: "Se désister", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Désisté", { exact: true })).toBeVisible();
    await expect(withdraw).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Lancer la manche/ })).toHaveCount(0);
    expect((await page.request.post("/api/tournament/withdraw", { headers: { Origin: baseURL! } })).status()).toBe(409);
    await expect(page).toHaveURL("/tournoi");
    await page.setViewportSize({ width: 360, height: 780 });
    await page.screenshot({ path: testInfo.outputPath("a1-desiste-actions-masquees.png"), scale: "css" });
  });
});

test.describe("édition V3 du tournoi", () => {
  const clock = process.env.TEST_TOURNAMENT_CALENDAR_CLOCK;
  test.skip(!clock, "Calendrier du tournoi simulé");
  test.use({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

  test("les badges, la finale clôturée samedi et le portrait du dimanche s’actualisent", async ({ page, browser, baseURL }, testInfo) => {
    await page.context().addCookies([cookie(baseURL!, "k")]);
    await page.goto("/");
    await page.getByRole("button", { name: "Médailles", exact: true }).click();
    const collection = page.getByRole("region", { name: "Tournois", exact: true });
    const wins = collection.getByRole("group", { name: "Victoires", exact: true });
    const rounds = collection.getByRole("button", { name: "Manche de tournois" });
    await expect(collection.getByRole("button")).toHaveCount(4);
    await expect(collection.getByRole("progressbar")).toHaveCount(4);
    await expect(wins).toContainText("0");
    await expect(wins).not.toHaveAttribute("data-gold");
    await expect(wins.locator(".tournament-wins-cup")).toHaveCount(0);
    await expect(collection).toContainText("4 médailles débloquées");
    await expect(page.getByRole("progressbar", { name: "Progression globale des médailles" })).toHaveAttribute("value", "4");
    await expect(rounds).toHaveAttribute("aria-description", /Argent · 25/);
    await expect(rounds).not.toHaveAttribute("aria-description", /Nouvelles/);
    await expect(collection.getByRole("button", { name: "Podiums" })).toHaveAttribute("aria-description", /Verrouillé/);
    for (const [name, icon] of [
      ["Manche de tournois", "clipboard-list"], ["Demi-finale", "flag-triangle-right"],
      ["Finale", "swords"], ["Podiums", "medal"],
    ]) {
      await expect(collection.getByRole("button", { name, exact: true }).locator(`.lucide-${icon}`)).toBeVisible();
    }
    await collection.screenshot({ path: testInfo.outputPath("tournoi-victoires-zero-mobile.png"), scale: "css" });
    for (const [width, height] of [[360,640], [360,780], [360,800], [320,540], [780,360], [1280,800]]) {
      await page.setViewportSize({ width, height });
      await collection.scrollIntoViewIfNeeded();
      await expect.poll(() => collection.locator(".reward-grid > .reward-tile").evaluateAll((tiles) =>
        new Set(tiles.map((tile) => tile.getBoundingClientRect().top)).size)).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
      if (height === 780 || width === 1280) {
        await page.screenshot({ path: testInfo.outputPath(`d1-recompenses-${width}x${height}.png`), scale: "css" });
      }
    }
    await page.setViewportSize({ width: 360, height: 780 });
    await rounds.click();
    const tiers = page.getByRole("dialog", { name: "Manche de tournois" });
    await expect(tiers.locator(".reward-detail-progress-count")).toHaveText("63 / 100");
    await expect(tiers.locator(".reward-detail-progress-percent")).toHaveText("63 %");
    await expect(tiers.getByRole("progressbar", { name: "Progression · Manche de tournois" })).toHaveCSS("height", "16px");
    await expect(tiers.getByRole("group", { name: "Sept paliers" }).getByRole("button")).toHaveCount(7);
    await expect(tiers.getByRole("button", { name: "Légende · 2 500 · Verrouillé" })).toBeVisible();
    await expect(tiers.locator(".reward-featured .lucide-clipboard-list")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("d1-sept-paliers.png"), scale: "css" });
    await page.goBack();
    await expect(tiers).toHaveCount(0);
    await expect(rounds).not.toHaveAttribute("aria-description", /Nouvelles/);
    await page.goBack();
    const normalTile = page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" });
    const sundayTile = page.getByRole("button", { name: "Ouvrir les résultats définitifs du tournoi" });
    await expect(normalTile).toBeVisible();
    const finalist = await browser.newContext({ baseURL });
    try {
      await finalist.addCookies([cookie(baseURL!, "t")]);
      const before = await (await finalist.request.get("/api/tournament")).json();
      expect(before.week).toMatchObject({ status: "open", phase: 2, resultsDay: false });
      expect(before.next.number).toBe(20);
      const headers = { Origin: baseURL! };
      const start = await finalist.request.post("/api/tournament/start", { headers });
      expect(start.ok()).toBe(true);
      const { id } = await start.json();
      expect((await finalist.request.post(`/api/tournament/attempt/${id}/abandon`, { headers })).ok()).toBe(true);
      await expect.poll(async () => (await (await page.request.get("/api/tournament")).json()).week.status,
        { timeout: 12_000 }).toBe("finished");
      const closed = await (await page.request.get("/api/tournament")).json();
      expect(closed.week.resultsDay).toBe(false);
      expect(closed.history[0].end).toBeLessThan(closed.week.dates[3]);
      expect(closed.history[0].podium[0].name).toBe("Kevin");
      expect(closed.history[0].podium.map(({ rnGain }: { rnGain: unknown }) => rnGain)).toEqual([
        { promised: 3, credited: 2 }, { promised: 2, credited: 0 },
      ]);
      await expect(sundayTile).toHaveCount(0);
    } finally { await finalist.close(); }
    writeFileSync(clock!, "2026-12-19T23:00:00Z");
    await expect(sundayTile).toContainText("Vainqueur : Kevin", { timeout: 12_000 });
    expect(await sundayTile.locator(".tournament-winner-name").evaluate((name) =>
      Number.parseFloat(getComputedStyle(name).fontSize) > Number.parseFloat(getComputedStyle(name.parentElement!).fontSize))).toBe(true);
    await expect(sundayTile).toContainText("Prochain tournoi dans 24 h 00 min");
    await expect(sundayTile).not.toContainText(/manches|pts|Finale/);
    await expect(sundayTile.locator(".player-avatar")).toHaveCount(1);
    await expect(sundayTile.locator(".tournament-winner-cup svg")).toBeVisible();
    for (const [width, height] of [[320,540], [360,640], [360,800], [780,360], [1280,800]]) {
      await page.setViewportSize({ width, height });
      expect(await sundayTile.locator(".player-avatar").evaluate((avatar) => avatar.getBoundingClientRect().width)).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
    }
    await page.setViewportSize({ width: 360, height: 780 });
    await sundayTile.scrollIntoViewIfNeeded();
    await sundayTile.screenshot({ path: testInfo.outputPath("portrait-medaille-mobile.png"), scale: "css" });
    await sundayTile.click();
    await expect(page.getByRole("region", { name: "Podium final" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Classement définitif" })).toBeVisible();
    await expect(page.getByRole("row", { name: /Kevin/ })).toContainText("+2 RN");
    await expect(page.getByRole("row", { name: /TestPC/ })).toContainText("0 RN");
    await expect(page.getByText("Tournoi · +2 RN crédités sur +3. Le plafond de 100 RN est atteint.")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Détails du tournoi" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Jouer|Se désister/ })).toHaveCount(0);
    expect((await page.request.post("/api/tournament/start", { headers: { Origin: baseURL! } })).status()).toBe(404);
    await page.screenshot({ path: testInfo.outputPath("b1-resultats-definitifs.png"), scale: "css" });
    await page.goBack();
    await page.getByRole("button", { name: "Médailles", exact: true }).click();
    await expect(wins.locator(".tournament-wins-count")).toHaveText("1");
    await expect(wins).toHaveAttribute("data-gold", "true");
    await expect(wins).toHaveCSS("background-image", /linear-gradient/);
    await expect(wins.locator(".tournament-wins-cup .lucide-trophy")).toBeVisible();
    await expect(wins.locator(".tournament-wins-cup .lucide-leaf")).toHaveCount(2);
    for (const [width, height] of [[320,540], [360,640], [360,800], [780,360], [1280,800]]) {
      await page.setViewportSize({ width, height });
      expect(await wins.evaluate((tile) => tile.scrollWidth <= tile.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 360, height: 780 });
    await wins.scrollIntoViewIfNeeded();
    await collection.screenshot({ path: testInfo.outputPath("cinq-recompenses-tournoi.png"), scale: "css" });
    await wins.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    writeFileSync(clock!, "2026-12-20T23:00:00Z");
    await expect(normalTile).toContainText("Quarts", { timeout: 12_000 });
    await expect(sundayTile).toHaveCount(0);
    writeFileSync(clock!, "2026-12-26T23:00:00Z");
    await expect(sundayTile).toContainText("Aucun vainqueur cette semaine", { timeout: 12_000 });
    await expect(sundayTile).toContainText("Prochain tournoi dans 24 h 00 min");
    await expect(sundayTile.locator(".player-avatar")).toHaveCount(0);
    await sundayTile.scrollIntoViewIfNeeded();
    await sundayTile.screenshot({ path: testInfo.outputPath("dimanche-sans-vainqueur-mobile.png"), scale: "css" });
  });
});

test.describe("ouverture publique du tournoi", () => {
  const clock = process.env.TEST_TOURNAMENT_PUBLIC_CLOCK;
  test.skip(!clock, "Calendrier public simulé");
  test.use({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

  test("l’annonce apparaît pour tous et un compte hors essai joue à minuit sans recharger", async ({ page, browser, baseURL }, testInfo) => {
    const guestContext = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
    try {
      const guest = await guestContext.newPage();
      await guest.clock.install();
      await guest.goto(baseURL!);
      await guest.getByRole("button", { name: /Jouer en invité/ }).click();
      const guestTile = guest.getByRole("complementary", { name: "Tournoi hebdomadaire" });
      await expect(guestTile).toContainText("Début dans 2 h 00 min");
      await guestTile.scrollIntoViewIfNeeded();
      await guest.screenshot({ path: testInfo.outputPath("01-annonce-invite-360x640.png"), scale: "css" });
      await guestContext.setOffline(true);
      await guest.clock.fastForward(61_000);
      await expect(guestTile.locator("time")).toHaveText("1 h 59 min");
      await guest.clock.fastForward(118 * 60_000);
      await expect(guestTile.locator("time")).toHaveText("0 h 01 min");
      await guest.screenshot({ path: testInfo.outputPath("01-derniere-minute-360x640.png"), scale: "css" });
      await guestContext.setOffline(false);
      await page.context().addCookies([cookie(baseURL!, "v")]);
      await page.goto("/");
      const announcement = page.getByRole("complementary", { name: "Tournoi hebdomadaire" });
      await expect(announcement).toContainText("Début dans 2 h 00 min");
      await expect(announcement.locator("time")).toHaveAttribute("datetime", "PT2H0M");
      for (const [width, height] of [[360,780], [360,800], [780,360], [1280,800]]) {
        await page.setViewportSize({ width, height });
        await announcement.scrollIntoViewIfNeeded();
        await expect(announcement).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`02-annonce-${width}x${height}.png`), scale: "css" });
      }
      const headers = { Origin: baseURL! };
      expect((await page.request.get("/tournoi")).status()).toBe(404);
      expect((await page.request.post("/api/tournament/start", { headers })).status()).toBe(404);
      writeFileSync(clock!, "2026-12-13T23:00:00Z");
      const tournament = page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" });
      await expect(tournament).toBeVisible({ timeout: 12_000 });
      await page.setViewportSize({ width: 360, height: 780 });
      await tournament.click();
      const next = page.getByRole("button", { name: "Lancer la manche suivante, n°1/" });
      await expect(next).toBeEnabled();
      const overview = await (await page.request.get("/api/tournament")).json();
      expect(overview.week.id).toBe("2026-W51");
      expect(overview.week.rules.version).toBe("4.0");
      expect(overview.rewards.map(({ total }: { total: number }) => total)).toEqual([0, 0, 0, 0]);
      expect(overview.tournamentWins).toBe(0);
      expect(overview.history.map(({ id }: { id: string }) => id)).not.toContain("essai-2026-12");
      expect((await guest.request.post("/api/tournament/start", { headers })).status()).toBe(404);
      await page.screenshot({ path: testInfo.outputPath("03-premier-tournoi-public.png"), scale: "css" });
      await next.click();
      await expect(page.getByText("Quarts · Manche 1/20")).toBeVisible();
    } finally { await guestContext.close(); }
  });
});

test("le tournoi contre des bots enregistre son résultat en mode hors ligne", async ({ page, baseURL }) => {
  await page.context().addCookies([cookie(baseURL!, "k")]);
  await page.goto("/");
  const toggle = page.getByRole("switch", { name: "Mode hors ligne" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" }).click();
  const started = page.waitForResponse((response) => response.url().endsWith("/api/tournament/start") && response.ok());
  await page.getByRole("button", { name: "Lancer la manche suivante, n°1/" }).click();
  await expect(page.getByRole("region", { name: "Mémorisation", exact: true })).toBeVisible();
  const round = await (await started).json();
  expect(round.members.filter(({ isBot }: { isBot?: boolean }) => !isBot)).toHaveLength(1);
  expect(round.members.length).toBeGreaterThan(1);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Abandonner", exact: true }).click();
  await expect(page.getByText("Abandon", { exact: true })).toBeVisible();
  const tournament = await (await page.request.get("/api/tournament")).json();
  expect(tournament.active).toBeFalsy();
  expect(tournament.player.abandoned).toBe(1);
});
