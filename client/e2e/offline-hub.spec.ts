import { expect, test } from "@playwright/test";
import { discardDrawn, drawDeck, expectLocalTurn, fixDeckOrder, guestName, openLobby, openSettings, openTwoPlayerHub,
  resolveTableDeparture } from "./tableFlow";

const mobile = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

test("les options permettent de quitter une table hors ligne sans dialogue natif", async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, ...mobile });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      window.confirm = () => false;
    });
    await page.goto("/");
    const create = page.getByRole("button", { name: "Créer un hub hors ligne" });
    await create.click();
    await page.getByRole("button", { name: "Ajouter un bot" }).click();
    await page.getByRole("button", { name: "Lancer la partie" }).click();
    await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 15_000 });
    const settings = await openSettings(page);
    const leave = settings.getByRole("button", { name: "Quitter la table", exact: true });
    await leave.click();
    await resolveTableDeparture(page, false);
    await expect(settings).toBeVisible();
    await leave.click();
    await page.getByRole("dialog", { name: "Quitter la table ?" }).screenshot({ path: testInfo.outputPath("confirmation-options-mobile.png") });
    await resolveTableDeparture(page);
    await expect(create).toBeVisible();
    await page.reload();
    await expect(create).toBeVisible();
  } finally { await context.close(); }
});

test("le hub ouvert hors ligne retrouve sa table et se publie à la reconnexion", async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ baseURL, ...mobile });
  const page = await context.newPage();
  const internet = `**/127.0.0.1:${process.env.FICODUTCH_OFFLINE_TEST_PORT ?? "15304"}/**`;
  await context.route(internet, (route) => route.abort());
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: /^Hors ligne$/ })).toBeVisible();
  const shortcuts = page.getByRole("navigation", { name: "Raccourcis" });
  await expect(shortcuts.getByRole("button")).toHaveText(["Mes stats", "Médailles", "Classement", "Thèmes"]);
  await expect(shortcuts).toBeInViewport({ ratio: 1 });
  await expect(shortcuts).toHaveCSS("height", "31px");
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(780);
  await page.screenshot({ path: testInfo.outputPath("01-accueil-hors-ligne.png") });
  await shortcuts.getByRole("button", { name: "Médailles", exact: true }).click();
  await expect(page).toHaveURL("/recompenses");
  await expect(page.getByRole("heading", { name: "Connexion" })).toBeVisible();
  await page.getByRole("link", { name: "Accueil", exact: true }).click();
  await page.getByRole("button", { name: "Créer un hub hors ligne" }).click();
  await page.getByRole("button", { name: "Ajouter un bot" }).click();
  await expect(page.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("02-hub-hors-ligne.png") });
  await page.getByRole("button", { name: "Lancer la partie" }).click();
  await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: testInfo.outputPath("03-manche-hors-ligne.png") });
  await page.reload();
  await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 15_000 });
  const observer = await browser.newPage({ baseURL });
  try {
    await openLobby(observer, "ObservateurReconnecte");
    await context.unroute(internet);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
      window.dispatchEvent(new Event("online"));
    });
    await expect(observer.locator(".hub-item").filter({ hasText: /Hub de / })).toBeVisible({ timeout: 18_000 });
    await expect(page.locator(".game-table")).toBeVisible();
    await observer.screenshot({ path: testInfo.outputPath("04-hub-publie-ordinateur.png") });
  } finally { await observer.close(); await context.close(); }
});

test("deux humains présents au lancement jouent avec le moteur du serveur", async ({ browser, baseURL }, testInfo) => {
  const host = await browser.newPage({ baseURL, ...mobile, viewport: { width: 360, height: 640 } });
  const guest = await browser.newPage({ baseURL, ...mobile, viewport: { width: 360, height: 800 } });
  try {
    const start = await openTwoPlayerHub(host, guest, "HoteServeur", "InviteServeur");
    await start.click();
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 15_000 });
    await expect(guest.getByRole("region", { name: "Mémorisation" })).toBeVisible();
    await expect.poll(async () => await drawDeck(host).isEnabled() || await drawDeck(guest).isEnabled(),
      { timeout: 20_000 }).toBe(true);
    const active = await drawDeck(host).isEnabled() ? host : guest;
    const observer = active === host ? guest : host;
    await drawDeck(active).click();
    await expect(active.getByRole("img", { name: /^Carte tirée, / })).toBeVisible();
    await expect(observer.getByRole("img", { name: /^Carte tirée, / })).toHaveCount(0);
    await active.screenshot({ path: testInfo.outputPath("05-manche-serveur-mobile.png") });
  } finally { await host.close(); await guest.close(); }
});

test("un arrivant observe la manche et rejoint la suivante sans changer de Hub", async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(95_000);
  const host = await browser.newPage({ baseURL, ...mobile });
  const guest = await browser.newPage({ baseURL, ...mobile });
  try {
    await fixDeckOrder(host);
    await openLobby(host, "HoteHybride");
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await host.getByRole("button", { name: "Ajouter un bot" }).click();
    await host.getByRole("button", { name: "Lancer la partie" }).click();
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 15_000 });
    await openLobby(guest, "InviteHybride");
    await guest.locator(".hub-item").filter({ hasText: `Hub de ${guestName("HoteHybride")}` })
      .getByRole("button", { name: "Rejoindre", exact: true }).click();
    await expect(guest.getByText(/prochaine manche/i)).toBeVisible({ timeout: 15_000 });
    await guest.screenshot({ path: testInfo.outputPath("06-spectateur-mobile.png") });
    await expectLocalTurn(host, 40_000);
    await drawDeck(host).click();
    await host.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(host);
    const next = host.getByRole("button", { name: "Manche suivante" });
    await expect(next).toBeEnabled({ timeout: 35_000 });
    await next.click();
    await expect(guest.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 20_000 });
    await expect(guest.getByText(/tu rejoindras la prochaine manche/i)).toHaveCount(0);
    await guest.screenshot({ path: testInfo.outputPath("07-manche-suivante-mobile.png") });
    await host.reload();
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
  } finally { await host.close(); await guest.close(); }
});
