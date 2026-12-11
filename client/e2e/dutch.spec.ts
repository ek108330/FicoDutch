import { guestName } from "./tableFlow";
import { expect, test, type Page } from "@playwright/test";
import { activeTurn, discard, discardDrawn, drawDeck, drawnCard, expectTableFits, fixDeckOrder, openTwoPlayerHub,
  expectLocalTurn, expectClockFromTop } from "./tableFlow";

const announce = (page: Page) => page.getByRole("button", { name: "Annoncer Dutch en fin de tour" });

test("annonce Dutch, protection du Valet et scores", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(50_000);
  await host.setViewportSize({ width: 390, height: 844 });
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL });
  try {
    const start = await openTwoPlayerHub(host, guest, "AliceDutch", "BobDutch");
    await start.click();
    await expectLocalTurn(guest, 24_000);
    await drawDeck(guest).click();
    await expect(drawnCard(guest)).toHaveAccessibleName("Carte tirée, 5 de pique");
    const opponentDraw = host.locator(".position-top").getByRole("img", { name: `Carte tirée par ${guestName("BobDutch")}, face cachée` });
    await expect(opponentDraw).toBeVisible();
    await expect(opponentDraw.locator(".card-face")).toHaveCount(0);
    await announce(guest).click();
    await expect(announce(guest)).toHaveAttribute("aria-pressed", "true");
    await expect(host.getByRole("img", { name: `${guestName("BobDutch")} a annoncé Dutch` })).toHaveCount(0);
    for (const page of [host, guest]) await expect(page.locator("[data-dutch-protected]")).toHaveCount(0);
    await expect(guest.getByText("Dernier tour", { exact: true })).toHaveCount(0);
    await expectTableFits(guest);
    await guest.screenshot({ path: testInfo.outputPath("01-annonce-preparee.png") });
    await discardDrawn(guest);
    await expect(opponentDraw).toHaveCount(0);

    const banner = host.getByRole("alert").filter({ hasText: "Dutch !" });
    await expect(drawDeck(host)).toBeDisabled();
    await expect(discard(host)).toHaveAccessibleName("Défausse, 5 de pique");
    const [notice, pile] = await Promise.all([banner.boundingBox(), discard(host).boundingBox()]);
    expect(notice!.y + notice!.height).toBeLessThan(pile!.y);
    await host.screenshot({ path: testInfo.outputPath("annonce-dutch-defausse-visible.png"), animations: "disabled" });
    for (const [page, fontSize] of [[host, "17.28px"], [guest, "19.44px"]] as const) {
      await expect(page.getByRole("alert").filter({ hasText: "Dutch !" })).toHaveText(`Dutch !${guestName("BobDutch")}`);
      await expect(page.locator(".player-name").getByRole("img", { name: `${guestName("BobDutch")} a annoncé Dutch` })).toBeVisible();
      const lastTurn = page.getByRole("region", { name: "Tour de jeu" }).getByText("Dernier tour", { exact: true });
      await expect(lastTurn).toBeInViewport({ ratio: 1 });
      await expect(lastTurn).toHaveCSS("font-size", fontSize);
      const [label, piles] = await Promise.all([lastTurn.boundingBox(), page.locator(".table-piles").boundingBox()]);
      expect(label!.y + label!.height).toBeLessThan(piles!.y);
      expect(label!.x + label!.width / 2).toBeCloseTo(piles!.x + piles!.width / 2, 0);
      await expect(announce(page)).toHaveCount(0);
    }
    for (const [page, protectedSeat, otherSeat] of [[host, "top", "bottom"], [guest, "bottom", "top"]] as const) {
      await expect(page.locator(`.position-${protectedSeat} [data-dutch-protected] .playing-card`)).toHaveCount(4);
      await expect(page.locator(`.position-${protectedSeat} .playing-card`).first()).toHaveCSS("filter", "grayscale(0.5) brightness(0.96)");
      await expect(page.locator(`.position-${otherSeat} .playing-card`).first()).toHaveCSS("filter", "none");
    }
    await expectLocalTurn(host);
    await expect(drawDeck(guest)).toBeDisabled();
    await expect(guest.locator(".position-bottom [data-reactable]")).toHaveCount(4);

    await host.setViewportSize({ width: 390, height: 844 });
    await expectTableFits(host);
    await host.screenshot({ path: testInfo.outputPath("02-dernier-tour-portrait.png") });
    await drawDeck(host).click();
    await host.getByRole("button", { name: "Remplacer la carte 2", exact: true }).click();
    await expect(host.getByRole("heading", { name: "Pouvoir du Valet" })).toBeVisible();
    await expect(discard(host)).toHaveAccessibleName("Défausse, Valet de pique");
    const warning = (page: Page) => page.getByText("La protection Dutch empêche l’échange.", { exact: true });
    await expect(warning(host)).toHaveCount(0);
    await host.getByRole("button", { name: `Choisir la carte 1 de ${guestName("BobDutch")}` }).click();
    await expect(host.getByText("Choisis la deuxième carte.", { exact: true })).toBeVisible();
    await expect(warning(host)).toBeVisible();
    await expect(warning(guest)).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Échanger les cartes" })).toHaveCount(0);
    await host.screenshot({ path: testInfo.outputPath("avertissement-valet-premiere-carte.png") });
    await host.getByRole("button", { name: `Choisir la carte 1 de ${guestName("AliceDutch")}` }).click();
    await expect(host.locator(".position-top .face-up")).toHaveAttribute("aria-label", "Carte 1 Dame de pique");
    await expect(host.getByRole("button", { name: "Échanger les cartes" })).toBeDisabled();
    await expect(host.getByRole("button", { name: "Échanger les cartes" })).toHaveCSS("color", "rgb(84, 69, 43)");
    await expect(host.getByRole("button", { name: "Annuler l’échange" })).toHaveCSS("color", "rgb(36, 25, 12)");
    await expect(warning(host)).toHaveCSS("color", "rgb(36, 25, 12)");
    await expect(warning(host)).toBeVisible();
    await expect(host.locator(".position-top .face-up")).toHaveCSS("filter", "grayscale(0.5) brightness(0.96)");
    await expect(guest.locator(".player-cards .face-up")).toHaveCount(0);
    await expectTableFits(host);
    await host.screenshot({ path: testInfo.outputPath("03-protection-valet.png"), animations: "disabled" });
    await host.locator(".power-controls").getByRole("button", { name: "Annuler l’échange" }).click();

    for (const page of [host, guest]) {
      await expect(page.getByRole("heading", { name: "Manche 1", exact: true })).toBeVisible();
      await expect(page.locator("[data-dutch-protected]")).toHaveCount(0);
      await expect(page.getByRole("region", { name: `Main de ${guestName("AliceDutch")}` }).getByRole("img", { name: "Manche remportée" })).toBeVisible();
      await expect(page.getByRole("region", { name: `Main de ${guestName("BobDutch")}` }).getByRole("img", { name: "Annonce Dutch, pénalité de 10 points" })).toBeVisible();
      await expect(page.getByRole("region", { name: `Main de ${guestName("AliceDutch")}` }).locator(".result-points")).toHaveText("20");
      await expect(page.getByRole("region", { name: `Main de ${guestName("BobDutch")}` }).getByText("36 +10", { exact: true })).toBeVisible();
    }
    await guest.setViewportSize({ width: 844, height: 390 });
    await guest.screenshot({ path: testInfo.outputPath("04-resultats-dutch-paysage.png"), fullPage: true });
  } finally {
    await guest.close();
  }
});

