import { expect, test, type Locator, type Page } from "@playwright/test";
import { drawDeck, drawnCard, expectScreenFits, openSettings } from "./tableFlow";

const coach = (page: Page) => page.getByRole("region", { name: "Consigne du didacticiel" });
const own = (page: Page, position: number) => page.locator(`.position-bottom [data-card-position="${position}"]`);
const recipient = (page: Page) => page.locator('[data-hand-player="nora"]');
const advanceDemo = (page: Page) => page.getByRole("button", { name: "Action suivante" });
const tryButton = (page: Page) => page.getByRole("button", { name: "Essayer", exact: true });

test("l’entraînement libre du didacticiel affiche le nouveau Standard", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await (await openSettings(page)).getByRole("button", { name: "Apprendre à jouer" }).click();
  const practice = page.getByRole("button", { name: /Partie libre contre les bots/ });
  await expect(practice.locator(".bot-difficulty-badge")).toHaveText("Bot standard");
  await expect(practice.locator(".bot-difficulty-badge")).toHaveCSS("background-color", "rgb(234, 181, 45)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await practice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("didacticiel-niveau-standard.png") });
  await practice.click();
  await expect(page.getByRole("region", { name: "Mémorisation", exact: true })).toBeVisible();
});

async function tryGesture(page: Page) {
  while (await advanceDemo(page).isVisible()) await advanceDemo(page).click({ timeout: 7_000 });
  await tryButton(page).click();
  await expect(page.locator(".game-table")).not.toHaveClass(/is-dealing/);
}

async function activatePower(page: Page, rank: string) {
  await drawDeck(page).click();
  await expect(drawnCard(page)).toHaveAccessibleName(new RegExp(`Carte tirée, ${rank}`));
  await page.getByRole("button", { name: /^Défausse/ }).click();
}

async function drag(page: Page, source: Locator, target: Locator) {
  await expect(source).toBeVisible();
  await source.evaluate(async (element) => {
    const finite = element.getAnimations().filter((animation) => animation.effect?.getTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => {})));
  });
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
}

