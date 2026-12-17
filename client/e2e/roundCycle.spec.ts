import { guestName } from "./tableFlow";
import { expect, test, type Page } from "@playwright/test";
import { cueLevels, expectMusic, heardCues, heardTone, musicDuration, musicMix, observeAudio, observeVibration } from "./audioFlow";
import { chatLayout, closeSettings, discardDrawn, drawDeck, expectScreenFits, fixDeckOrder, openLobby, openManagement, openSettings,
  openTwoPlayerHub, expectLocalTurn, expectClockFromTop, resolveTableDeparture, showHubOptions } from "./tableFlow";

const next = (page: Page) => page.getByRole("button", { name: "Manche suivante" });
const resultTitle = (page: Page) => page.locator(".result-screen").getByRole("heading", { level: 1 });
const results = (page: Page) => page.getByRole("region", { name: "Détail de la manche" });
const hand = (page: Page, pseudo: string) => results(page).getByRole("region", { name: `Main de ${pseudo}` });
const ranking = (page: Page) => page.getByRole("table", { name: "Classement cumulé" });
const crowns = (page: Page) => page.getByRole("img", { name: "En tête du classement" });
const dealing = (page: Page) => page.getByRole("region", { name: "Distribution des cartes" });
const sixCards = (page: Page) => page.getByRole("button", { name: "6 cartes", exact: true });
const restartThreshold = (page: Page) => page.getByRole("slider", { name: "Seuil de fin" });
const chat = (page: Page) => page.getByRole("region", { name: "Chat du Hub" });
const botLevel = (page: Page, level: "facile" | "standard" | "expert" | "stratégiste" | "débutant") =>
  page.getByRole("button", { name: `Bot ${level}`, exact: true });
const optionsToggle = (page: Page) => page.getByRole("button", { name: "Options", exact: true });
const roundOptions = (page: Page) => page.getByRole("group", { name: "Options de la prochaine manche", exact: true });

async function sendMessage(page: Page, text: string) {
  await chat(page).getByRole("textbox", { name: "Message du Hub" }).fill(text);
  await chat(page).getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(chat(page).getByRole("log")).toContainText(text);
}

async function expectChatAboveScores(page: Page) {
  const panel = await page.locator(".result-chat").boundingBox();
  const tools = await page.locator(".result-tools").boundingBox();
  const details = await results(page).boundingBox();
  const { height } = page.viewportSize()!;
  expect(panel!.height).toBeCloseTo(Math.min(180, Math.max(94, height * 0.24)), 0);
  expect(panel!.y - tools!.y - tools!.height).toBeCloseTo(4, 0);
  expect(tools!.x + tools!.width).toBeCloseTo(panel!.x + panel!.width, 0);
  await expect(resultTitle(page)).toHaveClass("sr-only");
  expect(details!.y - panel!.y - panel!.height).toBeGreaterThanOrEqual(10);
  const rows = chat(page).getByRole("log").getByRole("listitem")
    .filter({ hasText: /Prêts pour la première manche|Oui, on peut lancer|À la prochaine manche/ });
  await expect(rows).toHaveCount(3);
  for (const row of await rows.all()) {
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport({ ratio: 0.98 });
  }
  await expectScreenFits(page);
}

async function finishWithDutch(first: Page, last: Page) {
  await expectLocalTurn(first, 20_000);
  await drawDeck(first).click();
  const announce = first.getByRole("button", { name: "Annoncer Dutch en fin de tour" });
  await announce.click();
  await expect(announce).toHaveAttribute("aria-pressed", "true");
  await discardDrawn(first);
  await expectLocalTurn(last);
  await drawDeck(last).click();
  await discardDrawn(last);
}

