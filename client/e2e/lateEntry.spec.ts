import { guestName } from "./tableFlow";
import { expect, test, type Page } from "@playwright/test";
import { openSettings, discardDrawn, drawDeck, fixDeckOrder, openLobby, openTwoPlayerHub, expectLocalTurn, expectScreenFits } from "./tableFlow";

const hub = (page: Page) => page.locator(".hub-item").filter({ hasText: `Hub de ${guestName("AliceEntree")}` });
const join = (page: Page) => hub(page).getByRole("button", { name: "Rejoindre", exact: true });
const waiting = (page: Page) => page.getByRole("heading", { name: "En attente de la prochaine manche" });
const ranking = (page: Page) => page.getByRole("table", { name: "Classement cumulé" });
const variant = (page: Page, name: string) => page.locator(".result-variant-tiles").getByRole("button", { name, exact: true });
const badge = (page: Page, name: string) => variant(page, name).locator(".variant-proposal-count");

async function playTurn(page: Page, announceDutch = false, spectator?: Page) {
  await expectLocalTurn(page, 18_000);
  await drawDeck(page).click();
  if (spectator) {
    await expect(spectator.locator(".opponent-drawn-back")).toBeVisible();
    await expect(spectator.locator(".drawn-card-front")).toHaveCount(0);
    await expect(drawDeck(spectator)).toHaveCount(0);
  }
  if (announceDutch) {
    const announce = page.getByRole("button", { name: "Annoncer Dutch en fin de tour" });
    await announce.click();
    await expect(announce).toHaveAttribute("aria-pressed", "true");
  }
  await discardDrawn(page);
}

