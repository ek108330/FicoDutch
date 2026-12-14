import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

test("Android ouvre sa première manche hors ligne, l’enregistre et transmet un seul forfait", async ({ page, context, baseURL }, artifacts) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const accountToken = process.env.TEST_TOURNAMENT_OFFLINE_PUBLIC === "1" ? "v" : "k";
  await context.addCookies([{ name: "ficodutch_account", value: accountToken.repeat(43), url: baseURL! }]);
  await page.addInitScript(() => { Object.assign(window, { noknokDutchNativeOnline: true }); });
  await page.goto("/");
  await page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" }).click();
  await expect(page.getByRole("button", { name: "Autoriser le jeu hors ligne" })).toBeVisible();
  const prepared = page.waitForResponse((response) => response.url().endsWith("/api/tournament/local/prepare"));
  await page.getByRole("button", { name: "Autoriser le jeu hors ligne" }).click();
  expect((await prepared).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Autoriser le jeu hors ligne" })).toHaveCount(0);
  await expect(page.getByText("Inscrit", { exact: true })).toHaveCount(0);
  const isFit = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const onlineSignal = (online: boolean) => page.evaluate((value) => {
    Object.assign(window, { noknokDutchNativeOnline: value });
    window.dispatchEvent(new CustomEvent("ficodutch:native-network", { detail: value }));
  }, online);
  await context.setOffline(true);
  await onlineSignal(false);
  await expect(page.getByText(/Classement enregistré le/)).toBeVisible();
  for (const height of [640, 780, 800]) {
    await page.setViewportSize({ width: 360, height });
    expect(await isFit()).toBe(true);
    await page.screenshot({ path: artifacts.outputPath(`tournoi-hors-ligne-1080x${height * 3}.png`) });
  }
  await page.setViewportSize({ width: 800, height: 360 });
  expect(await isFit()).toBe(true);
  await page.screenshot({ path: artifacts.outputPath("tournoi-hors-ligne-paysage.png") });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByRole("button", { name: "Retour à l’accueil" }).click();
  const tile = page.getByRole("button", { name: "Ouvrir le tournoi hebdomadaire" });
  await expect(tile).toContainText("Hors ligne");
  await page.screenshot({ path: artifacts.outputPath("accueil-tuile-tournoi-hors-ligne.png") });
  await tile.click();
  await page.getByRole("button", { name: "Lancer la manche suivante, n°1/" }).click();
  await expect(page.getByRole("region", { name: "Mémorisation", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Quarts · Manche 1/20")).toBeVisible();
  await page.getByRole("button", { name: "Mettre la partie en pause" }).click();
  await expect(page.getByRole("heading", { name: "Partie en pause" })).toBeVisible();
  await page.screenshot({ path: artifacts.outputPath("pause-tournoi-hors-ligne.png"), scale: "css" });
  await page.getByRole("button", { name: "Reprendre la partie" }).click();
  await page.locator(".position-bottom").getByRole("button", { name: "Carte 1 face cachée", exact: true }).click();
  await expect(page.locator(".position-bottom").getByRole("button", { name: /^Carte 1 (?!face cachée)/ })).toBeVisible();
  await page.screenshot({ path: artifacts.outputPath("manche-1-memorisation-hors-ligne.png") });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Abandonner", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Manche 1", exact: true })).toBeVisible();
  await expect(page.getByText("Abandon", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manche suivante" })).toBeEnabled();
  await page.screenshot({ path: artifacts.outputPath("manche-1-abandon-hors-ligne.png") });
  const submitted = page.waitForResponse((response) => response.url().endsWith("/api/tournament/local/result"));
  await context.setOffline(false);
  await onlineSignal(true);
  const receipt = await submitted;
  expect(receipt.ok()).toBe(true);
  expect((await receipt.json()).status).toBe("official");
  const official = await (await page.request.get("/api/tournament")).json();
  expect(official.attempts).toHaveLength(1);
  expect(official.attempts[0].status).toBe("abandoned");
  expect(official.player.count).toBe(1);
  expect(errors).toEqual([]);
});