test("le dernier joueur reprend la manche avec un seul bot après le transfert du Hub", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(75_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const notice = "Dernier en lice ? Un bot sera ajouté à la manche suivante.";
  try {
    await host.addInitScript(() => { window.confirm = () => false; });
    await fixDeckOrder(host);
    const start = await openTwoPlayerHub(host, guest, "HoteReprise", "InviteReprise");
    await host.getByRole("slider").press("End");
    await start.click();
    const first = await Promise.any([host, guest].map(async (page) => {
      await expectLocalTurn(page, 25_000);
      return page;
    }));
    await finishWithDutch(first, first === host ? guest : host);
    const quit = host.getByRole("button", { name: "Quitter", exact: true });
    await expect(quit).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(guest.getByRole("button", { name: "Quitter", exact: true })).toHaveCount(0);
    await quit.click();
    await host.getByRole("dialog", { name: "Quitter la table ?" }).screenshot({ path: testInfo.outputPath("confirmation-depart-resultats.png") });
    await resolveTableDeparture(host, false);
    await expect(resultTitle(host)).toHaveText("Manche 1");
    await expect(guest.getByText(notice)).toHaveCount(0);

    await quit.click();
    await resolveTableDeparture(host);
    await expect(guest.getByText(notice, { exact: true })).toBeVisible();
    await expect(host.getByRole("button", { name: "Créer un Hub" })).toBeVisible();
    const join = host.locator(".hub-item").filter({ hasText: `Hub de ${guestName("HoteReprise")}` })
      .getByRole("button", { name: "Rejoindre", exact: true });
    await join.click();
    await expect(host.locator(".result-screen, .spectator-banner").first()).toBeVisible();
    await expect(guest.getByText(notice)).toHaveCount(0);
    const settings = await openSettings(host);
    await settings.getByRole("button", { name: "Quitter la table" }).click();
    await resolveTableDeparture(host, false);
    await expect(settings).toBeVisible();
    await settings.getByRole("button", { name: "Quitter la table" }).click();
    await resolveTableDeparture(host);
    await expect(guest.getByText(notice, { exact: true })).toBeVisible();
    await expect(next(guest)).toBeEnabled();

    const [quitBox, nextBox] = await Promise.all([
      guest.getByRole("button", { name: "Quitter", exact: true }).boundingBox(), next(guest).boundingBox(),
    ]);
    expect(quitBox!.y).toBeCloseTo(nextBox!.y, 0);
    expect(quitBox!.height).toBeCloseTo(nextBox!.height, 0);
    expect(nextBox!.width / quitBox!.width).toBeCloseTo(2, 1);
    await expect(guest.locator(".result-screen .score-ranking tbody")).not.toContainText(/Bot/i);
    await guest.screenshot({ path: testInfo.outputPath("reprise-bot-360x780.png"), scale: "css" });
    await guest.setViewportSize({ width: 800, height: 360 });
    await guest.screenshot({ path: testInfo.outputPath("reprise-bot-paysage.png"), scale: "css" });
    await guest.setViewportSize({ width: 360, height: 780 });
    await expect(next(guest)).toBeEnabled();
    await next(guest).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect(guest.getByRole("progressbar", { name: "Manche suivante dans" })).toBeVisible();
    await expect(guest.getByRole("region", { name: "Distribution des cartes" })).toBeVisible();
    const management = await openManagement(guest);
    await expect(management.getByRole("listitem")).toHaveCount(1);
    await expect(management.getByText("Bot standard", { exact: true })).toBeVisible();
  } finally { await guest.close(); }
});

