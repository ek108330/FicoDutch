import { expect, test } from "@playwright/test";
import { guestName, guestIdentity, closeSettings, discardDrawn, discard, drawDeck, drawnCard, fixDeckOrder, openLobby, openManagement,
  openSettings, openTwoPlayerHub, expectLocalTurn } from "./tableFlow";

test("les tuiles ouvrent le profil invité et la commande de gestion reste réservée à l’hôte", async ({ page: host, browser, baseURL }, testInfo) => {
  await host.setViewportSize({ width: 390, height: 780 });
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  try {
    const start = await openTwoPlayerHub(host, guest, "AliceSalon", "BobSalon");
    await expect(host.getByRole("button", { name: "Gérer la table" })).toHaveCount(0);
    await expect((await openSettings(guest)).getByRole("button", { name: "Gérer la table" })).toHaveCount(0);
    await closeSettings(guest);
    const roster = host.getByRole("list", { name: "Joueurs présents" });
    const tile = roster.getByRole("listitem").filter({ hasText: guestName("BobSalon") });
    const manage = tile.getByRole("button", { name: `Gérer ${guestName("BobSalon")}` });
    const dialog = host.getByRole("dialog", { name: guestName("BobSalon") });
    const guestRoster = guest.getByRole("list", { name: "Joueurs présents" });
    await expect(guestRoster.getByRole("button", { name: /^Gérer / })).toHaveCount(0);
    await guestRoster.getByRole("listitem").filter({ hasText: guestName("BobSalon") }).click();
    await expect(guest.getByRole("dialog")).toHaveCount(0);
    const hostTile = guestRoster.getByRole("listitem").filter({ hasText: guestName("AliceSalon") });
    if (browser.browserType().name() === "chromium") {
      const bounds = (await hostTile.boundingBox())!;
      const input = await guest.context().newCDPSession(guest);
      await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bounds.x + 2, y: bounds.y + 12 }] });
      await expect(hostTile).toHaveCSS("filter", "brightness(1.09)");
      await expect(hostTile).toHaveCSS("transform", "none");
      expect(await hostTile.boundingBox()).toEqual(bounds);
      await guest.screenshot({ path: testInfo.outputPath("tuile-joueur-appui-tactile.png") });
      await input.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await expect(hostTile).toHaveCSS("filter", "none");
      await input.detach();
    }
    await hostTile.tap({ position: { x: 2, y: 12 } });
    await expect(guest.getByRole("dialog", { name: guestName("AliceSalon") })).toContainText("Invité · Connecté");
    await guest.screenshot({ path: testInfo.outputPath("profil-invite-depuis-le-hub.png") });
    await guest.getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(host.getByText(/Salle d[’\x27]attente/)).toHaveCount(0);
    await expect(host.getByText(/\d+\/\d+ joueurs/)).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await tile.click({ position: { x: 2, y: 12 } });
    await expect(dialog).toContainText("Invité · Connecté");
    await expect(dialog.getByRole("button", { name: "Éjecter du Hub" })).toHaveCount(0);
    await host.keyboard.press("Escape");
    await manage.click();
    await expect(dialog).toBeVisible();
    await host.screenshot({ path: testInfo.outputPath("hub-ejecter-joueur.png") });
    await host.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(manage).toBeFocused();
    await manage.click();
    await dialog.getByRole("button", { name: "Éjecter du Hub" }).click();
    await expect(guest.getByRole("status").filter({ hasText: "L’hôte t’a retiré de la table." })).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(roster.getByRole("listitem")).toHaveCount(1);
    await host.getByRole("button", { name: "Annuler", exact: true }).click();
    await expect(guest.getByText(`Hub de ${guestName("AliceSalon")}`, { exact: true })).toHaveCount(0);
  } finally {
    await guest.close();
  }
});

