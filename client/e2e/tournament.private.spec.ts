import { expect, test } from "@playwright/test";
import { io } from "socket.io-client";

const cookie = (origin: string, key: string) => ({ name: "ficodutch_account", value: key.repeat(43), url: origin });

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
  const start = page.getByRole("button", { name: "Lancer la manche 1", exact: true });
  await expect(start).toBeEnabled();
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
  const api = await page.request.get("/api/tournament");
  const { active } = await api.json() as { active: string };
  expect(active).toBeTruthy();
  expect((await page.request.post("/api/tournament/start", { headers })).status()).toBe(409);
  const memory = page.getByRole("region", { name: "Mémorisation", exact: true });
  await expect(memory).toBeVisible({ timeout: 12_000 });
  await expect(page.getByText("Tournoi hebdomadaire · Quarts · Manche 1/20")).toBeVisible();
  const hand = page.locator(".position-bottom");
  await hand.getByRole("button", { name: "Carte 1 face cachée", exact: true }).click();
  const card = hand.getByRole("button", { name: /^Carte 1 (?!face cachée)/ });
  await expect(card).toBeVisible();
  const face = await card.getAttribute("aria-label");
  await page.screenshot({ path: testInfo.outputPath("tournoi-manche-mobile.png") });
  await page.reload();
  await expect(page.getByText("Tournoi hebdomadaire · Quarts · Manche 1/20")).toBeVisible();
  await expect(card).toHaveAttribute("aria-label", face!);
  await page.getByRole("button", { name: "Abandonner", exact: true }).click({ trial: true });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Abandonner", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Résultat de la manche 1" })).toBeVisible();
  await expect(page.getByText("Abandon", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tournoi-resultat-mobile.png") });
  await page.getByRole("button", { name: "Retour au tournoi", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Lancer la manche 2" })).toBeEnabled();
  await page.getByRole("button", { name: "Mes manches" }).click();
  await expect(page.locator(".tournament-round-list > li")).toHaveCount(20);
  await expect(page.locator(".tournament-round-list > li").nth(2)).toContainText("Non jouée");
  await expect(page.locator(".tournament-round-list > li").nth(2)).not.toContainText("3 bots");
  await page.getByRole("button", { name: "Retour au tournoi" }).click();
  await page.getByRole("button", { name: "Historique" }).click();
  await page.getByRole("combobox", { name: "Semaine" }).selectOption("2026-W49");
  await expect(page.getByRole("heading", { name: "Podium final" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tournoi-podium-mobile.png") });
  await page.getByRole("button", { name: "Retour au tournoi" }).click();
  await page.getByRole("button", { name: "Récompenses", exact: true }).click();
  await expect(page.getByText("1 / 42 récompenses débloquées")).toBeVisible();
  await page.getByRole("button", { name: /Podiums/ }).click();
  await expect(page.getByRole("group", { name: "Sept paliers" }).getByRole("button")).toHaveCount(7);
  await page.screenshot({ path: testInfo.outputPath("tournoi-badges-mobile.png") });
  expect(errors).toEqual([]);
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
  const start = page.getByRole("button", { name: "Lancer la manche 1", exact: true });
  await expect(start).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("testpc-quarts-ouverts-demifinale-verrouillee.png") });
  await start.click();
  await expect(page.getByText("Tournoi hebdomadaire · Quarts · Manche 1/20")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("testpc-premiere-manche.png") });
});