test("un nouvel invité observe la table, rejoint la manche suivante et hérite du plus haut total", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  test.setTimeout(105_000);
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL });
  const newcomer = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  const late = await browser.newPage({ baseURL, viewport: { width: 844, height: 390 } });
  try {
    const start = await openTwoPlayerHub(host, guest, "AliceEntree", "BobEntree");
    await Promise.all([openLobby(newcomer, "ChloeEntree"), openLobby(late, "DanaEntree")]);
    await host.getByRole("slider").press("Home");
    await start.click();
    await expectLocalTurn(guest, 18_000);

    await expect(hub(newcomer).getByText(/En cours$/)).toBeVisible();
    await hub(newcomer).getByRole("button", { name: `Aperçu du Hub de ${guestName("AliceEntree")}` }).click();
    const preview = newcomer.getByRole("dialog", { name: `Hub de ${guestName("AliceEntree")}` });
    await expect(preview.getByRole("group", { name: "Variantes" }).locator("[data-active]")).toHaveCount(4);
    await newcomer.screenshot({ path: testInfo.outputPath("apercu-variantes-en-cours.png") });
    await preview.getByRole("button", { name: "Rejoindre" }).click();
    await expect(waiting(newcomer)).toBeVisible();
    const banner = newcomer.locator(".spectator-banner");
    await expect(banner.getByRole("button", { name: "Quitter", exact: true })).toBeVisible();
    await expect(banner.locator("p")).toHaveCount(0);
    await expect(ranking(newcomer)).toHaveCount(0);
    const spectatorTable = newcomer.locator(".game-table");
    await expect(spectatorTable.locator(".table-player")).toHaveCount(2);
    await expect(spectatorTable.locator(".playing-card.face-down")).toHaveCount(8);
    await expect(spectatorTable.locator("button.playing-card")).toHaveCount(0);
    expect((await waiting(newcomer).boundingBox())!.y).toBeLessThan((await spectatorTable.boundingBox())!.y);
    await expectScreenFits(newcomer);
    await newcomer.reload();
    await expect(waiting(newcomer)).toBeVisible();
    await newcomer.getByRole("button", { name: "Émojis de la table" }).click();
    await newcomer.getByRole("button", { name: "Pouce en l’air" }).click();
    for (const page of [host, guest]) {
      await expect(page.locator(".game-table").getByRole("complementary", { name: "Joueurs en attente" })).toContainText(`${guestName("ChloeEntree")}`);
      await expect(page.getByRole("status", { name: `${guestName("ChloeEntree")} · Pouce en l’air` })).toBeVisible();
    }
    await Promise.all([
      newcomer.screenshot({ path: testInfo.outputPath("01-attente-nouvel-invite-portrait.png") }),
      host.screenshot({ path: testInfo.outputPath("emoji-spectateur-recu.png") }),
    ]);

    await playTurn(guest, true, newcomer);
    await playTurn(host);
    await expect(host.getByRole("region", { name: `Main de ${guestName("BobEntree")}` })).toContainText("36 +10");
    await expect(host.getByText(`En attente de la prochaine manche · ${guestName("ChloeEntree")}`)).toBeVisible();
    await expect(ranking(newcomer)).toBeVisible();
    await expect(newcomer.getByRole("region", { name: `Main de ${guestName("BobEntree")}` })).toHaveCount(0);
    await expect(host.getByRole("region", { name: `Main de ${guestName("ChloeEntree")}` })).toHaveCount(0);
    await variant(guest, "Pose infinie").click();
    await variant(guest, "6 cartes").click();
    await expect(variant(guest, "Pose infinie")).toHaveAttribute("aria-pressed", "true");
    for (const page of [host, newcomer]) {
      await expect(badge(page, "Pose infinie")).toHaveText("1");
      await expect(badge(page, "6 cartes")).toHaveText("1");
    }
    await variant(newcomer, "Pose infinie").click();
    await expect(badge(host, "Pose infinie")).toHaveText("2");
    await expect(variant(host, "Pose infinie")).toHaveAccessibleDescription(new RegExp(`${guestName("BobEntree")} et ${guestName("ChloeEntree")}`));
    await variant(guest, "Pose infinie").click();
    await expect(variant(guest, "Pose infinie")).toHaveAttribute("aria-pressed", "false");
    await expect(badge(host, "Pose infinie")).toHaveText("1");
    await variant(guest, "Pose infinie").click();
    await expect(badge(host, "Pose infinie")).toHaveText("2");
    await host.screenshot({ path: testInfo.outputPath("pastilles-propositions-hote.png") });
    await newcomer.screenshot({ path: testInfo.outputPath("proposition-par-un-joueur.png") });
    await host.screenshot({ path: testInfo.outputPath("02-classement-et-joueuse-en-attente.png") });

    await join(late).click();
    for (const observer of [newcomer, late]) {
      await expect(ranking(observer).getByRole("row")).toHaveText(await ranking(host).getByRole("row").allTextContents());
      await expect(observer.getByRole("status")).toHaveText("Tu entreras en jeu à la prochaine manche.");
      await expect(observer.getByRole("region", { name: "Détail de la manche" })).toHaveCount(0);
      await expect(observer.getByRole("button", { name: "Manche suivante" })).toHaveCount(0);
    }
    await newcomer.screenshot({ path: testInfo.outputPath("02-classement-nouvel-invite-portrait.png") });
    late.once("dialog", (dialog) => dialog.accept());
    await (await openSettings(late)).getByRole("button", { name: "Quitter la table" }).click();
    await expect(host.getByText(`En attente de la prochaine manche · ${guestName("ChloeEntree")}`, { exact: true })).toBeVisible();

    await variant(host, "Pose infinie").click();
    await expect(variant(guest, "Pose infinie")).toHaveAttribute("data-active", "true");
    await expect(badge(guest, "Pose infinie")).toHaveCount(0);
    await expect(badge(host, "6 cartes")).toHaveText("1");
    await host.getByRole("button", { name: "Manche suivante" }).click();
    await Promise.all([host, guest, newcomer].map((page) =>
      expect(page.locator(".game-table").getByRole("progressbar", { name: "Manche suivante dans" })).toHaveAttribute("aria-valuenow", "3")));
    await expect(newcomer.getByRole("region", { name: "Distribution des cartes" })).toBeVisible({ timeout: 8000 });
    await expect(waiting(newcomer)).toHaveCount(0);
    await hub(late).getByRole("button", { name: `Aperçu du Hub de ${guestName("AliceEntree")}` }).click();
    const latePreview = late.getByRole("dialog", { name: `Hub de ${guestName("AliceEntree")}` });
    await expect(latePreview.getByRole("group", { name: "Variantes" }).locator("[data-active=true]"))
      .toHaveText("Pose infinie, activée");
    await latePreview.getByRole("button", { name: "Rejoindre" }).click();
    await expect(waiting(late)).toBeVisible();
    late.once("dialog", (dialog) => dialog.accept());
    await late.locator(".spectator-banner").getByRole("button", { name: "Quitter", exact: true }).click();
    await expect(join(late)).toBeEnabled();
    await join(late).click();
    await expect(late.locator(".spectator-banner").getByRole("button", { name: "Quitter", exact: true })).toBeVisible();
    await expectScreenFits(late);
    await expect(newcomer.getByRole("region", { name: "Mémorisation" })).toHaveText("Mémorisation", { timeout: 9_000 });
    await expect(newcomer.locator(".playing-card.face-down")).toHaveCount(12);
    await expect(newcomer.locator(".position-bottom .playing-card.face-down")).toHaveCount(4);
    await newcomer.getByRole("button", { name: "Carte 1 face cachée", exact: true }).click();
    await expect(newcomer.locator(".position-bottom .playing-card.face-up")).toHaveCount(1);
    for (const observer of [host, guest, late]) {
      await expect(observer.getByRole("img", { name: "Carte 1 consultée, face cachée" })).toBeVisible();
      await expect(observer.locator(".playing-card.face-down[data-card-position='0'][data-memorized]")).toHaveCount(1);
      await expect(observer.locator(".playing-card[data-memorized]")).toHaveCSS("background-color", "rgb(242, 206, 103)");
      await expect(observer.locator(".playing-card.face-up")).toHaveCount(0);
    }
    await expect(newcomer.locator(".position-bottom [data-memorized]")).toHaveCount(0);
    await expect(late.locator("button.playing-card")).toHaveCount(0);
    await late.screenshot({ path: testInfo.outputPath("memorisation-en-spectateur-paysage.png") });
    await newcomer.locator(".position-bottom button.playing-card.face-up").click();
    for (const observer of [host, guest, late]) {
      await expect(observer.locator(".playing-card[data-memorized]")).toHaveCount(0);
    }
    await late.screenshot({ path: testInfo.outputPath("memorisation-carte-refermee.png") });
    const center = (await newcomer.locator(".table-center").boundingBox())!;
    const own = (await newcomer.locator(".position-bottom").boundingBox())!;
    for (const seat of [".position-left", ".position-right"]) {
      const opponent = (await newcomer.locator(seat).boundingBox())!;
      expect(opponent.y + opponent.height).toBeLessThan(center.y);
      const card = (await newcomer.locator(`${seat} .playing-card`).first().boundingBox())!;
      expect(card.width).toBeGreaterThan(card.height * 0.65);
    }
    expect(center.y + center.height).toBeLessThan(own.y);
    await newcomer.screenshot({ path: testInfo.outputPath("03-premiere-main-portrait.png") });
    await newcomer.setViewportSize({ width: 844, height: 390 });
    await newcomer.screenshot({ path: testInfo.outputPath("04-premiere-main-paysage.png") });
    await newcomer.setViewportSize({ width: 390, height: 844 });

    await playTurn(host, true, late);
    await expect(late.locator(".playing-card[data-memorized]")).toHaveCount(0);
    const dutch = newcomer.getByRole("alert").filter({ hasText: "Dutch !" });
    await expect(dutch).toBeInViewport({ ratio: 1 });
    await expect(newcomer.locator(".table-center")).toHaveCSS("z-index", "13");
    const [bannerBox, pilesBox] = await Promise.all([dutch.boundingBox(), newcomer.locator(".table-piles").boundingBox()]);
    expect(bannerBox!.y + bannerBox!.height).toBeLessThan(pilesBox!.y);
    await newcomer.screenshot({ path: testInfo.outputPath("dutch-trois-joueurs-portrait.png"), animations: "disabled" });
    await playTurn(guest);
    await playTurn(newcomer);
    await expect(newcomer.getByRole("heading", { name: "Fin de la partie" })).toBeVisible();
    const newScore = newcomer.getByRole("table", { name: "Classement cumulé" }).getByRole("row", { name: new RegExp(`${guestName("ChloeEntree")}`) });
    await expect(newScore.locator(".result-total")).toHaveText("72");
    await expect(newScore.locator(".ranking-round-score")).toHaveText("+26");
    await expect(newcomer.getByRole("region", { name: `Main de ${guestName("DanaEntree")}` })).toHaveCount(0);
    await newcomer.screenshot({ path: testInfo.outputPath("05-score-herite-portrait.png") });
    await expect(late.getByRole("heading", { name: "Fin de la partie" })).toBeVisible();
    await expect(late.locator(".variant-proposal-count")).toHaveCount(0);
    await expect(ranking(late).getByRole("row")).toHaveText(await ranking(newcomer).getByRole("row").allTextContents());
    late.once("dialog", (dialog) => dialog.accept());
    await (await openSettings(late)).getByRole("button", { name: "Quitter la table" }).click();
    await expect(hub(late).getByText(/Terminée$/)).toBeVisible();
    await expect(join(late)).toBeDisabled();
  } finally {
    await Promise.all([guest.close(), newcomer.close(), late.close()]);
  }
});