test("ouvrir le parcours depuis les paramètres et avancer automatiquement après les quatre gestes de pose", async ({ page }, testInfo) => {
  test.setTimeout(160_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "Apprendre à jouer" }).click();
  const menu = page.getByRole("heading", { name: "Didacticiel", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("text-align", "center");
  await expect(page.getByRole("button", { name: "Parcours complet" })).toHaveCount(0);
  await expect(page.getByText("Variantes de l’entraînement", { exact: true })).toHaveCount(0);
  await expect(page.locator(".tutorial-group h2")).toHaveText(["Jeu de base", "Les actions", "Les variantes"]);
  await expect(page.locator(".tutorial-group .tutorial-chapters strong")).toHaveText([
    "Mémoriser ses cartes", "Piocher, remplacer ou défausser", "Réagir à la défausse",
    "8 et 9 · Regarder une carte", "10 et Valet · Échanger des cartes", "Annoncer Dutch et lire le résultat",
    "+1 / −1", "Pose infinie", "6 cartes", "Joker+",
  ]);
  await page.screenshot({ path: testInfo.outputPath("choix-des-exercices-mobile.png"), fullPage: true });
  await page.getByRole("button", { name: /^Mémoriser ses cartes/ }).click();
  const initialCoachHeight = (await coach(page).boundingBox())!.height;
  await expect(coach(page)).toContainText("Découvrir ta main");
  await expect(coach(page)).toContainText("Le but est de finir la partie");
  await expect(page.locator('[data-card-animation="deal"]').first()).toBeAttached();
  await expect(page.locator(".tutorial-demo-finger")).toBeVisible();
  await expect(page.locator(".game-table")).toHaveAttribute("inert", "");
  await expectScreenFits(page);
  await tryGesture(page);
  await coach(page).getByRole("button", { name: "Indice" }).click();
  await expect(own(page, 0)).toHaveAttribute("data-tutorial-target", "true");
  await own(page, 0).click();
  await own(page, 1).click();
  await expect(coach(page)).toContainText("cacher");
  await own(page, 0).click();
  await own(page, 0).click();
  await own(page, 0).click();
  await own(page, 1).click();
  await expect(coach(page)).toContainText("Remplacer en glissant");
  expect((await coach(page).boundingBox())!.height).toBe(initialCoachHeight);
  await expect(tryButton(page)).toHaveCount(0);
  await expect(advanceDemo(page)).toBeDisabled();
  await expect(advanceDemo(page)).toHaveCSS("box-shadow", "none");
  await expect(advanceDemo(page)).toBeEnabled();
  await expect(advanceDemo(page)).not.toHaveCSS("box-shadow", "none");
  const [arrowBox, cardBox] = await Promise.all([advanceDemo(page).boundingBox(), own(page, 3).boundingBox()]);
  expect(arrowBox!.x).toBeGreaterThan(cardBox!.x + cardBox!.width);
  expect(arrowBox!.y).toBeGreaterThanOrEqual(cardBox!.y - 12);
  await expect(coach(page)).toContainText("L’As apparaît face visible à côté de ta main");
  await expect(page.locator(".position-bottom .drawn-card")).toHaveAttribute("data-animated", "true");
  await expect(page.locator(".discard-slot")).toHaveText("Vide");
  await advanceDemo(page).click();
  await expectScreenFits(page);
  await expect(page.locator(".tutorial-demo-card")).toBeVisible();
  await expect(page.locator(".tutorial-demo-card .drawn-card-front")).toContainText("A");
  await expect(page.locator(".tutorial-demo-card")).not.toHaveAttribute("data-animated", "true");
  await page.locator(".tutorial-demo-card, .tutorial-demo-finger").evaluateAll((elements) => {
    for (const element of elements) {
      for (const animation of element.getAnimations()) {
        animation.pause();
        animation.currentTime = 750;
      }
    }
  });
  await page.screenshot({ path: testInfo.outputPath("demonstration-doigt-glisser.png") });
  await tryGesture(page);
  await drawDeck(page).click();
  await coach(page).getByRole("button", { name: "Indice" }).click();
  await drawnCard(page).evaluate(async (element) => {
    const animations = element.getAnimations({ subtree: true }).filter(({ effect }) => effect?.getTiming().iterations !== Infinity);
    await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
  });
  await page.screenshot({ path: testInfo.outputPath("exercice-glisser-320.png") });
  await own(page, 0).click();
  await expect(coach(page)).toContainText("Essaie le geste");
  await expect(drawnCard(page)).toBeVisible();
  await drag(page, drawnCard(page), own(page, 2));
  await expect(page.getByRole("img", { name: "Défausse, 3 de trèfle" })).toBeVisible();

  await expect(coach(page)).toContainText("Remplacer en touchant");
  await tryGesture(page);
  await drawDeck(page).click();
  await own(page, 1).click();
  await expect(page.getByRole("img", { name: "Défausse, 5 de cœur" })).toBeVisible();
  await expect(coach(page)).toContainText("Défausser en glissant");
  await tryGesture(page);
  await drawDeck(page).click();
  await drag(page, drawnCard(page), page.locator(".discard-slot"));
  await expect(coach(page)).toContainText("Défausser en touchant");
  await tryGesture(page);
  await drawDeck(page).click();
  await page.getByRole("button", { name: /^Défausse/ }).click();
  await expect(coach(page)).toContainText("Trois appuis rapides");
  await tryGesture(page);
  await expect(page.getByRole("img", { name: "Défausse, 6 de pique" })).toBeVisible();
  await own(page, 2).click({ clickCount: 3 });
  await expect(page.locator(".position-bottom .player-cards .playing-card")).toHaveCount(5);
  await expect(coach(page)).toContainText("Glisser vers le centre");
  await tryGesture(page);
  await expect(page.getByRole("img", { name: "Défausse, 6 de pique" })).toBeVisible();
  await drag(page, own(page, 0), page.locator(".discard-slot"));
  await expect(coach(page)).toContainText("Reconnaître une erreur");
  await tryGesture(page);
  await expect(page.getByRole("img", { name: "Défausse, 6 de pique" })).toBeVisible();
  await expect(own(page, 0)).not.toHaveAttribute("aria-keyshortcuts", "R");
  await own(page, 0).click({ clickCount: 3 });
  await expect(coach(page)).toContainText("Une carte de pénalité s’ajoute");
  await expect(coach(page)).toContainText("8 · Regarder chez soi");
});

test("le 8 et le 9 montrent la pioche et laissent choisir toute carte autorisée", async ({ page }, testInfo) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/didacticiel/visions");
  const instructions = coach(page).getByRole("list");
  await expect(instructions).toHaveCSS("text-align", "left");
  await expect(instructions).toContainText("8 · Regarde une de tes cartes.");
  await expect(instructions).toContainText("9 · Regarde une carte adverse.");
  expect(await coach(page).evaluate((panel) => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
  await expect(advanceDemo(page)).toBeDisabled();
  await expect(page.locator(".position-bottom .drawn-card")).toHaveAttribute("data-animated", "true");
  await expect(advanceDemo(page)).toBeEnabled();
  await expect(page.locator(".position-bottom .drawn-card")).toBeVisible();
  await expect(own(page, 1)).toBeInViewport({ ratio: 1 });
  await expect(own(page, 3)).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".power-heading")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("didacticiel-8-apres-la-pioche.png") });
  await advanceDemo(page).click();
  await expect(advanceDemo(page)).toBeDisabled();
  await expect(page.locator(".position-bottom .drawn-card")).toBeVisible();
  await expect(page.locator(".power-heading")).toHaveText("Pouvoir du 8");
  await expect(advanceDemo(page)).toBeEnabled();
  await expect(page.locator("[data-look-card]")).toHaveCount(0);
  await tryGesture(page);
  await activatePower(page, "8");
  await expect(recipient(page).getByRole("button", { name: /Choisir la carte/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Choisir la carte 3 de Toi" }).click();
  await expect(own(page, 2)).toHaveAttribute("data-power-reveal", "true");
  await page.getByRole("button", { name: /^Retourner la carte 3 de Toi/ }).click();
  await expect(own(page, 2)).toHaveClass(/face-down/);

  await expect(coach(page)).toContainText("9 · Regarder chez un autre");
  await tryGesture(page);
  await activatePower(page, "9");
  await expect(page.getByRole("button", { name: "Choisir la carte 1 de Toi" })).toHaveCount(0);
  const milo = page.locator('[data-hand-player="milo"] [data-card-position="3"]');
  await page.getByRole("button", { name: "Choisir la carte 4 de Milo" }).click();
  await expect(milo).toHaveAttribute("data-power-reveal", "true");
  await page.getByRole("button", { name: /^Retourner la carte 4 de Milo/ }).click();
  await expect(milo).toHaveClass(/face-down/);
  await expect(coach(page)).toContainText("Passer un pouvoir");
});

test("choisir le Valet, le Joker+ et la partie libre directement depuis le menu", async ({ page }, testInfo) => {
  test.setTimeout(115_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/didacticiel");
  await page.getByRole("button", { name: /10 et Valet/ }).click();
  await expect(coach(page).getByRole("list")).toHaveCSS("text-align", "left");
  await tryGesture(page);
  await drawDeck(page).click();
  await expect(coach(page)).toContainText("Défausse le 10 pendant ton tour pour activer son pouvoir.");
  await page.getByRole("button", { name: /^Défausse/ }).click();
  await page.getByRole("button", { name: "Choisir la carte 2 de Toi" }).click();
  await page.getByRole("button", { name: "Choisir la carte 3 de Toi" }).click();
  await expect(coach(page)).toContainText("Valet · Confirmer l’échange");
  await tryGesture(page);
  await activatePower(page, "Valet");
  await page.getByRole("button", { name: "Choisir la carte 3 de Milo" }).click();
  await recipient(page).getByRole("button", { name: "Choisir la carte 4 de Nora" }).click();
  const swap = page.getByRole("button", { name: "Échanger les cartes" });
  await expect(swap).toBeVisible();
  await expect(page.locator("[data-power-reveal]")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("valet-tutoriel-mobile.png") });
  await swap.click();
  await expect(coach(page)).toContainText("Valet · Annuler l’échange");
  await tryGesture(page);
  await activatePower(page, "Valet");
  await page.getByRole("button", { name: "Choisir la carte 1 de Toi" }).click();
  await recipient(page).getByRole("button", { name: "Choisir la carte 1 de Nora" }).click();
  await page.getByRole("button", { name: "Annuler l’échange", exact: true }).click();
  await expect(coach(page)).toContainText("Annoncer pendant ton tour");

  await page.getByRole("button", { name: "Choisir un exercice" }).click();
  await page.getByRole("button", { name: /Joker\+/ }).click();
  await tryGesture(page);
  await activatePower(page, "Joker");
  await drag(page, page.getByRole("button", { name: "Carte de la pioche à donner" }).locator(".deck-slot"),
    recipient(page).locator(".player-cards"));
  await expect(recipient(page).locator(".playing-card")).toHaveCount(5);
  await expect(page.getByRole("heading", { name: "Exercices terminés" })).toBeVisible();
  const recap = page.getByRole("region", { name: "Récapitulatif des exercices" });
  await expect(recap).toContainText("Nora reçoit une carte face cachée");
  await expect(recap).toBeVisible();
  await page.clock.install();
  await page.getByRole("button", { name: "Jouer une partie libre" }).click();
  await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible();
  await expect(page.locator(".table-player")).toHaveCount(3);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Émojis de la table" })).toHaveCount(0);
  await page.clock.fastForward(65_000);
  await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible();
  await page.getByRole("button", { name: "Quitter l’entraînement" }).click();
  await expect(page.getByRole("heading", { name: "Didacticiel" })).toBeVisible();
});

test("Dutch guidé laisse répéter le geste et calcule le score après les derniers tours des bots", async ({ page }, testInfo) => {
  test.setTimeout(140_000);
  await page.setViewportSize({ width: 740, height: 360 });
  await page.clock.install();
  await page.goto("/didacticiel/dutch");
  await expectScreenFits(page);
  await tryGesture(page);
  const announce = page.getByRole("button", { name: "Annoncer Dutch en fin de tour" });
  const toss = page.getByRole("button", { name: /^Défausse/ });
  await drawDeck(page).click();
  await announce.click();
  await toss.click();
  await expect(coach(page)).toContainText("Dutch est annoncé. Les autres joueurs ont chacun un dernier tour.");
  await page.clock.runFor(2_900);
  await expect(coach(page)).toContainText("Repérer l’icône");
  await expectScreenFits(page);
  await tryGesture(page);
  await drawDeck(page).click();
  await toss.click();
  await page.clock.runFor(900);
  await announce.click();
  await page.clock.runFor(3_450);
  await expect(coach(page)).toContainText("Tester Dutch en fin de manche");

  async function playDutchResult() {
    await tryGesture(page);
    await drawDeck(page).click();
    await toss.click();
    await page.clock.runFor(10_000);
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(announce).toBeVisible();
    await announce.press("Enter");
    await page.clock.runFor(8_000);
    await expect(coach(page)).toContainText("Milo a posé un 3");
    await page.clock.runFor(10_000);
    await own(page, 3).press("Enter");
    await page.clock.runFor(3_200);
  }

  await playDutchResult();
  const score = page.getByRole("region", { name: "Résultat de la manche d’entraînement" });
  await expect(score.getByRole("listitem")).toHaveText(["Toi 3 points", "Nora 26 points", "Milo 23 points"]);
  await page.screenshot({ path: testInfo.outputPath("dutch-score-didacticiel.png"), fullPage: true });
  await page.clock.runFor(5_500);
  await expect(coach(page)).toContainText("Voir la pénalité d’un Dutch à égalité");
  await playDutchResult();
  await expect(score.getByRole("listitem")).toHaveText(["Toi 13 points", "Nora 3 points", "Milo 23 points"]);
  await expect(page.getByText(/Ton Dutch échoue/)).toBeVisible();
  await page.clock.runFor(5_500);
  await expect(coach(page)).toContainText("+1/−1 · Le rang voisin");
});

test("l’accueil mémorise la progression et la croix, tandis que les paramètres gardent l’accès", async ({ page }, testInfo) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  const shortcut = page.getByRole("button", { name: /^Didacticiel/ });
  await expect(shortcut).toContainText("0/10");
  expect((await shortcut.boundingBox())!.y).toBeLessThan((await page.getByRole("button", { name: "Créer un Hub" }).boundingBox())!.y);
  await shortcut.click();
  await page.getByRole("button", { name: /^Mémoriser ses cartes/ }).click();
  await tryGesture(page);
  for (const position of [0, 1, 0, 0, 0, 1]) await own(page, position).click();
  await expect(coach(page)).toContainText("Remplacer en glissant");
  await page.getByRole("button", { name: "Choisir un exercice" }).click();
  await expect(page.getByRole("button", { name: /^Mémoriser ses cartes/ }).getByRole("img", { name: "Chapitre terminé" })).toBeVisible();
  await page.getByRole("link", { name: "Accueil" }).click();
  await page.reload();
  await expect(shortcut).toContainText("1/10");
  await page.screenshot({ path: testInfo.outputPath("accueil-progression-didacticiel.png") });
  await page.getByRole("button", { name: "Masquer le didacticiel sur l’accueil" }).click();
  await page.reload();
  await expect(shortcut).toHaveCount(0);
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "Apprendre à jouer" }).click();
  await expect(page.getByRole("heading", { name: "Didacticiel" })).toBeVisible();

  await page.evaluate(() => {
    localStorage.removeItem("ficodutch-tutorial-hidden");
    localStorage.setItem("ficodutch-tutorial-progress", JSON.stringify(["memorisation", "poser", "reactions", "visions", "echanges", "joker", "variantes", "dutch"]));
  });
  await page.goto("/");
  await expect(shortcut).toContainText("9/10");
  await shortcut.click();
  await page.getByRole("button", { name: /^6 cartes/ }).click();
  await tryGesture(page);
  await expect(page.locator(".position-bottom .playing-card")).toHaveCount(6);
  for (const position of [0, 1, 2, 0, 0, 0, 1, 2]) await own(page, position).click();
  await expect(coach(page)).toContainText("Donner une carte");
  await page.goto("/");
  await expect(shortcut).toHaveCount(0);
  await expect((await openSettings(page)).getByRole("button", { name: "Apprendre à jouer" })).toBeEnabled();
});