test("le retrait conserve les cartes et l’interruption confirmée ferme la table", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  test.setTimeout(75_000);
  await fixDeckOrder(host);
  await host.setViewportSize({ width: 390, height: 844 });
  const guest = await browser.newPage({ baseURL });
  const removed = await browser.newPage({ baseURL });
  try {
    const start = await openTwoPlayerHub(host, guest, "AliceGestion", "BobGestion");
    await openLobby(removed, "ChloeGestion");
    await removed.locator(".hub-item").filter({ hasText: `Hub de ${guestName("AliceGestion")}` })
      .getByRole("button", { name: "Rejoindre", exact: true }).click();
    await expect(removed.getByRole("list", { name: "Joueurs présents" })).toBeVisible();
    await expect(host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(3);
    await start.click();
    await expectLocalTurn(removed, 18_000);
    await drawDeck(removed).click();
    await expect(drawnCard(removed)).toHaveAccessibleName("Carte tirée, As de pique");
    await expect(guest.getByRole("button", { name: "Gérer la table" })).toHaveCount(0);

    let dialog = await openManagement(host);
    await expect(dialog).toHaveCSS("background-color", "rgba(35, 93, 67, 0.96)");
    await expect(dialog.getByRole("button", { name: "Interrompre la partie" })).toHaveCount(0);
    await host.screenshot({ path: testInfo.outputPath("00-gestion-parametres-hote.png") });
    await dialog.getByRole("button", { name: `Retirer ${guestName("ChloeGestion")}` }).click();
    await expect(dialog.getByRole("heading", { name: `Retirer ${guestName("ChloeGestion")} ?` })).toBeVisible();
    await host.screenshot({ path: testInfo.outputPath("01-confirmation-retrait-portrait.png") });
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await expectLocalTurn(removed);
    await expect(drawnCard(removed)).toHaveAccessibleName("Carte tirée, As de pique");

    dialog = await openManagement(host);
    await dialog.getByRole("button", { name: `Retirer ${guestName("ChloeGestion")}` }).click();
    await dialog.getByRole("button", { name: "Confirmer le retrait" }).click();
    await expect(removed.getByText("L’hôte t’a retiré de la table.", { exact: true })).toBeVisible();
    await expect(removed.locator(".hub-list")).toBeVisible();
    expect(await removed.locator(".hub-list").evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
    await removed.screenshot({ path: testInfo.outputPath("02-joueuse-retiree.png") });
    await removed.reload();
    await expect(guestIdentity(removed)).toBeVisible();
    await expectLocalTurn(host);
    await expect(discard(host)).toHaveAccessibleName("Défausse, As de pique");
    const formerHand = host.locator(".table-player").filter({ hasText: `${guestName("ChloeGestion")}` });
    await expect(formerHand.locator(".playing-card.face-down")).toHaveCount(4);
    await host.screenshot({ path: testInfo.outputPath("03-main-conservee-portrait.png") });

    await drawDeck(host).click();
    await host.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(host);
    await expectLocalTurn(guest);
    await drawDeck(guest).click();
    await discardDrawn(guest);
    await expect(host.getByRole("region", { name: `Main de ${guestName("ChloeGestion")}` })).toBeVisible();
    await host.getByRole("button", { name: "Manche suivante" }).click();
    await expect(host.locator('.game-table[data-player-count="2"]')).toBeVisible({ timeout: 9_000 });
    await expect(formerHand).toHaveCount(0);

    await host.setViewportSize({ width: 844, height: 390 });
    dialog = await openSettings(host);
    await dialog.getByRole("button", { name: "Terminer la partie", exact: true }).click();
    await expect(host.getByRole("heading", { name: "Terminer la partie ?" })).toBeVisible();
    await host.screenshot({ path: testInfo.outputPath("04-confirmation-interruption-paysage.png") });
    await host.getByRole("button", { name: "Annuler", exact: true }).click();
    await expect(guest.locator(".game-table")).toBeVisible();
    await dialog.getByRole("button", { name: "Terminer la partie", exact: true }).click();
    await host.getByRole("button", { name: "Confirmer la fin de la partie" }).click();
    for (const page of [host, guest]) {
      await expect(page.getByText("L’hôte a interrompu la partie.", { exact: true })).toBeVisible();
    }
    await expect(removed.getByText(`Hub de ${guestName("AliceGestion")}`, { exact: true })).toHaveCount(0);
    await guest.screenshot({ path: testInfo.outputPath("05-partie-interrompue.png") });
  } finally {
    await Promise.all([guest.close(), removed.close()]);
  }
});