test("glisser la carte, annoncer Dutch et réagir après le dernier tour", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(45_000);
  await fixDeckOrder(host);
  await host.setViewportSize({ width: 390, height: 844 });
  await host.addInitScript(() => {
    localStorage.setItem("ficodutch-game-sound", "on");
    const startTone = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      const data = document.documentElement.dataset;
      if (this.type === "sawtooth") data.dutchNotes = String(Number(data.dutchNotes ?? 0) + 1);
      return startTone.call(this, when);
    };
  });
  const guest = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    const start = await openTwoPlayerHub(host, guest, "AliceGeste", "BobGeste");
    await host.getByRole("button", { name: "+1 / -1", exact: true }).click();
    await expect(guest.getByRole("button", { name: "+1 / -1", exact: true })).toHaveAttribute("aria-pressed", "true");
    await start.click();
    await expectLocalTurn(guest, 24_000);
    await drawDeck(guest).click();
    const cdp = await guest.context().newCDPSession(guest);
    try {
      const card = drawnCard(guest);
      await card.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
      const from = (await card.boundingBox())!;
      const to = (await guest.locator(".discard-slot").boundingBox())!;
      const origin = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
      const target = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [origin] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 35, y: 150 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(card).toBeVisible();
      await expect(discard(guest)).toHaveAccessibleName("Défausse vide");
      await card.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
      const dutch = guest.locator(".position-bottom .player-name").getByRole("button", { name: "Annoncer Dutch en fin de tour" });
      await dutch.tap();
      await expect(dutch).toHaveAttribute("aria-pressed", "true");
      await expect(guest.getByRole("button", { name: "Défausser la carte tirée" })).toHaveCount(0);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [origin] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [target] });
      await expect(guest.locator(".discard-slot")).toHaveAttribute("data-drop-target", "true");
      await guest.screenshot({ path: testInfo.outputPath("01-glisser-vers-defausse.png") });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
      await cdp.detach();
    }
    const announced = host.getByRole("img", { name: `${guestName("BobGeste")} a annoncé Dutch` });
    await expect(announced).toBeVisible();
    await expect(announced).toHaveCSS("animation-name", "dutch-announcement");
    await expect(host.locator("html")).toHaveAttribute("data-dutch-notes", "3");
    const banner = host.getByRole("alert").filter({ hasText: "Dutch !" });
    await expect(banner).toHaveText(`Dutch !${guestName("BobGeste")}`);
    await expect(banner.locator("svg")).toHaveCSS("animation-name", "dutch-megaphone");
    await banner.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    await host.screenshot({ path: testInfo.outputPath("02-annonce-dutch.png") });
    await expectLocalTurn(host);
    await drawDeck(host).click();
    const drawn = drawnCard(host);
    await drawn.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    const from = (await drawn.boundingBox())!;
    const to = (await host.getByRole("button", { name: "Remplacer la carte 4", exact: true }).boundingBox())!;
    await host.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await host.mouse.down();
    await host.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await expect(host.getByRole("button", { name: "Remplacer la carte 4", exact: true })).toHaveAttribute("data-drop-target", "true");
    await host.mouse.up();
    await expect(activeTurn(guest)).toHaveText("Dernières réactions");
    await expect(banner).toHaveCount(0);
    await expect(guest.getByRole("progressbar", { name: "Temps pour réagir" })).toHaveAttribute("aria-valuemax", "3");
    await expectClockFromTop(guest.getByRole("progressbar", { name: "Temps pour réagir" }));
    await expect(discard(guest)).toHaveAccessibleName("Défausse, 7 de pique");
    await expect(guest.locator(".position-bottom [data-dutch-protected] > .playing-card")).toHaveCount(4);
    await guest.locator('.position-bottom [data-hand-slot="3"]').click({ clickCount: 3 });
    await expect(discard(host)).toHaveAccessibleName("Défausse, 6 de pique");
    await expect(guest.locator(".position-bottom .playing-card")).toHaveCount(3);
    await guest.screenshot({ path: testInfo.outputPath("03-derniere-reaction.png") });
    await expect(guest.getByRole("region", { name: `Main de ${guestName("BobGeste")}` })).toContainText("30 +10");
  } finally {
    await guest.close();
  }
});