for (const final of [false, true]) {
  test(`les résultats de ${final ? "partie" : "manche"} restent lisibles sans les deux titres`, async ({ page: host, browser, baseURL }, testInfo) => {
    test.setTimeout(55_000);
    const guest = await browser.newPage({ baseURL, viewport: { width: 360, height: final ? 800 : 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    try {
      await fixDeckOrder(host);
      const start = await openTwoPlayerHub(host, guest, "HoteResultats", "InviteResultats");
      await host.getByRole("slider").press("Home");
      await expect(guest.getByRole("slider")).toHaveValue("0");
      if (final) {
        await sixCards(host).click();
        await expect(sixCards(guest)).toHaveAttribute("aria-pressed", "true");
      }
      await start.click();
      await finishWithDutch(guest, host);
      await expect(resultTitle(guest)).toHaveText(final ? "Fin de la partie" : "Manche 1");
      await expect(guest.getByRole("heading", { name: "Détail de la manche", exact: true })).toHaveCount(0);
      await expect(ranking(guest).locator("caption")).toHaveCount(0);
      for (const [page, first, second] of [[host, "HoteResultats", "InviteResultats"], [guest, "InviteResultats", "HoteResultats"]] as const) {
        await expect(results(page).locator(".result-hand h3")).toHaveText([guestName(first), guestName(second)]);
        const marks = results(page).locator(".card-face:not(.joker-face) > :is(b, span)");
        expect(await marks.count()).toBeGreaterThan(0);
        for (const mark of await marks.all()) {
          const red = await mark.evaluate((node) => /[♥♦]/.test(node.parentElement!.textContent!));
          await expect(mark).toHaveCSS("color", red ? "rgb(192, 13, 38)" : "rgb(17, 17, 17)");
        }
      }
      await expect(ranking(guest).locator("tbody tr")).toHaveCount(2);
      await expectScreenFits(guest);
      await guest.screenshot({ path: testInfo.outputPath(final ? "fin-de-partie-mobile.png" : "fin-de-manche-mobile.png"), scale: "css" });
    } finally { await guest.close(); }
  });
}

test("les quatre variantes sont sur une seule rangée avant la première distribution", async ({ page: host, browser, baseURL }, testInfo) => {
  const guest = await browser.newPage({ baseURL, viewport: { width: 320, height: 568 }, hasTouch: true });
  try {
    const start = await openTwoPlayerHub(host, guest, "HotePictos", "InvitePictos");
    const labels = ["6 cartes", "Pose infinie", "+1 / -1", "Joker +"];
    for (const name of labels) {
      await host.getByRole("button", { name, exact: true }).click();
      await expect(guest.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    }

    await start.click();
    const views = [[host, "ordinateur"], [guest, "mobile"]] as const;
    await Promise.all(views.map(async ([page, viewport]) => {
      const panel = page.getByRole("region", { name: "Variantes actives" });
      await expect(panel.getByRole("progressbar", { name: "Début de la partie dans" })).toHaveAttribute("aria-valuenow", "3");
      const tiles = panel.getByRole("img");
      await expect(tiles).toHaveCount(4);
      expect(await tiles.evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")))).toEqual(labels);
      expect(await tiles.evaluateAll((elements) =>
        new Set(elements.map((element) => element.getBoundingClientRect().top)).size)).toBe(1);
      await expect(tiles.first().locator("rect")).toHaveCount(6);
      await expect(tiles.nth(1).locator("svg")).toHaveAttribute("stroke-width", "3");
      await expect(tiles.nth(2)).toHaveText("+1 / -1");
      await expect(tiles.last().locator("circle")).toHaveCount(3);
      await expect(dealing(page)).toHaveCount(0);
      await expect(panel).toBeInViewport({ ratio: 1 });
      await expectScreenFits(page);
      await page.screenshot({ path: testInfo.outputPath(`variantes-trait-epais-${viewport}.png`) });
      await expect(dealing(page)).toBeVisible();
    }));
  } finally { await guest.close(); }
});

test("deux manches jusqu’au seuil puis nouvelle partie à zéro dans le même Hub", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(145_000);
  await fixDeckOrder(host);
  await host.addInitScript(() => localStorage.setItem("ficodutch-theme", "standard"));
  await host.addInitScript(() => {
    const canPlayType = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return type === 'audio/webm; codecs="opus"' ? "" : canPlayType.call(this, type);
    };
  });
  const guest = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    await observeAudio(host);
    await observeAudio(guest);
    await observeVibration(guest);
    await guest.addInitScript(() => {
      const setFrequency = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setValueAtTime = function (value, at) {
        if (value === 550) {
          const data = document.documentElement.dataset;
          data.dealSounds = String(Number(data.dealSounds ?? 0) + 1);
        }
        return setFrequency.call(this, value, at);
      };
    });
    const start = await openTwoPlayerHub(host, guest, "AliceManches", "BobManches");
    await expect(sixCards(host)).toHaveCSS("background-color", "rgb(25, 61, 45)");
    await Promise.all([showHubOptions(host), showHubOptions(guest)]);
    const lobbyOptions = host.getByRole("group", { name: "Options du Hub" });
    await expect(lobbyOptions.getByRole("button")).toHaveCount(4);
    await expect(botLevel(host, "standard")).toHaveCSS("background-color", "rgb(234, 181, 45)");
    await host.screenshot({ path: testInfo.outputPath("options-et-variantes-hub.png") });
    await botLevel(host, "standard").click();
    await expect(botLevel(guest, "expert")).toBeDisabled();
    await botLevel(host, "expert").click();
    await botLevel(host, "stratégiste").click();
    await expect(botLevel(guest, "débutant")).toBeDisabled();
    await botLevel(host, "débutant").click();
    await expect(botLevel(guest, "facile")).toBeDisabled();
    await Promise.all([showHubOptions(host, false), showHubOptions(guest, false)]);
    const menuTrack = /^menu-(harp|loading)\.mp3$/;
    await expectMusic(guest, menuTrack, true);
    await sendMessage(host, "Prêts pour la première manche ?");
    await expect.poll(() => heardCues(guest)).toEqual(["chat-message.mp3"]);
    await sendMessage(guest, "Oui, on peut lancer.");
    expect(await heardCues(guest)).toEqual(["chat-message.mp3"]);
    await expect(chat(guest).getByRole("log")).toHaveCSS("font-size", "11.84px");
    await guest.screenshot({ path: testInfo.outputPath("chat-hub-portrait.png") });
    const settings = await openSettings(guest);
    await settings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "Noël" });
    await closeSettings(guest);
    await host.getByRole("slider").press("Home");
    await host.getByRole("button", { name: "+1 / -1", exact: true }).click();
    await expect(guest.getByRole("slider")).toHaveValue("0");
    await guest.evaluate(() => { Math.random = () => 0.999; });
    const fadesBeforeGame = (await musicMix(guest)).fadeTargets.length;
    await start.click();
    const firstCountdown = (page: Page) => page.getByRole("progressbar", { name: "Début de la partie dans" });
    for (const seconds of ["3", "2", "1"]) {
      await Promise.all([host, guest].map((page) => expect(firstCountdown(page)).toHaveAttribute("aria-valuenow", seconds)));
      if (seconds === "2") {
        await expect(dealing(guest)).toHaveCount(0);
        await guest.screenshot({ path: testInfo.outputPath("premier-decompte-mobile.png") });
      }
    }
    await Promise.all([host, guest].map((page) => expect(dealing(page)).toBeVisible()));
    await expect.poll(() => heardCues(guest)).toContain("countdown-start.mp3");
    expect(await cueLevels(guest)).toHaveProperty(["countdown-start.mp3"], 0.5);
    await expect(host.locator(".game-table")).not.toHaveCSS("background-image", /url\(/);
    await expect(guest.locator(".game-table")).toHaveCSS("background-image", /table-noel-1/);
    await expect(guest.getByRole("heading", { name: "Manche 1" })).toHaveCount(0);
    await guest.waitForFunction(() => Array.from(document.querySelectorAll('[data-card-animation="deal"]')).some((card) => {
      const elapsed = Number(card.getAnimations()[0]?.currentTime) - Number(card.getAnimations()[0]?.effect?.getTiming().delay);
      return elapsed >= 70 && elapsed <= 230;
    }));
    await expect(guest.locator('.game-table.is-dealing .face-up, [data-card-animation="deal"] .card-face')).toHaveCount(0);
    await expect(crowns(guest)).toHaveCount(0);
    await guest.screenshot({ path: testInfo.outputPath("00-distribution-premiere-manche.png") });
    await expect(guest.locator("html")).toHaveAttribute("data-deal-sounds", /^[6-8]$/);
    await expectMusic(guest, "game-wave.mp3", true);
    await expect.poll(async () => (await musicMix(guest)).fadeTargets.slice(fadesBeforeGame)).toEqual([0, 1]);
    await expect(guest.getByRole("region", { name: "Mémorisation" })).toBeVisible();
    await guest.screenshot({ path: testInfo.outputPath("musique-wave-manche-1.png") });
    const fadesBeforeScores = (await musicMix(guest)).fadeTargets.length;
    await expectLocalTurn(guest, 20_000);
    await expect.poll(() => heardTone(guest, 880)).toBe(1);
    await expect(guest.locator("html")).toHaveAttribute("data-vibrations", "18,");
    await finishWithDutch(guest, host);
    await expect.poll(() => heardCues(guest)).toContain("countdown-end.mp3");
    await expectMusic(guest, "score-the-battle.webm", false);
    await expectMusic(host, "score-the-battle.mp3", false);
    for (const page of [host, guest]) {
      const duration = await musicDuration(page);
      expect(duration).toBeGreaterThan(59);
      expect(duration).toBeLessThanOrEqual(60);
    }
    await guest.screenshot({ path: testInfo.outputPath("scores-audio-opus.png") });
    await expect.poll(async () => (await musicMix(guest)).fadeTargets.slice(fadesBeforeScores)).toEqual([0, 1]);
    await expect.poll(() => heardCues(host)).toContain("round-win.mp3");
    await expect.poll(() => heardCues(guest)).toContain("dutch-loss.mp3");
    expect(await heardCues(host)).not.toContain("dutch-loss.mp3");
    expect(await heardCues(guest)).not.toContain("round-win.mp3");
    const winner = hand(guest, `${guestName("AliceManches")}`);
    await expect(winner).toHaveCSS("animation-name", "celebrate-round-winner");
    await winner.evaluate((element) => {
      const animation = element.getAnimations()[0];
      animation.pause();
      animation.currentTime = 270;
    });
    await guest.screenshot({ path: testInfo.outputPath("animation-vainqueur.png") });
    await winner.evaluate((element) => { element.getAnimations()[0].play(); });

    for (const page of [host, guest]) {
      await expect(resultTitle(page)).toHaveText("Manche 1");
      const eligibilityClock = page.getByRole("progressbar", { name: "Temps avant que tous puissent lancer la manche suivante" });
      await expect(eligibilityClock).toBeVisible();
      await expectClockFromTop(eligibilityClock);
      await expect(page.getByRole("timer")).toHaveCount(0);
      await expect(hand(page, `${guestName("AliceManches")}`).locator(".result-points")).toHaveText("27");
      const alice = ranking(page).getByRole("row", { name: new RegExp(`${guestName("AliceManches")}`) });
      await expect(alice.locator(".result-total")).toHaveText("27");
      await expect(alice.locator(".ranking-round-score")).toHaveText("+27");
      await expect(page.getByRole("group", { name: "Variantes de la prochaine manche" }).getByRole("button")).toHaveCount(5);
      await expect(optionsToggle(page)).toHaveAttribute("aria-expanded", "false");
      await expect(roundOptions(page)).toBeHidden();
      await expect(restartThreshold(page)).toHaveCount(0);
      await expect(hand(page, `${guestName("AliceManches")}`).locator(".result-cards .face-up")).toHaveCount(4);
      await expect(hand(page, `${guestName("AliceManches")}`)).toHaveCSS("background-color", "rgb(243, 222, 154)");
      await expect(page.getByRole("heading", { name: `${guestName("AliceManches")}` })).toHaveCSS("color", "rgb(39, 50, 36)");
      await expect(hand(page, `${guestName("BobManches")}`)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(hand(page, `${guestName("BobManches")}`).locator(".result-points")).toHaveText("36 +10");
      await expect(ranking(page).locator(".rank-movement")).toHaveCount(0);
    }
    await sendMessage(host, "À la prochaine manche");
    await expectChatAboveScores(host);
    await expectChatAboveScores(guest);
    const resultDraft = chat(guest).getByRole("textbox", { name: "Message du Hub" });
    const resultTyping = chat(host).locator(".chat-typing-text");
    const resultChatLayout = await chatLayout(host);
    await resultDraft.fill("Je prépare la suite.");
    await expect(resultTyping).toHaveText(`${guestName("BobManches")} est en train d’écrire…`);
    expect(await chatLayout(host)).toEqual(resultChatLayout);
    await expect(chat(host).getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("chat-fin-de-manche-ordinateur.png") });
    await resultDraft.clear();
    await expect(resultTyping).toBeEmpty();
    expect(await chatLayout(host)).toEqual(resultChatLayout);
    await guest.screenshot({ path: testInfo.outputPath("chat-fin-de-manche-portrait.png") });
    await expect(next(host)).toBeEnabled();
    await expect(next(host)).toHaveCSS("background-color", "rgb(243, 222, 154)");
    await expect(next(guest)).toHaveCount(0);
    const interruptRound = host.getByRole("button", { name: "Fin de partie", exact: true });
    await expect(guest.getByRole("button", { name: "Fin de partie", exact: true })).toHaveCount(0);
    await expect(interruptRound).toHaveCount(0);
    await expect(next(host)).toBeEnabled();
    await expect(sixCards(guest)).toBeEnabled();
    await sixCards(host).click();
    await expect(sixCards(guest)).toHaveAttribute("data-active", "true");
    await host.setViewportSize({ width: 360, height: 740 });
    await expect(optionsToggle(host)).toHaveCSS("background-color", "rgb(37, 67, 101)");
    const variants = host.getByRole("group", { name: "Variantes de la prochaine manche" });
    await expect(variants).toHaveCSS("margin-block-start", "11.1px");
    await expect(variants).toHaveCSS("margin-block-end", "11.1px");
    await host.screenshot({ path: testInfo.outputPath("options-masquees-mobile.png") });
    await optionsToggle(host).press("Enter");
    await expect(optionsToggle(host)).toHaveAttribute("aria-expanded", "true");
    await expect(roundOptions(host).getByRole("button")).toHaveCount(5);
    await expect(roundOptions(guest)).toBeHidden();
    await optionsToggle(guest).click();
    await expect(botLevel(guest, "facile")).toBeDisabled();
    await botLevel(host, "facile").click();
    await expect(botLevel(guest, "standard")).toBeDisabled();
    await expect(botLevel(host, "standard")).toHaveCSS("background-color", "rgb(234, 181, 45)");
    await expect(sixCards(host)).toHaveCSS("background-color", "rgb(255, 221, 133)");
    await expect(next(host)).toBeInViewport();
    await expect(host.getByText("Options de la prochaine manche", { exact: true })).toHaveCount(0);
    await expect(host.getByText("Variantes de la prochaine manche", { exact: true })).toHaveCount(0);
    await expect(next(host)).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("options-et-boutons-fin-de-manche.png") });
    await optionsToggle(host).click();
    await expect(roundOptions(host)).toBeHidden();
    await expect(botLevel(guest, "standard")).toBeDisabled();
    await optionsToggle(host).click();
    await expect(botLevel(host, "standard")).toBeEnabled();
    await host.setViewportSize({ width: 1280, height: 720 });
    await host.screenshot({ path: testInfo.outputPath("02-classement-et-variantes.png") });

    await host.evaluate(() => { Math.random = () => 0.02; });
    await guest.setViewportSize({ width: 844, height: 390 });
    await expectChatAboveScores(guest);
    await guest.screenshot({ path: testInfo.outputPath("chat-fin-de-manche-paysage.png") });
    await next(host).click();
    await Promise.all([host, guest].map(async (page) => {
      const overlay = page.locator(".game-table .table-start-panel");
      await expect(overlay.getByRole("progressbar", { name: "Manche suivante dans" })).toHaveAttribute("aria-valuenow", "3");
      const activeVariants = overlay.getByRole("group", { name: "Variantes actives" });
      await expect(activeVariants.getByRole("img", { name: "+1 / -1" })).toBeVisible();
      await expect(activeVariants.getByRole("img", { name: "6 cartes" })).toBeVisible();
      await expect(activeVariants).toHaveText("+1 / -1");
      await expect(page.locator(".result-screen, .game-table .playing-card")).toHaveCount(0);
      await expect(page.locator(".game-table .hand-line").first()).toBeHidden();
      const [tableBox, overlayBox] = await Promise.all([page.locator(".game-table").boundingBox(), overlay.boundingBox()]);
      expect(tableBox!.x + tableBox!.width / 2).toBeCloseTo(overlayBox!.x + overlayBox!.width / 2, 0);
      expect(tableBox!.y + tableBox!.height / 2).toBeCloseTo(overlayBox!.y + overlayBox!.height / 2, 0);
    }));
    await guest.screenshot({ path: testInfo.outputPath("lancement-variantes-actives.png") });
    await expect.poll(() => heardCues(guest)).toContain("countdown-start.mp3");
    await expect(dealing(guest)).toBeVisible({ timeout: 8000 });
    await expectMusic(guest, "game-where-was-i.mp3", true);
    await expect(host.locator(".game-table")).not.toHaveCSS("background-image", /url\(/);
    await expect(guest.locator(".game-table")).toHaveCSS("background-image", /table-noel-2/);
    await guest.screenshot({ path: testInfo.outputPath("03-distribution-paysage.png") });

    for (const page of [host, guest]) {
      await expect(page.getByRole("region", { name: "Mémorisation" })).toHaveText("Mémorisation");
      await expect(crowns(page)).toHaveCount(1);
      await expect(page.locator(".table-player").filter({ has: page.getByText(new RegExp(`^${guestName("AliceManches")}`)) }).locator(".leader-crown")).toHaveCount(1);
      await expect(page.locator(".position-bottom .playing-card.face-down")).toHaveCount(6);
      await expect(page.locator(".position-top .playing-card.face-down")).toHaveCount(6);
    }
    await guest.screenshot({ path: testInfo.outputPath("musique-where-was-i-manche-2.png") });
    const tableSettings = await openSettings(guest);
    await tableSettings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "Pokémon" });
    await closeSettings(guest);
    const pokemonTable = guest.locator(".game-table");
    await expect(pokemonTable).toHaveCSS("background-image", /table-pokemon-2\.webp/);
    await expect(pokemonTable).toHaveCSS("background-size", /cover$/);
    await expect(pokemonTable).toHaveCSS("background-position", /80% 56%$/);
    await guest.screenshot({ path: testInfo.outputPath("04-couronne-manche-2.png") });
    await guest.setViewportSize({ width: 390, height: 844 });
    await expect(pokemonTable).toHaveCSS("background-image", /table-pokemon-2-portrait\.webp/);
    await expect(pokemonTable).toHaveCSS("background-size", /cover$/);
    await expect(pokemonTable).toHaveCSS("background-position", /50% 50%$/);
    await guest.screenshot({ path: testInfo.outputPath("04-table-pokemon-portrait.png") });
    await guest.setViewportSize({ width: 844, height: 390 });
    await guest.getByRole("button", { name: "Carte 1 face cachée", exact: true }).click();
    await expect(guest.locator(".position-bottom .playing-card.face-up")).toHaveCount(1);
    await expect(host.locator(".position-top .playing-card.face-up")).toHaveCount(0);
    await finishWithDutch(host, guest);
    await expectMusic(guest, "score-the-battle.webm", false);
    await expect.poll(() => heardCues(guest)).toContain("round-win.mp3");
    await expect(guest.locator("html")).toHaveAttribute("data-vibrations", /38,/);
    for (const page of [host, guest]) {
      const options = page.getByRole("button", { name: "Options", exact: true });
      const tiles = page.getByRole("group", { name: "Options de la prochaine partie" });
      await expect(options).toHaveAttribute("aria-expanded", "false");
      await expect(tiles).toBeHidden();
      await options.click();
      await expect(tiles.getByRole("button")).toHaveCount(5);
      await expect(botLevel(page, "standard")).toBeVisible();
      await options.click();
      await expect(tiles).toBeHidden();
    }

    for (const page of [host, guest]) {
      await expect(page.getByRole("heading", { name: "Fin de la partie" })).toBeVisible();
      await expect(page.getByText(`${guestName("BobManches")} remporte la partie.`)).toHaveCount(0);
      await expect(page.getByText("Seuil de 50 points atteint.")).toHaveCount(0);
      await expect(page.getByRole("group", { name: "Variantes de la prochaine partie" }).getByRole("button")).toHaveCount(5);
      await expect(sixCards(page)).toHaveAttribute("data-active", "true");
      expect(await ranking(page).getByRole("columnheader").allTextContents()).toEqual(["Rang", "Joueur", "RN", "Dernière manche", "Total"]);
      await expect(ranking(page).locator("tbody .ranking-rn")).toHaveText(["—", "—"]);
      const alice = ranking(page).getByRole("row", { name: new RegExp(`${guestName("AliceManches")}`) });
      const bob = ranking(page).getByRole("row", { name: new RegExp(`${guestName("BobManches")}`) });
      await expect(alice.locator(".result-total")).toHaveText("79");
      await expect(alice.locator(".ranking-round-score")).toHaveText("+52");
      await expect(alice.getByRole("img", { name: "Perd 1 place" })).toHaveAttribute("data-direction", "down");
      await expect(bob.locator(".result-total")).toHaveText("71");
      await expect(bob.locator(".ranking-round-score")).toHaveText("+25");
      await expect(bob.getByRole("img", { name: "Gagne 1 place" })).toHaveAttribute("data-direction", "up");
      await expect(hand(page, `${guestName("BobManches")}`).locator(".result-cards .face-up")).toHaveCount(6);
      await expect(ranking(page).locator("tbody tr").first()).toContainText(`${guestName("BobManches")}`);
      await expect(next(page)).toHaveCount(0);
    }
    await expect(chat(guest).getByRole("log")).toContainText("À la prochaine manche");
    await guest.setViewportSize({ width: 390, height: 844 });
    await guest.screenshot({ path: testInfo.outputPath("05-classement-final-portrait.png"), fullPage: true });
    const finalSettings = await openSettings(guest);
    await finalSettings.getByRole("checkbox", { name: "Vibrations en jeu" }).uncheck();
    await closeSettings(guest);
    const beforeRestart = await guest.locator("html").getAttribute("data-vibrations");
    const startOver = host.getByRole("button", { name: "Nouvelle partie", exact: true });
    const interrupt = host.getByRole("button", { name: "Fin de partie", exact: true });
    await expect(guest.getByRole("button", { name: "Nouvelle partie", exact: true })).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Fin de partie", exact: true })).toHaveCount(0);
    await expect(startOver).toBeEnabled();
    await expect(startOver).toHaveCSS("background-color", "rgb(243, 222, 154)");
    const infinite = (page: Page) => page.getByRole("button", { name: "Pose infinie", exact: true });
    await expect(infinite(guest)).toBeEnabled();
    await expect(infinite(host)).toHaveAttribute("aria-pressed", "false");
    await infinite(host).click();
    await expect(infinite(guest)).toHaveAttribute("data-active", "true");
    await host.setViewportSize({ width: 320, height: 568 });
    await expectScreenFits(host);
    await expect(restartThreshold(guest)).toHaveCount(0);
    const threshold = restartThreshold(host);
    await expect(threshold).toBeInViewport({ ratio: 1 });
    await expect(threshold).toHaveAttribute("aria-valuetext", "50 points");
    await threshold.press("End");
    await expect(threshold).toHaveAttribute("aria-valuetext", "Sans limite");
    await expect(host.getByText("Seuil de 50 points atteint.")).toHaveCount(0);
    for (const [width, height] of [[320, 568], [1280, 800], [844, 390]]) {
      await host.setViewportSize({ width, height });
      await startOver.scrollIntoViewIfNeeded();
      await expect(interrupt).toHaveCount(0);
      const restartBox = (await startOver.boundingBox())!;
      const thresholdBox = (await threshold.boundingBox())!;
      expect(thresholdBox.y + thresholdBox.height).toBeLessThan(restartBox.y);
      await host.screenshot({ path: testInfo.outputPath(`relancer-partie-${width}.png`) });
    }
    const finalOptions = host.getByRole("button", { name: "Options", exact: true });
    await host.setViewportSize({ width: 1280, height: 800 });
    await finalOptions.click();
    await expect(botLevel(host, "standard")).toBeEnabled();
    await host.getByRole("button", { name: "Non classé", exact: true }).click();
    await host.screenshot({ path: testInfo.outputPath("resultats-options-ouvertes.png") });
    await finalOptions.click();
    await host.setViewportSize({ width: 320, height: 568 });
    await expect(interrupt).toHaveCount(0);
    await expect(startOver).toBeEnabled();
    await host.evaluate(() => { Math.random = () => 0.999; });
    await startOver.click();

    for (const seconds of ["3", "2", "1"]) {
      await Promise.all([host, guest].map((page) =>
        expect(page.locator(".table-start-panel").getByRole("progressbar", { name: "Nouvelle partie dans" })).toHaveAttribute("aria-valuenow", seconds)));
      if (seconds === "3") {
        await expect(host.getByRole("region", { name: "Partie non classée" })).toBeVisible();
        await host.screenshot({ path: testInfo.outputPath("variantes-nouvelle-partie-mobile.png") });
      }
    }
    await expect.poll(async () => (await heardCues(guest)).filter((cue) => cue === "countdown-start.mp3")).toHaveLength(3);
    await guest.screenshot({ path: testInfo.outputPath("08-compte-a-rebours-nouvelle-partie.png") });
    await Promise.all([host, guest].map((page) => expect(dealing(page)).toBeVisible()));
    await expectMusic(guest, "game-wave.mp3", true);
    for (const page of [host, guest]) {
      await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 9_000 });
      await expect(page.locator(".table-ranking-mode")).toHaveText("Partie non classée");
      await expect(crowns(page)).toHaveCount(0);
      await expect(page.locator(".position-bottom .playing-card.face-down")).toHaveCount(6);
      await expect(page.locator(".position-top .playing-card.face-up")).toHaveCount(0);
    }
    await guest.screenshot({ path: testInfo.outputPath("07-nouvelle-partie-memorisation.png") });
    await finishWithDutch(guest, host);
    await expect(guest.locator("html")).toHaveAttribute("data-vibrations", beforeRestart!);
    for (const page of [host, guest]) {
      await expect(resultTitle(page)).toHaveText("Manche 1");
      await expect(restartThreshold(page)).toHaveCount(0);
      const scores = ranking(page).locator("tbody tr");
      await expect(scores).toHaveCount(2);
      for (const row of await scores.all()) {
        const total = await row.locator(".result-total").innerText();
        await expect(row.locator(".ranking-round-score")).toHaveText(`+${total}`);
      }
      await expect(infinite(page)).toHaveAttribute("data-active", "true");
    }
    await host.screenshot({ path: testInfo.outputPath("08-scores-reinitialises.png") });
    await expect(optionsToggle(host)).toHaveAttribute("aria-expanded", "false");
    await expect(roundOptions(host)).toBeHidden();
    await expect(interruptRound).toHaveCount(0);
  } finally {
    await guest.close();
  }
});

test("la table couronne les deux joueurs à égalité au début de la manche suivante", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(65_000);
  await host.addInitScript(() => {
    Math.random = () => 0.808;
    localStorage.setItem("ficodutch-theme", "standard");
  });
  const guest = await browser.newPage({ baseURL });
  const last = await browser.newPage({ baseURL, viewport: { width: 393, height: 702 } });
  try {
    const network = await last.context().newCDPSession(last);
    await network.send("Network.enable");
    await network.send("Network.emulateNetworkConditions", {
      offline: false, latency: 120, downloadThroughput: -1, uploadThroughput: -1,
    });
    const start = await openTwoPlayerHub(host, guest, "AliceCouronne", "BobCouronne");
    await openLobby(last, "ChloeCouronne");
    await last.locator(".hub-item").filter({ hasText: `Hub de ${guestName("AliceCouronne")}` })
      .getByRole("button", { name: "Rejoindre", exact: true }).click();
    await expect(host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(3);
    const draft = (page: Page) => chat(page).getByRole("textbox", { name: "Message du Hub" });
    await Promise.all([draft(guest).fill("Je prépare un message."), draft(last).fill("Moi aussi.")]);
    const typing = host.locator(".chat-typing-text");
    await expect(typing).toContainText(`${guestName("BobCouronne")}`);
    await expect(typing).toContainText(`${guestName("ChloeCouronne")}`);
    await host.screenshot({ path: testInfo.outputPath("chat-saisie-simultanee.png") });
    await draft(last).press("Enter");
    const message = chat(host).getByRole("listitem").filter({ hasText: "Moi aussi." });
    await expect(message.locator("time")).toHaveText(/^\d{2}:\d{2}$/);
    await expect(typing).not.toContainText(guestName("ChloeCouronne"));
    await expect(typing).toBeEmpty({ timeout: 5000 });
    await start.click();
    await expect(last.locator(".table-latency")).toHaveText(/^\d+$/, { timeout: 12_000 });
    await last.screenshot({ path: testInfo.outputPath("table-ping-mobile.png") });
    await finishWithDutch(last, host);
    await expectLocalTurn(guest);
    await drawDeck(guest).click();
    await discardDrawn(guest);
    await expect(ranking(last).getByRole("cell", { name: "22", exact: true })).toHaveCount(2);
    await guest.evaluate(() => window.dispatchEvent(new Event("offline")));
    await guest.context().setOffline(true);
    const disconnected = hand(host, `${guestName("BobCouronne")}`);
    await expect(disconnected.getByRole("img", { name: "Déconnecté" })).toBeVisible();
    await expect(disconnected).toHaveCSS("background-color", "rgb(220, 224, 221)");
    await host.screenshot({ path: testInfo.outputPath("resultats-joueur-deconnecte.png") });
    await guest.context().setOffline(false);
    await guest.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(disconnected.getByRole("img", { name: "Déconnecté" })).toHaveCount(0);
    await expect(resultTitle(guest)).toHaveText("Manche 1");
    await expect(next(guest)).toHaveCount(0);

    await optionsToggle(host).click();
    await host.getByRole("button", { name: "Gérer la table" }).click();
    const management = host.getByRole("dialog", { name: "Gérer la table" });
    await management.getByRole("button", { name: "Ajouter un bot" }).click();
    const removeBot = management.getByRole("button", { name: /^Retirer Bot / });
    await expect(removeBot).toBeVisible();
    await host.screenshot({ path: testInfo.outputPath("gestion-table-depuis-options.png") });
    await removeBot.click();
    const removal = host.getByRole("dialog", { name: /^Retirer Bot / });
    await removal.getByRole("button", { name: "Confirmer le retrait" }).click();
    await expect(removal).toBeHidden();

    for (const page of [host, guest, last]) {
      await page.evaluate(() => {
        const now = performance.now.bind(performance);
        performance.now = () => now() + 61_000;
      });
    }
    await expect(next(guest)).toBeEnabled();
    await expect(next(last)).toBeEnabled();
    await expect(resultTitle(last)).toHaveText("Manche 1");
    await expect(dealing(last)).toHaveCount(0);
    await last.screenshot({ path: testInfo.outputPath("lancement-manuel-apres-delai.png") });
    await Promise.all([next(guest).evaluate((button: HTMLButtonElement) => button.click()),
      next(last).evaluate((button: HTMLButtonElement) => button.click())]);
    await expect(guest.getByRole("progressbar", { name: "Manche suivante dans" })).toHaveAttribute("aria-valuenow", "3");
    await expect(guest.locator(".table-start-panel")).toHaveCount(0);
    for (const page of [host, guest, last]) {
      await expect(crowns(page)).toHaveCount(2);
      await expect(page.locator(".player-name-text").getByRole("img", { name: "En tête du classement" })).toHaveCount(2);
      await expect(page.locator(".table-player").filter({ hasText: `${guestName("ChloeCouronne")}` }).locator(".leader-crown")).toHaveCount(0);
    }
    await expect(last.getByRole("region", { name: "Mémorisation" })).toBeVisible();
    await last.screenshot({ path: testInfo.outputPath("couronnes-egalite-portrait.png") });
  } finally {
    await Promise.all([guest.close(), last.close()]);
  }
});
