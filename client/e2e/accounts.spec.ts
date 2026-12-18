import { expect, request, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { io, type Socket } from "socket.io-client";
import type { DirectoryPlayer, Profile, SavedMatch } from "../../shared/statistics";
import type { Rewards } from "../../shared/rewardTypes";
import type { FriendHubInvitation, FriendHubResponse, FriendsList } from "../../shared/friends";
import type { Hub, HubMembership } from "../../shared/hubTypes";
import botThemes from "../../shared/botThemes.json" with { type: "json" };
import anonymousNames from "../../shared/anonymousNames.json" with { type: "json" };
import rewardDefinitions from "../../shared/rewards.json" with { type: "json" };
import tournamentRewardDefinitions from "../../shared/tournamentRewards.json" with { type: "json" };
import { anonymousThemeName } from "../src/game/anonymousProfiles";
import { heardCues, heardTone, observeAudio } from "./audioFlow";
import { resolveTableDeparture, chatLayout, chooseHomeTheme, discard, discardDrawn, drawDeck, expectLocalTurn, expectScreenFits, fixDeckOrder, guestIdentity, openManagement, openSettings, showHubOptions } from "./tableFlow";

const password = "essai";
const medalTotal = Object.keys(rewardDefinitions.categories).length * rewardDefinitions.levels.length +
  Object.values(tournamentRewardDefinitions).reduce((sum, { thresholds }) => sum + thresholds.length, 0);
const ready = (page: Page) => page.getByRole("heading", { name: "Statistiques de la partie" });

async function leaveAndReadReport(host: Page, guest?: Page) {
  const leave = async (page: Page) => {
    const settings = await openSettings(page);
    await expect(settings.getByText("Terminer la partie")).toHaveCount(0);
    await settings.getByRole("button", { name: "Quitter la table" }).click();
    await resolveTableDeparture(page);
  };
  if (guest) {
    await leave(guest);
    await expect(guest.locator(".game-table, .result-screen")).toHaveCount(0);
  }
  await leave(host);
  await expect(host).toHaveURL(/\/bilans\//);
  if (guest) await guest.goto(host.url());
}
const game = (page: Page) => page.getByRole("button", { name: "Lancer la partie", exact: true });
const login = (page: Page) => page.getByRole("heading", { name: "Connexion", exact: true });
const playAsGuest = (page: Page) => page.getByRole("button", { name: "Jouer en invité", exact: true });

async function expectCreateAlongside(page: Page, identity: Locator) {
  const create = page.getByRole("button", { name: "Créer un Hub", exact: true });
  const [pseudo, button] = await Promise.all([identity.boundingBox(), create.boundingBox()]);
  expect(button!.x).toBeGreaterThan(pseudo!.x + pseudo!.width);
  expect(button!.y + button!.height / 2).toBeCloseTo(pseudo!.y + pseudo!.height / 2, 0);
}

async function openAsGuest(page: Page) {
  await page.goto("/");
  await playAsGuest(page).click();
}

test("l’accueil ouvre la connexion et donne accès à l’inscription et au jeu invité", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await expect(login(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(playAsGuest(page)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  for (const label of ["Identifiant", "Mot de passe"]) {
    const field = page.getByLabel(label, { exact: true });
    await expect(field).toHaveAttribute("placeholder", label);
    await expect(field.and(page.locator(":placeholder-shown"))).toHaveCount(1);
    await field.pressSequentially("a");
    await expect(field.and(page.locator(":placeholder-shown"))).toHaveCount(0);
    await field.clear();
    await expect(field.and(page.locator(":placeholder-shown"))).toHaveCount(1);
  }
  await expect(page.getByRole("main").locator("label")).toHaveCount(0);
  await login(page).click();
  await page.screenshot({ path: testInfo.outputPath("connexion-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(playAsGuest(page)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("connexion-ordinateur.png") });

  await page.getByRole("button", { name: "S’inscrire", exact: true }).click();
  await expect(page).toHaveURL("/compte/inscription");
  await page.reload();
  await expect(page.getByRole("button", { name: "Créer mon compte", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath("connexion-vers-inscription.png") });
  await page.goBack();
  await expect(login(page)).toBeVisible();
  await playAsGuest(page).click();
  await expect(page).toHaveURL("/");
  await expect(guestIdentity(page)).toHaveText(/^[A-Z][a-z]+[A-Z][a-z]+\d*$/);
  await expect(page.locator(".home-identity .guest-avatar-initials")).toBeVisible();
  await expect(page.locator(".home-identity .player-avatar")).toHaveCSS("border-radius", "50%");
  await page.screenshot({ path: testInfo.outputPath("acces-direct-invite.png") });
  const guestName = await guestIdentity(page).innerText();
  await page.reload();
  await expect(guestIdentity(page)).toHaveText(guestName);
});

test("un invité garde un pseudo unique et peut jouer contre un bot de test", async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(45_000);
  const guest = await browser.newPage({ baseURL });
  try {
    await openAsGuest(page);
    await expect(guestIdentity(page)).toBeVisible();
    await expect(page.locator(".home-page")).toHaveAttribute("data-theme", "standard");
    const hubPanel = page.locator(".home-entry");
    const join = hubPanel.getByRole("region", { name: "Hubs disponibles" });
    await expect(join).toHaveCSS("border-top-width", "0px");
    await expect(page.getByRole("button", { name: "Créer un Hub", exact: true })).toHaveCSS("min-height", "38px");
    const statistics = page.getByRole("navigation", { name: "Raccourcis" });
    const shortcuts = statistics.getByRole("button");
    await expect(shortcuts).toHaveText(["Mes stats", "Médailles", "Classement", "Thèmes"]);
    await expect(page.getByRole("dialog", { name: "Thèmes" })).toHaveCount(0);
    const podium = page.getByRole("region", { name: "Podium RN" });
    await expect(podium).toHaveCount(0);
    const tile = statistics.getByRole("button", { name: "Classement", exact: true });
    for (const [width, height] of [[320, 568], [360, 640], [740, 360], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await expectCreateAlongside(page, guestIdentity(page));
      await expect(statistics).toBeInViewport({ ratio: 1 });
      const panel = (await hubPanel.boundingBox())!;
      const buttons = (await statistics.boundingBox())!;
      expect(buttons.y).toBeGreaterThanOrEqual(panel.y + panel.height);
      const tiles = await shortcuts.evaluateAll((items) => items.map((item) => ({
        ...item.getBoundingClientRect().toJSON(),
        label: item.querySelector("span")!.getBoundingClientRect().toJSON(),
        fontSize: parseFloat(getComputedStyle(item).fontSize),
      })));
      for (const [index, tile] of tiles.entries()) {
        expect(tile.y).toBeCloseTo(buttons.y, 0);
        expect(tile.height).toBe(31);
        expect(tile.width).toBeCloseTo(tiles[0].width, 1);
        expect(tile.label.width).toBeLessThan(tile.width);
        expect(tile.label.x + tile.label.width / 2).toBeCloseTo(tile.x + tile.width / 2, 1);
        expect(tile.label.y + tile.label.height / 2).toBeCloseTo(tile.y + tile.height / 2, 1);
        if (index > 0) expect(tile.x - tiles[index - 1].right).toBeCloseTo(5, 1);
        expect(tile.fontSize).toBeGreaterThanOrEqual(10.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(height);
      expect(tiles[0].x).toBeCloseTo(buttons.x, 0);
      expect(tiles[3].right).toBeCloseTo(buttons.x + buttons.width, 0);
      await expect(statistics.locator("svg")).toHaveCount(0);
      const activity = (await page.locator(".home-activity").boundingBox())!;
      expect(activity.y).toBeGreaterThan(buttons.y + buttons.height);
      expect(height - activity.y - activity.height).toBeCloseTo(1, 0);
      await page.screenshot({ path: testInfo.outputPath(`accueil-invite-${width}.png`) });
    }
    await page.setViewportSize({ width: 360, height: 640 });
    await page.getByRole("button", { name: "Mes stats" }).click();
    await expect(page.getByText("Connecte-toi pour retrouver tes statistiques personnelles.")).toBeVisible();
    await page.goBack();
    await expect(guestIdentity(page)).toBeVisible();
    const settings = await openSettings(page);
    await settings.getByRole("button", { name: "Mon compte", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Connexion", exact: true })).toBeVisible();
    const nativeBack = () => page.evaluate(() => window.dispatchEvent(new Event("ficodutch:back", { cancelable: true })));
    expect(await nativeBack()).toBe(false);
    await expect(guestIdentity(page)).toBeVisible();
    expect(await nativeBack()).toBe(false);
    expect(await nativeBack()).toBe(false);
    await expect(guestIdentity(page)).toBeVisible();
    const podiumResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/podium");
    await tile.click();
    await expect(page.getByRole("checkbox", { name: "Afficher les bots" })).toHaveCount(0);
    await expect(page.getByText("Aucun joueur trouvé.")).toBeVisible();
    expect(await (await podiumResponse).json()).toEqual([]);
    await expect(podium).toHaveCount(0);
    const search = page.getByRole("searchbox", { name: "Rechercher un joueur" });
    const result = page.waitForResponse((response) => new URL(response.url()).searchParams.get("q") === "ChaBotté");
    await search.fill("ChaBotté");
    expect(await (await result).json()).toEqual({ players: [], next: null });
    const formerBot = botThemes.accountPrefix + "000000000001";
    expect((await page.request.get("http://127.0.0.1:15301/api/players/" + formerBot)).status()).toBe(404);
    await signIn(guest, "ProfilTemoin", true);
    const { account: { id: profileId } } = await (await guest.request.get("http://127.0.0.1:15301/api/session")).json();
    await page.goto("/joueurs/" + profileId);
    const profileHeader = page.locator(".archive-header-inline");
    await expect(profileHeader.getByRole("link", { name: "Retour à l’accueil" })).toBeVisible();
    await expect(profileHeader.getByRole("heading", { name: "Profil public" })).toBeVisible();
    await expect(page.locator(".archive-card").first()).toHaveCSS("background-color", "rgba(35, 93, 67, 0.5)");
    await expect(page.getByRole("heading", { name: "ProfilTemoin" })).toBeVisible();
    await expect(page.locator(".profile-identity .player-avatar")).toBeVisible();
    await expect(page.locator(".profile-identity [data-avatar-mark='robot']")).toHaveCount(0);
    await expect(page.locator(".profile-headline")).toContainText("Manches gagnées");
    await expect(page.getByRole("heading", { name: "Historique des confrontations" })).toHaveCount(0);
    await expect(page.getByText("Aucune manche classée.")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("profil-humain.png") });

    await page.route("**/api/players/*", async (route) => {
      const response = await route.fetch();
      const profile = await response.json();
      const now = Date.now();
      const ratings = [[30, 20], [52, 6], [54, 3], [56, 0]].map(([rating, daysAgo]) =>
        ({ rating, date: now - daysAgo * 86_400_000 }));
      const rivals = [
        { id: "rival-fort", name: "RivalFort", played: 10, wins: 1, losses: 6, rating: 53 },
        { id: "rival-faible", name: "RivalFaible", played: 10, wins: 7, losses: 2, rating: 47 },
        ...Array.from({ length: 6 }, (_, index) => ({
          id: `rival-${index}`, name: `Rival${index}`, played: 9,
          wins: index < 3 ? 2 : 6, losses: index < 3 ? 7 : 1, rating: 50,
        })),
      ];
      await route.fulfill({ response, json: { ...profile, ratings, rivals,
        fastestReaction: { durationMs: 390, date: now, topPercent: 1.4, dateIsMatchEnd: true } } });
    });
    await page.reload();
    const ratingChart = page.getByRole("img", { name: "Évolution du RN sur 7 jours" });
    await expect(ratingChart).toBeVisible();
    await expect(ratingChart.getByText("Indice RN", { exact: true })).toBeVisible();
    await expect(ratingChart.getByText("Date", { exact: true })).toBeVisible();
    const shortDate = new Intl.DateTimeFormat("fr", { day: "2-digit", month: "2-digit" });
    await expect(ratingChart.getByText(shortDate.format(new Date()), { exact: true })).toBeVisible();
    await expect(ratingChart.locator("polyline")).toHaveCount(1);
    const ratingTicks = (await ratingChart.locator("text[dominant-baseline='central']").allTextContents()).map(Number);
    expect(ratingTicks).toEqual([50, 60]);
    await expect(page.locator(".archive-card").filter({ has: ratingChart }).getByRole("list")).toHaveCount(0);
    await ratingChart.screenshot({ path: testInfo.outputPath("graphique-rn.png") });
    await page.getByRole("radio", { name: "1 mois" }).check();
    const monthlyChart = page.getByRole("img", { name: "Évolution du RN sur 30 jours" });
    const firstOfRange = new Date();
    firstOfRange.setDate(firstOfRange.getDate() - 29);
    await expect(monthlyChart.getByText(shortDate.format(firstOfRange), { exact: true })).toBeVisible();
    await expect(monthlyChart.locator("circle")).toHaveCount(4);
    const record = page.locator(".profile-reaction-record");
    await expect(record).toContainText("0,39 s");
    await expect(record).toContainText("Top 1 %");
    await expect(record).toContainText(new Intl.DateTimeFormat("fr", { dateStyle: "short" }).format(new Date()));
    await expect(record).not.toContainText("Partie du");
    await expect(page.getByText(/^Dont /)).toHaveCount(0);
    const blackBeasts = page.getByRole("region", { name: "Bêtes noires" });
    await expect(blackBeasts.getByRole("img", { name: "1 victoire" })).toBeVisible();
    await expect(blackBeasts.getByRole("img", { name: "6 défaites" })).toBeVisible();
    await expect(blackBeasts).toContainText("60 % de défaites");
    await expect(blackBeasts.getByText("78 % de défaites", { exact: true })).toHaveCount(2);
    const dominated = page.getByRole("region", { name: "Joueurs dominés" });
    await expect(dominated).not.toContainText("de défaites");
    await expect(dominated).toContainText("70 % de victoires");
    await expect(dominated).toContainText("10 manches");
    await expect(page.getByText("Meilleur score de manche", { exact: true })).toHaveCount(0);
    for (const group of ["Rivaux réguliers", "Joueurs dominés", "Bêtes noires"]) {
      const section = page.getByRole("region", { name: group });
      await expect(section.getByRole("listitem")).toHaveCount(3);
      await expect(section.getByRole("heading")).toHaveCSS("color", "rgb(248, 255, 249)");
      const badge = section.locator(".profile-rival-rating .table-rn").first();
      await expect(badge).toHaveText(/^\d+$/);
      await expect(badge).toHaveCSS("background-color", group === "Joueurs dominés" ? "rgb(132, 155, 36)" : "rgb(77, 115, 38)");
    }
    const columns = await page.locator(".profile-rivals").evaluateAll((lists) =>
      lists.map((list) => Array.from(list.querySelectorAll("li:first-child > span"), (cell) => cell.getBoundingClientRect().x)));
    expect(columns).toHaveLength(3);
    expect(columns).toEqual([columns[0], columns[0], columns[0]]);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.getByText("10 et Valets utilisés", { exact: true })).toBeVisible();
    const scoreRows = await page.locator(".profile-numbers > div").evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().top));
    expect(scoreRows).toHaveLength(5);
    expect(new Set(scoreRows).size).toBe(5);
    const inlineCounts = await page.locator(".profile-stat-count").evaluateAll((rows) => rows.map((row) => {
      const label = row.querySelector("dt")!.getBoundingClientRect();
      const value = row.querySelector("dd")!.getBoundingClientRect();
      return label.right <= value.left && label.bottom > value.top && value.bottom > label.top;
    }));
    expect(inlineCounts).toEqual([true, true, true, true, true, true]);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.screenshot({ path: testInfo.outputPath("profil-rivalites-portrait.png"), fullPage: true });
    await page.unroute("**/api/players/*");
    await page.goto("/");
    const create = (tab: Page) => tab.getByRole("button", { name: "Créer un Hub", exact: true });
    await expect(guestIdentity(page)).toBeVisible();
    const firstIdentity = await guestIdentity(page).innerText();
    await create(page).click();
    await expect(game(page)).toBeVisible();
    const otherGuest = await browser.newPage({ baseURL });
    try {
      await openAsGuest(otherGuest);
      await expect(guestIdentity(otherGuest)).not.toHaveText(firstIdentity);
    } finally { await otherGuest.close(); }
    for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "Ajouter un bot" }).click();
    await expect(game(page)).toBeEnabled();
    const hubRoster = page.getByRole("list", { name: "Joueurs présents" });
    const hubRatings = hubRoster.locator(".lobby-rn");
    await expect(hubRatings).toHaveCount(0);
    for (const name of await hubRoster.locator(".lobby-player-name").all()) {
      await expect(name).toHaveCSS("white-space", "nowrap");
      await expect(name).toHaveCSS("text-overflow", "ellipsis");
    }
    await expectScreenFits(page);
    await page.screenshot({ path: testInfo.outputPath("hub-six-joueurs-rn.png") });
    await page.setViewportSize({ width: 320, height: 568 });
    await expectScreenFits(page);
    const cancel = page.getByRole("button", { name: "Annuler", exact: true });
    const lobbyActions = [page.getByRole("button", { name: "Ajouter un bot" }), game(page), cancel];
    const boxes = await Promise.all(lobbyActions.map((button) => button.boundingBox()));
    expect(boxes[0]!.y).toBe(boxes[1]!.y);
    expect(boxes[1]!.y).toBe(boxes[2]!.y);
    await expect(cancel).toHaveCSS("background-color", "rgb(145, 59, 54)");
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("log", { name: "Messages du Hub" }).getByText("Aucun message pour le moment.")).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("hub-six-joueurs-rn-320.png") });
    await page.setViewportSize({ width: 360, height: 640 });
    await game(page).click();
    await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
    await expect(page.locator(".position-bottom .guest-avatar-initials")).toHaveCount(1);
    await expect(page.locator(".position-top .player-avatar-mini")).toHaveCount(1);
    await expect(page.locator(".position-top [data-avatar-mark='robot']")).toBeVisible();
    await expect(page.locator(".player-credentials .table-rn")).toHaveCount(0);
    for (const [width, height] of [[320, 568], [740, 360]]) {
      await page.setViewportSize({ width, height });
      await expectScreenFits(page);
      for (const seat of await page.locator(".table-player").all()) await expect(seat).toBeInViewport({ ratio: 1 });
      const table = page.locator(".game-table");
      const feltBottom = await table.evaluate((element) =>
        element.getBoundingClientRect().bottom - parseFloat(getComputedStyle(element).borderBottomWidth) - 3);
      const hand = (await page.locator(".position-bottom .player-cards").boundingBox())!;
      expect(hand.y + hand.height).toBeLessThanOrEqual(feltBottom);
      await page.screenshot({ path: testInfo.outputPath(`table-six-badges-${width}.png`) });
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(page.getByRole("region", { name: "Tour de jeu" })).toBeVisible({ timeout: 20_000 });
    const compactHand = page.locator(".position-bottom .player-cards");
    const insideFelt = await compactHand.evaluate((hand) => {
      const table = hand.closest(".game-table")!;
      const bottom = table.getBoundingClientRect().bottom - parseFloat(getComputedStyle(table).borderBottomWidth) - 3;
      return hand.getBoundingClientRect().bottom <= bottom;
    });
    expect(insideFelt).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("table-six-en-jeu-320.png") });
    await page.setViewportSize({ width: 360, height: 640 });
    const leaveSettings = await openSettings(page);
    await leaveSettings.getByRole("button", { name: "Quitter la table", exact: true }).click();
    await resolveTableDeparture(page);
    await expect(ready(page)).toBeVisible();
    await expect(page.getByRole("group", { name: "Totaux" })).toContainText("1 partie");
    await page.reload();
    await expect(page.getByRole("group", { name: "Totaux" })).toContainText("1 partie");
    await expect(page.getByText("Partie interrompue", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Cible dans le dos" })).toBeVisible();
    await expect(page.getByText("Meilleur échange", { exact: true })).toHaveCount(0);
    await page.route(/\/api\/matches\/[^/?]+\?table=1$/, async (route) => {
      const response = await route.fetch();
      const match: SavedMatch = await response.json();
      const [first, second] = match.players;
      await route.fulfill({ response, json: { ...match, awards: {
        ...match.awards,
        cible: [first, second].map(({ id }) => ({ players: [id], value: 3, extra: 2 })),
        roisNoirs: [first, second].map(({ id }) => ({ players: [id], value: 2 })),
        rivalite: [{ players: [first.id, second.id], value: 2 }],
        pire: [{ players: [first.id], value: 12, exchange: { opponentId: second.id, given: "spades-K", received: "hearts-Q" } }],
      } } });
    });
    await page.reload();
    const rewards = page.getByRole("region", { name: "Médailles individuelles" }).getByRole("listitem");
    await expect(rewards.filter({ hasText: "Mr. Roinoir" })).toHaveText(/Mr. Roinoir\s*:\s*.+ & .+ avec 2 rois noirs\./);
    await expect(rewards.filter({ hasText: "Cible dans le dos" })).toHaveText(/Cible dans le dos\s*:\s*.+ & .+ ont chacun subi 3 actions de 2 adversaires\./);
    const interactions = page.getByRole("region", { name: "Interactions et rivalités" });
    await expect(interactions.locator(".archive-card")).toHaveCount(4);
    const interactionColumns = await interactions.locator(".archive-card").evaluateAll((cards) =>
      new Set(cards.map((card) => card.getBoundingClientRect().x)).size);
    expect(interactionColumns).toBe(1);
    await expect(interactions).toContainText(/a donné une dame à .+ contre un roi noir\./);
    await expect(interactions).not.toContainText("entre leurs mains");
    await page.screenshot({ path: testInfo.outputPath("bilan-invite.png"), fullPage: true });
    await page.getByRole("button", { name: "Revenir à l’accueil", exact: true }).click();
    await expect(guestIdentity(page)).toBeVisible();
  } finally { await guest.close(); }
});

async function signIn(page: Page, handle: string, register = false) {
  await page.goto("/compte");
  if (register) await page.getByRole("button", { name: "S’inscrire", exact: true }).click();
  await page.getByLabel(register ? "Pseudo" : "Identifiant", { exact: true }).fill(handle);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
  await page.getByRole("button", { name: register ? "Créer mon compte" : "Se connecter", exact: true }).click();
  await expect(page.getByRole("button", { name: "Créer un Hub", exact: true })).toBeVisible();
}

test("les raccourcis d’identité ouvrent Mon compte et reviennent à leur page", async ({ browser, baseURL }, testInfo) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  try {
    const name = "CompteRaccourci";
    await signIn(page, name, true);
    const logo = await page.locator(".home-logo-art").getAttribute("src");
    const back = page.getByRole("link", { name: "Retour", exact: true });
    const identity = page.locator(".home-create .home-identity");
    await identity.getByRole("link", { name: "Mon compte" }).tap();
    await expect(page).toHaveURL("/compte");
    await expect(page.locator(".account-custom-header .home-logo-art")).toHaveAttribute("src", logo!);
    await expect(back).toHaveCSS("width", "44px");
    await expect(back).toHaveCSS("height", "44px");
    await page.screenshot({ path: testInfo.outputPath("mon-compte-360x780.png"), scale: "css" });
    await back.tap();
    await expect(page).toHaveURL("/");
    await identity.getByRole("link", { name, exact: true }).tap();
    await expect(page).toHaveURL("/compte");
    await back.tap();
    await page.getByRole("button", { name: "Mes stats" }).tap();
    const personal = page.locator(".profile-identity");
    for (const link of ["Mon compte", name]) {
      await personal.getByRole("link", { name: link, exact: true }).tap();
      await expect(page).toHaveURL("/compte");
      await back.tap();
      await expect(page).toHaveURL("/mes-stats");
    }
    await expect(personal.getByRole("link")).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath("mes-stats-360x780.png"), scale: "css" });
  } finally { await page.close(); }
});

async function join(page: Page, name: string) {
  await page.locator(".hub-item").filter({ hasText: `Hub de ${name}` }).getByRole("button", { name: "Rejoindre", exact: true }).click();
}

test("la saisie simultanée conserve la place des messages et s’adapte à la largeur du chat", async ({ browser, baseURL }, testInfo) => {
  const host = await browser.newPage({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 1200, height: 680 } });
  const guests = await Promise.all(Array.from({ length: 3 }, () => browser.newPage({ baseURL })));
  const [first, second, third] = ["WWWWWWWWWWWWWWN", "WWWWWWWWWWWWWWM", "TroisiemeSaisie"];
  const hostName = "LecteurSaisie";
  const chat = host.getByRole("region", { name: "Chat du Hub" });
  const log = chat.getByRole("log");
  const typing = chat.locator(".chat-typing-text");
  const draft = (page: Page) => page.getByRole("textbox", { name: "Message du Hub" });
  const hostDraft = draft(host);
  const [firstDraft, secondDraft, thirdDraft] = guests.map(draft);
  const named = `${first} et ${second} sont en train d’écrire…`;
  const incoming = "Un nouveau message arrive pendant la saisie.";

  try {
    for (const [page, name] of [[host, hostName], [guests[0], first], [guests[1], second], [guests[2], third]] as const) {
      await signIn(page, name, true);
    }
    await chooseHomeTheme(host, "Noël");
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    for (const guest of guests) await join(guest, hostName);
    await expect(host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(4);
    for (const [index, page] of [host, ...guests.slice(0, 2)].entries()) {
      const text = `Message ${index + 1} — ${"Ce message occupe plusieurs lignes sur smartphone. ".repeat(3)}`;
      await draft(page).fill(text);
      await draft(page).press("Enter");
      await expect(log.getByRole("listitem").last()).toContainText(text.trim());
    }

    await expect(typing).toBeEmpty();
    const desktop = await chatLayout(host);
    expect(desktop.typing.height).toBeCloseTo(desktop.lineHeight, 1);
    expect(desktop.typing.top).toBeGreaterThanOrEqual(desktop.log.bottom);
    expect(desktop.typing.bottom).toBeLessThanOrEqual(desktop.composer.top);
    await host.screenshot({ path: testInfo.outputPath("01-indicateur-vide-ordinateur.png") });

    await firstDraft.fill("Premier brouillon");
    await expect(typing).toHaveText(`${first} est en train d’écrire…`);
    expect(await chatLayout(host)).toEqual(desktop);
    await secondDraft.fill("Deuxième brouillon");
    await expect(typing).toHaveText(named);
    await hostDraft.fill("Mon propre brouillon");
    await expect(typing).toHaveText(named);
    await expect(log.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
    expect(await chatLayout(host)).toEqual(desktop);
    await host.screenshot({ path: testInfo.outputPath("02-deux-pseudos-ordinateur.png") });

    await thirdDraft.fill(incoming);
    await expect(typing).toHaveText("3 joueurs sont en train d’écrire…");
    expect(await chatLayout(host)).toEqual(desktop);
    await host.screenshot({ path: testInfo.outputPath("03-trois-joueurs-ordinateur.png") });
    await thirdDraft.press("Enter");
    await expect(log.getByRole("listitem").last()).toContainText(incoming);
    await expect(typing).toHaveText(named);
    await expect(log.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });

    await hostDraft.clear();
    await host.setViewportSize({ width: 320, height: 660 });
    await expect(typing).toHaveText("2 joueurs sont en train d’écrire…");
    await expect(log.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
    const mobile = await chatLayout(host);
    expect(mobile.typing.height).toBeCloseTo(mobile.lineHeight, 1);
    await host.screenshot({ path: testInfo.outputPath("04-deux-joueurs-petit-ecran.png") });
    await secondDraft.clear();
    await expect(typing).toHaveText("1 joueur est en train d’écrire…");
    expect(await chatLayout(host)).toEqual(mobile);
    await expect(typing).toBeEmpty({ timeout: 5000 });
    expect(await chatLayout(host)).toEqual(mobile);

    expect(mobile.scrollHeight).toBeGreaterThan(mobile.clientHeight);
    await log.evaluate((element) => { element.scrollTop = 0; });
    const history = await chatLayout(host);
    expect(history.scrollTop).toBe(0);
    await firstDraft.fill("Reprise de la saisie");
    await expect(typing).toHaveText("1 joueur est en train d’écrire…");
    expect(await chatLayout(host)).toEqual(history);
    await host.screenshot({ path: testInfo.outputPath("05-historique-pendant-saisie.png") });
    await log.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(log.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });

    await hostDraft.focus();
    await host.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", { configurable: true, value: 360 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect(host.locator(".home-page")).toHaveCSS("height", "360px");
    await expect.poll(async () => (await chatLayout(host)).composer.bottom).toBeLessThanOrEqual(360);
    const keyboard = await chatLayout(host);
    expect(keyboard.typing.height).toBe(mobile.typing.height);
    await expect(typing).toHaveText("1 joueur est en train d’écrire…");
    await expect(log.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("06-clavier-mobile-simule.png"), clip: { x: 0, y: 0, width: 320, height: 360 } });
    await firstDraft.clear();
    await expect(typing).toBeEmpty();
    expect(await chatLayout(host)).toEqual(keyboard);
  } finally {
    await Promise.all([host, ...guests].map((page) => page.close()));
  }
});

test("l’activité publique compte les joueurs uniques et tient en bas de l’accueil", async ({ page, context, browser, baseURL }, testInfo) => {
  const activity = (tab: Page) => tab.locator(".home-activity");
  await page.setViewportSize({ width: 320, height: 568 });
  await openAsGuest(page);
  await expect(activity(page)).toHaveText("1 joueur en ligne / Manches jouées ces 24h : 0, total : 0.");
  const sameGuest = await context.newPage();
  const otherPlayer = await browser.newPage({ baseURL });
  try {
    await openAsGuest(sameGuest);
    await expect(guestIdentity(sameGuest)).toHaveText(await guestIdentity(page).innerText());
    await expect(activity(sameGuest)).toHaveText(/^1 joueur en ligne/);
    await signIn(otherPlayer, "CompteActivite", true);
    await expect(activity(otherPlayer)).toHaveText("2 joueurs en ligne / Manches jouées ces 24h : 0, total : 0.");

    await page.bringToFront();
    await page.reload();
    await expect(activity(page)).toHaveText(/^2 joueurs en ligne/);
    await expect(activity(page)).toHaveCSS("color", "rgb(255, 255, 255)");
    await expectScreenFits(page);
    const footer = (await activity(page).boundingBox())!;
    expect(footer.y + footer.height).toBeCloseTo(567, 0);
    await page.screenshot({ path: testInfo.outputPath("activite-accueil-standard-mobile.png") });

    await chooseHomeTheme(page, "Pokémon");
    await expect(activity(page)).toHaveCSS("color", "rgb(0, 0, 0)");
    await expectScreenFits(page);
    await page.screenshot({ path: testInfo.outputPath("activite-accueil-pokemon-mobile.png") });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectScreenFits(page);
    await page.screenshot({ path: testInfo.outputPath("activite-accueil-pokemon-ordinateur.png") });

    await otherPlayer.close();
    await page.reload();
    await expect(activity(page)).toHaveText(/^1 joueur en ligne/);
  } finally {
    await Promise.all([sameGuest.close(), otherPlayer.close()]);
  }
});

test("le classement défile dans sa tuile et restaure la recherche au retour d’un profil", async ({ page }, testInfo) => {
  const players: (DirectoryPlayer & { position: number })[] = Array.from({ length: 32 }, (_, index) => ({
    id: `joueur-${index + 1}`, position: index + 1,
    name: ["Camille", "Sacha", "Léonie"][index] ?? `Joueur${String(index + 1).padStart(2, "0")}`,
    demoBot: false, matches: 50 - index, rating: 85 - index,
    rounds: 130 - 2 * index, ratingWeekStart: 82 - index, roundWinRate: 0.62 - index / 100, avatarStyle: index,
  }));
  let podiumReady: Promise<void> | undefined;
  await page.route("**/api/podium", async (route) => {
    await podiumReady;
    await route.fulfill({ json: players.slice(0, 3) });
  });
  await page.route("**/api/players?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.has("bots")).toBe(false);
    const offset = Number(params.get("after"));
    const matches = players.filter(({ name }) => name.startsWith(params.get("q") ?? ""));
    if (params.get("sort") === "rating" && params.get("direction") === "asc") matches.reverse();
    return route.fulfill({ json: { players: matches.slice(offset, offset + 30), next: matches.length > offset + 30 ? "30" : null } });
  });
  await page.route(/\/api\/players\/joueur-\d+$/, (route) => {
    const player = players.find(({ id }) => route.request().url().endsWith("/" + id))!;
    const profile: Profile = {
      id: player.id, name: player.name, rating: player.rating, avatarStyle: player.avatarStyle ?? undefined,
      matches: player.matches, finished: player.matches, interrupted: 0, victories: 5, rounds: player.rounds,
      roundWins: 10, scoreSum: 420, bestScore: 0, dutch: 4, dutchWon: 2, reactions: 3, penalties: 0, exchanges: 7,
      ratings: [], rivals: [], encounters: [],
    };
    return route.fulfill({ json: profile });
  });
  await page.route("**/api/players/joueur-*/rewards", (route) => route.fulfill({ json: { badges: [], population: {}, counters: {} } }));
  await openAsGuest(page);
  const shortcut = page.getByRole("button", { name: "Classement", exact: true });
  const tileBorder = await shortcut.evaluate((button) => {
    const style = getComputedStyle(button);
    return Object.fromEntries(["border-top-color", "border-top-width", "border-top-left-radius", "border-bottom-right-radius"]
      .map((property) => [property, style.getPropertyValue(property)]));
  });
  await shortcut.click();

  const card = page.getByRole("region", { name: "Liste des joueurs" });
  const podium = page.getByRole("region", { name: "Podium RN" });
  const search = page.getByRole("searchbox", { name: "Rechercher un joueur" });
  const table = card.getByRole("table", { name: "Classement des joueurs" });
  const heading = page.getByRole("heading", { name: "Classement" });
  const back = page.getByRole("link", { name: "Retour à l’accueil" });
  await expect(back.locator("svg")).toBeVisible();
  await expect(back.locator(".sr-only")).toHaveText("Retour à l’accueil");
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(table.getByRole("columnheader")).toHaveText(["Rang", "Nom", "Manches", "Victoires", "RN", "7j"]);
  await expect(table.locator("tbody tr")).toHaveCount(30);
  await expect(podium.locator(".podium-name")).toHaveText(players.slice(0, 3).map(({ name }) => name));
  await expect(podium.locator(".podium-laurels")).toHaveCount(1);
  for (const [property, value] of Object.entries(tileBorder)) await expect(podium).toHaveCSS(property, value);
  expect(await podium.evaluate((element) => element.nextElementSibling?.classList.contains("directory-card"))).toBe(true);

  for (const [width, height] of [[320, 568], [390, 844], [740, 360], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await card.evaluate((element) => { element.scrollTop = 0; });
    await expectScreenFits(page);
    const [titleBox, backBox, podiumBox, cardBox] = await Promise.all([heading, back, podium, card].map((item) => item.boundingBox()));
    expect(titleBox!.y).toBeLessThan(20);
    expect(titleBox!.x + titleBox!.width / 2).toBeCloseTo(width / 2, 0);
    expect(titleBox!.y + titleBox!.height / 2).toBeCloseTo(backBox!.y + backBox!.height / 2, 0);
    expect(podiumBox!.y).toBeGreaterThan((await search.boundingBox())!.y);
    expect(cardBox!.y).toBeGreaterThanOrEqual(podiumBox!.y + podiumBox!.height);
    expect(cardBox!.y + cardBox!.height).toBeCloseTo(height - 8, 0);
    const [first, second, third] = await podium.locator(".podium-step").evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().toJSON()));
    expect(second.left).toBeLessThan(first.left);
    expect(first.left).toBeLessThan(third.left);
    expect(second.height / first.height).toBeCloseTo(0.85, 2);
    expect(third.height / first.height).toBeCloseTo(0.65, 2);
    await page.screenshot({ path: testInfo.outputPath(`classement-${width}.png`) });

    await card.hover();
    await page.mouse.wheel(0, 280);
    await expect.poll(() => card.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect((await podium.boundingBox())!.y).toBe(podiumBox!.y);
    expect((await table.getByRole("columnheader").first().boundingBox())!.y).toBeCloseTo(cardBox!.y + 1, 0);
    await expect(back).toBeInViewport({ ratio: 1 });
    if (width === 390) await page.screenshot({ path: testInfo.outputPath("classement-390-defile.png") });
  }

  await card.getByRole("button", { name: "Suivant", exact: true }).click();
  await expect(table.locator("tbody a")).toHaveText(["Joueur31", "Joueur32"]);
  expect(await card.evaluate((element) => element.scrollTop)).toBe(0);
  await card.getByRole("button", { name: "Précédent", exact: true }).click();
  await expect(table.locator("tbody tr")).toHaveCount(30);

  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill("Joueur");
  await expect(table.locator("tbody tr")).toHaveCount(29);
  await table.getByRole("button", { name: "RN", exact: true }).click();
  await expect(table.locator("tbody a").first()).toHaveText("Joueur32");
  const scrollPosition = () => card.evaluate(({ scrollTop }) => scrollTop);
  await card.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const savedScroll = await scrollPosition();
  expect(savedScroll).toBeGreaterThan(0);
  const profileLink = table.getByRole("link", { name: "Joueur04", exact: true });
  await expect(profileLink).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("classement-avant-profil.png") });
  await profileLink.click();

  const returnToDirectory = page.getByRole("link", { name: "Retour au classement", exact: true });
  await expect(returnToDirectory).toHaveAttribute("href", "/joueurs");
  await expect(page.getByRole("heading", { name: "Joueur04", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("profil-fleche-classement.png") });
  let releasePodium!: () => void;
  podiumReady = new Promise((resolve) => { releasePodium = resolve; });
  await returnToDirectory.click();
  await expect(page).toHaveURL("/joueurs");
  await expect(search).toHaveValue("Joueur");
  await expect(table.locator("tbody a").first()).toHaveText("Joueur32");
  await expect(podium).toHaveCount(0);
  releasePodium();
  await expect(podium).toBeVisible();
  await expect.poll(scrollPosition).toBe(savedScroll);
  await expect(profileLink).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("classement-apres-profil.png") });

  await podium.getByRole("link", { name: /Camille/ }).click();
  await expect(returnToDirectory).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("Joueur");
  await expect.poll(scrollPosition).toBe(savedScroll);
  await back.click();
  await expect(shortcut).toBeVisible();
  await shortcut.click();
  await expect(search).toHaveValue("");
  await expect.poll(scrollPosition).toBe(0);
});

test("le navigateur rouvre la session et mémorise l’identifiant après déconnexion", async ({ page, browser, baseURL }, testInfo) => {
  await signIn(page, "JoueurFidele", true);
  const browserProfile = await page.context().storageState();
  const cookie = browserProfile.cookies.find(({ name }) => name === "ficodutch_account");
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 24 * 60 * 60);
  const reopened = await browser.newContext({ baseURL, storageState: browserProfile, viewport: { width: 390, height: 844 } });
  try {
    const tab = await reopened.newPage();
    await tab.goto("/");
    await expect(tab.locator(".home-identity")).toHaveText("JoueurFidele");
    await expect(login(tab)).toHaveCount(0);
    await tab.screenshot({ path: testInfo.outputPath("acces-session-valide.png") });
    await tab.goto("/compte");
    await expect(tab.getByRole("heading", { name: "Mon compte" })).toBeVisible();
    await expect(tab.getByText("JoueurFidele", { exact: true })).toBeVisible();
    await tab.screenshot({ path: testInfo.outputPath("compte-retrouve.png") });
    await tab.getByRole("button", { name: "Se déconnecter" }).click();
    await expect(tab).toHaveURL("/");
    await expect(tab.getByLabel("Identifiant", { exact: true })).toHaveValue("JoueurFidele");
    await expect(tab.getByLabel("Mot de passe", { exact: true })).toHaveValue("");
    await expect(login(tab)).toBeVisible();
    await tab.screenshot({ path: testInfo.outputPath("identifiant-retrouve.png") });
    await tab.getByLabel("Mot de passe", { exact: true }).fill(password);
    await tab.getByRole("button", { name: "Se connecter", exact: true }).click();
    await expect(tab.locator(".home-identity")).toHaveText("JoueurFidele");
  } finally {
    await reopened.close();
  }
});

test("une série de deux défausses du même joueur valide Duo et crédite les deux cartes", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(60_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    await fixDeckOrder(host);
    await signIn(host, "HoteDuo", true);
    await signIn(guest, "InviteDuo", true);
    await host.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await join(guest, "HoteDuo");
    const adjacent = "+1 / -1";
    await host.getByRole("button", { name: adjacent, exact: true }).click();
    await expect(guest.getByRole("button", { name: adjacent, exact: true })).toHaveAttribute("aria-pressed", "true");
    await game(host).click();

    await expectLocalTurn(guest, 25_000);
    await drawDeck(guest).click();
    await expect(discard(guest)).toHaveRole("button");
    await discard(guest).click();
    await expect(discard(guest)).toHaveAccessibleName("Défausse, 5 de pique");
    await guest.getByRole("button", { name: "Carte 4 face cachée", exact: true }).press("r");
    await expect(discard(host)).toHaveAccessibleName("Défausse, 6 de pique");
    await expectLocalTurn(host);
    await drawDeck(host).click();
    const dutch = host.getByRole("button", { name: "Annoncer Dutch en fin de tour" });
    await dutch.click();
    await expect(dutch).toHaveAttribute("aria-pressed", "true");
    await discardDrawn(host);
    await expectLocalTurn(guest);
    await drawDeck(guest).click();
    await discardDrawn(guest);

    const unlocked = guest.getByRole("status", { name: "Médailles débloquées", exact: true });
    await expect(unlocked).toContainText("Duo");
    await expect(unlocked).toContainText("Cartes défaussées");
    await guest.screenshot({ path: testInfo.outputPath("duo-debloque-et-cartes-defaussees.png") });

    const api = "http://127.0.0.1:15301/api";
    const accountOf = async (page: Page) => (await (await page.request.get(`${api}/session`)).json()).account.id;
    const [guestId, hostId] = await Promise.all([accountOf(guest), accountOf(host)]);
    const getCounters = async (id: string) => (await (await guest.request.get(`${api}/players/${id}/rewards`)).json()).counters;
    expect(await getCounters(guestId)).toMatchObject({ duo: 1, discards: 3 });
    const hostCounters = await getCounters(hostId);
    expect(hostCounters.discards).toBe(1);
    expect(hostCounters.duo).toBeUndefined();
  } finally { await guest.close(); }
});

test("les barres de progression des médailles restent alignées et les compteurs sur une ligne", async ({ page }, testInfo) => {
  const categories = Object.keys(rewardDefinitions.categories);
  const chance = categories.filter((category) => ["collector", "blackKings", "first", "overTen", "counterDutch"].includes(category));
  const tierCounts: Record<string, number> = { duo: 5, discards: 6, exchanges: 7 };
  const unlockedAt = Date.UTC(2026, 11, 10, 12);
  const badges = categories.flatMap((category) =>
    Array.from({ length: tierCounts[category] ?? 1 }, (_, tier) => ({ category, tier, historical: true, unlockedAt })));
  const rewards = {
    badges: [...badges, badges[0]], population: { magnet: [1] }, counters: {
      ...Object.fromEntries(categories.map((category) => [category, 1])), duo: 1200, discards: 9999, exchanges: 5000,
    },
  };
  await page.route("**/api/players/*/rewards", (route) => route.fulfill({ json: rewards }));
  await page.route("**/api/account/summary", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), rewards } });
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await signIn(page, "FormatBadges", true);
  await page.getByRole("button", { name: "Médailles", exact: true }).click();
  const panel = page.getByRole("region", { name: "Médailles", exact: true });
  const duo = panel.getByRole("button", { name: "Duo", exact: true });
  const penalty = panel.getByRole("button", { name: "Pénalité", exact: true });
  await expect(page.getByRole("progressbar", { name: "Progression globale des médailles" })).toHaveCSS("height", "7px");
  await expect(duo.getByRole("progressbar")).toHaveCSS("height", "4px");
  await expect(page.getByRole("heading", { name: /^(Jeu|Chance|Tournois)$/ })).toHaveText(["Jeu", "Chance", "Tournois"]);
  await expect(page.locator(".rewards-screen .archive-card").getByRole("progressbar", { name: "Progression globale des médailles" })).toHaveCount(0);
  await expect(page.locator(".rewards-screen .archive-card").getByRole("heading", { name: /^(Jeu|Chance|Tournois)$/ })).toHaveCount(3);
  await expect(page.getByRole("progressbar", { name: "Progression globale des médailles" })).toHaveAttribute("max", String(medalTotal));
  await expect(page.getByRole("progressbar", { name: "Progression globale des médailles" })).toHaveAttribute("value", String(badges.length));
  await expect(panel.getByRole("region", { name: "Chance" })).toContainText("5 médailles débloquées");
  await expect(panel.getByRole("button")).toHaveCount(15);
  const icons = panel.locator(".reward-category .reward-card use");
  await expect(icons).toHaveCount(15);
  expect(await icons.evaluateAll((elements) => elements.map((element) => element.getAttribute("href"))))
    .toEqual([...categories.filter((category) => !chance.includes(category)), ...chance]
      .map((category) => expect.stringMatching(new RegExp(`/reward-icons(?:-[\\w-]+)?\\.svg(?:\\?no-inline)?#${category}$`))));
  await expect.poll(() => icons.evaluateAll((elements) =>
    elements.filter((element) => (element as SVGUseElement).getBBox().width > 0).length)).toBe(15);
  await expect(penalty).toBeVisible();
  for (const [category, expected] of [["Duo", "1200/2000"], ["Cartes défaussées", "9999/10000"],
    ["Cartes échangées", "5000 · Max"]]) {
    const value = panel.getByRole("button", { name: category, exact: true }).locator(".reward-progress > span");
    await expect(value).toHaveText(expected);
    await expect(value).toHaveCSS("white-space", "nowrap");
    expect(await value.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      return text.getBoundingClientRect().width <= element.getBoundingClientRect().width;
    })).toBe(true);
  }
  for (const [width, height] of [[320, 568], [360, 640], [360, 780], [360, 800], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    const rows = await panel.locator(".reward-grid").evaluateAll((grids) => grids.map((grid) =>
      [...grid.querySelectorAll(".reward-category")].map((tile) => {
        const card = tile.querySelector(".reward-card")!.getBoundingClientRect();
        const name = tile.querySelector(".reward-category-name")!.getBoundingClientRect();
        const progress = tile.querySelector("progress")!.getBoundingClientRect();
        return { barTop: progress.top, gapAbove: name.top - card.bottom, gapBelow: progress.top - name.bottom };
      }),
    ));
    for (const row of rows) {
      expect(row).toHaveLength(5);
      for (const tile of row) {
        expect(tile.barTop).toBeCloseTo(row[0].barTop, 1);
        expect(tile.gapAbove).toBeCloseTo(tile.gapBelow, 1);
      }
      expect(Math.min(...row.map(({ gapAbove }) => gapAbove))).toBeCloseTo(1, 1);
    }
    await page.screenshot({ path: testInfo.outputPath(`recompenses-nouvelles-icones-${width}x${height}.png`), scale: "css" });
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await duo.click();
  const details = page.getByRole("dialog", { name: "Duo", exact: true });
  const progress = details.getByRole("progressbar", { name: "Progression · Duo" });
  await expect(details.locator(".reward-detail-progress-count")).toHaveText("1 200 / 2 000");
  await expect(details.locator(".reward-detail-progress-percent")).toHaveText("60 %");
  await expect(progress).toHaveAttribute("value", "1200");
  await expect(progress).toHaveAttribute("max", "2000");
  await expect(progress).toHaveCSS("height", "16px");
  await expect(details).toContainText("Réussir une série d’au moins deux défausses sans pose adverse.");
  for (const [width, height] of [[360, 640], [360, 780], [360, 800], [780, 360]]) {
    await page.setViewportSize({ width, height });
    await progress.scrollIntoViewIfNeeded();
    await expect(progress).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath(`detail-medaille-${width}x${height}.png`), scale: "css" });
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await details.getByRole("button", { name: "Fermer les paliers" }).click();
  await panel.getByRole("button", { name: "Cartes échangées", exact: true }).click();
  const completed = page.getByRole("dialog", { name: "Cartes échangées", exact: true });
  await expect(completed.locator(".reward-detail-progress-count")).toHaveText("5 000 · Max");
  await expect(completed.locator(".reward-detail-progress-percent")).toHaveText("100 %");
  await completed.getByRole("button", { name: "Fermer les paliers" }).click();
  await penalty.click();
  const penaltyDetails = page.getByRole("dialog", { name: "Pénalité", exact: true });
  await expect(penaltyDetails.locator(".reward-card use")).toHaveCount(8);
  await expect(penaltyDetails.locator(".reward-featured use")).toHaveAttribute("href", /\/reward-icons(?:-[\w-]+)?\.svg(?:\?no-inline)?#magnet$/);
  await page.screenshot({ path: testInfo.outputPath("recompense-penalite-mobile.png") });
});

test("les médailles débloquées en jeu se synchronisent entre appareils et profils", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(95_000);
  const guest = await browser.newPage({ baseURL });
  const mobile = await browser.newPage({ baseURL, viewport: { width: 360, height: 640 } });
  const viewer = await browser.newPage({ baseURL });
  const rewardHome = (page: Page) => page.getByRole("button", { name: "Médailles", exact: true });
  const panel = (page: Page) => page.getByRole("region", { name: "Médailles", exact: true });
  const dot = ".reward-dot";
  const category = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
  const scores = host.getByRole("table", { name: "Classement cumulé" });
  try {
    await observeAudio(host);
    await observeAudio(guest);
    await fixDeckOrder(host);
    await signIn(host, "MarieBadges", true);
    await signIn(guest, "InviteBadges", true);
    await signIn(mobile, "MarieBadges");
    const session = await host.request.get("http://127.0.0.1:15301/api/session");
    const { account } = await session.json();
    const summaryUrl = "http://127.0.0.1:15301/api/account/summary";
    const [summary, anonymous] = await Promise.all([mobile.request.get(summaryUrl), viewer.request.get(summaryUrl)]);
    expect(summary.ok()).toBe(true);
    expect(summary.headers()["cache-control"]).toBe("no-store");
    expect(anonymous.status()).toBe(401);
    expect(await summary.json()).toMatchObject({ accountId: account.id, friends: { friends: [], incoming: [] }, rewards: { badges: [] } });
    const initialRewardResponse = await mobile.request.get(`http://127.0.0.1:15301/api/players/${account.id}/rewards`);
    const initialRewards: Rewards = await initialRewardResponse.json();
    const bronzeWinners = (initialRewards.population.wins?.[0] ?? 0) + 1;
    const hostSettings = await openSettings(host);
    await hostSettings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "Standard" });
    await hostSettings.getByRole("button", { name: "Fermer les paramètres" }).click();
    const mobileSettings = await openSettings(mobile);
    await mobileSettings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "One Piece" });
    await mobileSettings.getByRole("button", { name: "Fermer les paramètres" }).click();
    const soundSettings = await openSettings(guest);
    await soundSettings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "Noël" });
    await soundSettings.getByRole("slider", { name: "Volume des effets sonores" }).press("Home");
    await soundSettings.getByRole("button", { name: "Fermer les paramètres" }).click();
    await expect(mobile.getByRole("navigation", { name: "Raccourcis" }).getByRole("button"))
      .toHaveText(["Mes stats", "Médailles", "Classement", "Thèmes"]);
    await expect(rewardHome(mobile).locator(dot)).toHaveCount(0);
    await rewardHome(mobile).click();
    await expect(panel(mobile).getByRole("progressbar", { name: "Progression globale des médailles" })).toHaveAttribute("max", String(medalTotal));
    await expect(panel(mobile)).toContainText(`0 / ${medalTotal} médailles débloquées`);
    for (const row of await panel(mobile).locator(".reward-grid").all()) {
      const tiles = row.getByRole("button");
      await expect(tiles).toHaveCount(5);
      await expect(tiles.getByText("Verrouillé", { exact: true })).toHaveCount(0);
      await expect(tiles.getByRole("img", { name: /joueur/ })).toHaveCount(0);
      const first = (await tiles.first().boundingBox())!;
      for (const tile of await tiles.all()) {
        const box = (await tile.boundingBox())!;
        const card = (await tile.locator(".reward-card").boundingBox())!;
        expect(box.y).toBe(first.y);
        expect(box.height).toBe(first.height);
        expect(box.width).toBeCloseTo(first.width, 0);
        expect(card.width).toBeGreaterThan(box.width * .8);
        await expect(tile.getByRole("progressbar")).toBeVisible();
      }
    }
    const chanceRewards = ["Contre-Dutch", "Rois Noirs volés", "+10", "First !", "Collectionneur"];
    const newRows = (page: Page) => panel(page).getByRole("group", { name: "Catégories de médailles · rangée 3" });
    const chance = panel(mobile).getByRole("region", { name: "Chance" });
    for (const [index, title] of chanceRewards.entries()) {
      await expect(chance.getByRole("button").nth(index)).toHaveAccessibleName(title);
    }
    await expectScreenFits(mobile);
    await mobile.screenshot({ path: testInfo.outputPath("recompenses-initiales-mobile.png") });
    await category(mobile, "Duo").click();
    const duo = mobile.getByRole("dialog", { name: "Duo", exact: true });
    const duoPaliers = duo.getByRole("group", { name: "Sept paliers" });
    await expect(duoPaliers.getByRole("button")).toHaveCount(7);
    await expect(duoPaliers.locator(".reward-card-number")).toHaveText(["1", "10", "100", "500", "1 000", "2 000", "5 000"]);
    await duoPaliers.getByRole("button", { name: "Légende · 5 000 · Verrouillé", exact: true }).click();
    await expect(duo.locator(".reward-featured .reward-card-number")).toHaveText("5 000");
    await mobile.screenshot({ path: testInfo.outputPath("recompense-duo-5000-mobile.png") });
    await duo.getByRole("button", { name: "Fermer les paliers" }).click();
    await mobile.getByRole("link", { name: "Retour à l’accueil" }).click();

    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await join(guest, "MarieBadges");
    await host.getByRole("button", { name: "6 cartes", exact: true }).click();
    await expect(game(host)).toBeEnabled();
    await game(host).click();
    await expectLocalTurn(guest, 25_000);
    await expect(host.getByRole("status", { name: "Médaille débloquée" })).toHaveCount(0);
    await drawDeck(guest).click();
    await guest.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(guest);
    await expectLocalTurn(host);
    await drawDeck(host).click();
    await discardDrawn(host);
    await expect(scores).toBeVisible({ timeout: 15_000 });
    const roundRewards = (page: Page) => page.getByRole("status", { name: "Médailles débloquées", exact: true });
    const banner = roundRewards(host);
    await expect(banner.getByRole("listitem")).toHaveCount(6);
    await expect(banner).toContainText("Domination");
    await expect(banner.locator(".reward-card-number").last()).toHaveText("1");
    await expect.poll(() => heardTone(host, 698.46)).toBeGreaterThan(0);
    const guestBanner = roundRewards(guest);
    await expect(guestBanner.getByRole("listitem")).toHaveCount(2);
    const standardBackground = await banner.evaluate((element) => getComputedStyle(element).backgroundColor);
    await expect(guestBanner).not.toHaveCSS("background-color", standardBackground);
    expect(await heardTone(guest, 698.46)).toBe(0);
    await host.waitForTimeout(4_000); // Vérifie la persistance au-delà de l’ancienne notification temporaire.
    for (const [width, height] of [[1280, 800], [360, 640]]) {
      await host.setViewportSize({ width, height });
      await expect(banner).toBeInViewport({ ratio: 1 });
      const bannerBox = (await banner.boundingBox())!;
      const chatBox = (await host.locator(".result-chat").boundingBox())!;
      const toolsBox = (await host.locator(".result-tools").boundingBox())!;
      expect(bannerBox.x).toBeCloseTo(chatBox.x, 0);
      expect(bannerBox.width).toBeCloseTo(chatBox.width, 0);
      expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(toolsBox.y);
      await host.screenshot({ path: testInfo.outputPath(`recompense-fin-de-manche-${width}.png`) });
    }
    await guest.setViewportSize({ width: 360, height: 640 });
    await expect(guestBanner).toBeInViewport({ ratio: 1 });
    await guest.screenshot({ path: testInfo.outputPath("recompense-fin-de-manche-noel.png") });
    await guest.reload();
    await expect(roundRewards(guest).getByRole("listitem")).toHaveCount(2);
    await expect(rewardHome(mobile).locator(dot)).toBeVisible();
    await mobile.screenshot({ path: testInfo.outputPath("accueil-recompenses-pastille.png") });
    await rewardHome(mobile).click();
    await expect(panel(mobile)).toContainText(`6 / ${medalTotal} médailles débloquées`);
    await expect(category(mobile, "Victoires").getByText("Bronze", { exact: true })).toHaveCount(0);
    await mobile.screenshot({ path: testInfo.outputPath("recompenses-grille-mobile.png") });
    await expect(category(mobile, "Victoires").locator(dot)).toBeVisible();
    await mobile.reload();
    await expect(category(mobile, "Victoires").locator(dot)).toBeVisible();
    await category(mobile, "Victoires").click();
    const details = mobile.getByRole("dialog", { name: "Victoires", exact: true });
    const hand = details.getByRole("group", { name: "Sept paliers" });
    await expect(hand.getByRole("button")).toHaveCount(7);
    await expect(details).toHaveCSS("background-image", /home-one-piece/);
    await expect(details.getByRole("button", { name: "Fermer les paliers" })).toBeFocused();
    expect(await details.evaluate((element) => getComputedStyle(element, "::backdrop").backdropFilter)).toContain("blur(8px)");
    const bronze = hand.getByRole("button", { name: "Bronze · 1 · Débloqué" });
    await expect(bronze).toHaveAttribute("aria-pressed", "true");
    const info = details.locator(".reward-detail-info");
    const tierLabel = info.locator("strong");
    const population = info.locator(".reward-detail-population");
    const status = info.locator("p");
    await expect(tierLabel).toHaveText("Bronze · Nouveau");
    await expect(population).toHaveText(`${bronzeWinners} ${bronzeWinners === 1 ? "joueur" : "joueurs"}`);
    await expect(status).toHaveText(/^Débloqué le \d/);
    const [tierBox, populationBox, statusBox] = await Promise.all(
      [tierLabel, population, status].map((element) => element.boundingBox()),
    );
    expect(populationBox!.x).toBeGreaterThan(tierBox!.x);
    expect(populationBox!.y).toBeLessThan(tierBox!.y + tierBox!.height);
    expect(statusBox!.y).toBeGreaterThanOrEqual(tierBox!.y + tierBox!.height);
    await expect(bronze.locator(dot)).toBeVisible();
    await expect(bronze.locator(".reward-card-number")).toHaveText("1");
    const legendButton = hand.getByRole("button", { name: "Légende · 5 000 · Verrouillé" });
    const legend = legendButton.locator(".reward-card");
    await expect(legend.locator(".reward-card-number")).toHaveText("5 000");
    await expect(legend.locator("linearGradient stop")).toHaveCount(6);
    await expect(legend).toHaveAttribute("data-locked", "true");
    const featured = details.locator(".reward-featured .reward-card");
    expect((await featured.boundingBox())!.width).toBeGreaterThan((await bronze.boundingBox())!.width);
    await legendButton.click();
    await expect(legendButton).toHaveAttribute("aria-pressed", "true");
    await expect(featured.locator(".reward-card-number")).toHaveText("5 000");
    await expect(featured).toHaveAttribute("data-locked", "true");
    await expect(tierLabel).toHaveText("Légende");
    await expect(population).toHaveText("0 joueur");
    await expect(status).toHaveText("Verrouillé");
    for (const [width, height] of [[320, 568], [844, 390], [1280, 800]]) {
      await mobile.setViewportSize({ width, height });
      for (const card of await hand.getByRole("button").all()) await expect(card).toBeInViewport({ ratio: .95 });
      await mobile.screenshot({ path: testInfo.outputPath(`recompenses-eventail-${width}.png`) });
    }
    await mobile.setViewportSize({ width: 360, height: 640 });
    await bronze.click();
    await expect(featured.locator(".reward-card-number")).toHaveText("1");
    await mobile.screenshot({ path: testInfo.outputPath("recompenses-carte-au-premier-plan.png") });
    await expect.poll(async () => {
      const result = await mobile.request.get(`http://127.0.0.1:15301/api/players/${account.id}/rewards`);
      return (await result.json()).badges.find(({ category }: { category: string }) => category === "wins")?.unseen;
    }).toBe(false);
    await expect(bronze.locator(dot)).toBeVisible();
    await mobile.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
    await expect(category(mobile, "Victoires")).toBeFocused();
    await expect(category(mobile, "Victoires").locator(dot)).toHaveCount(0);
    await category(mobile, "Contre-Dutch").click();
    const counter = mobile.getByRole("dialog", { name: "Contre-Dutch", exact: true });
    await counter.getByRole("button", { name: "Fermer les paliers" }).click();
    await expect(counter).toHaveCount(0);

    await viewer.goto(`/joueurs/${account.id}`);
    await expect(panel(viewer)).toContainText("6 / 105 médailles débloquées");
    await expect(newRows(viewer).getByRole("button")).toHaveCount(5);
    await expect(panel(viewer).locator(dot)).toHaveCount(0);
    expect(await panel(viewer).evaluate((element) => element.nextElementSibling?.querySelector("h2")?.textContent))
      .toBe("Évolution de l’indice RN");
    const publicResponse = await viewer.request.get(`http://127.0.0.1:15301/api/players/${account.id}/rewards`);
    expect((await publicResponse.json()).badges.every((badge: object) => !Object.hasOwn(badge, "unseen") && !Object.hasOwn(badge, "round"))).toBe(true);
    await viewer.screenshot({ path: testInfo.outputPath("recompenses-profil-public.png"), fullPage: true });

    await mobile.getByRole("link", { name: "Retour à l’accueil" }).click();
    await expect(rewardHome(mobile).locator(dot)).toBeVisible();
    await mobile.getByRole("button", { name: "Mes stats", exact: true }).click();
    await expect(category(mobile, "Victoires").locator(dot)).toHaveCount(0);
    const remaining = ["Manches jouées", "Contre-Dutch", "Cartes défaussées", "+10", "Domination"];
    for (const [index, name] of remaining.entries()) {
      await category(mobile, name).click();
      const categoryDetails = mobile.getByRole("dialog", { name, exact: true });
      await expect.poll(async () => {
        const response = await mobile.request.get(`http://127.0.0.1:15301/api/players/${account.id}/rewards`);
        return (await response.json()).badges.filter(({ unseen }: { unseen: boolean }) => unseen).length;
      }).toBeLessThan(remaining.length - index);
      if (name === "Domination") {
        await expect(categoryDetails.getByText("Gagner avec 10 pts d’avance ou plus sur le 2ᵉ.")).toBeVisible();
        await mobile.screenshot({ path: testInfo.outputPath("recompense-domination-mobile.png") });
        await mobile.setViewportSize({ width: 1280, height: 800 });
        await mobile.screenshot({ path: testInfo.outputPath("recompense-domination-ordinateur.png") });
        await mobile.setViewportSize({ width: 360, height: 640 });
      }
      await categoryDetails.getByRole("button", { name: "Fermer les paliers" }).click();
    }
    await mobile.setViewportSize({ width: 1280, height: 800 });
    await mobile.screenshot({ path: testInfo.outputPath("recompenses-mes-stats.png"), fullPage: true });
    await mobile.getByRole("link", { name: "Retour à l’accueil" }).click();
    await expect(rewardHome(mobile).locator(dot)).toHaveCount(0);
    await mobile.reload();
    await expect(rewardHome(mobile).locator(dot)).toHaveCount(0);
    await expect(banner).toBeVisible();
    await host.getByRole("button", { name: "Manche suivante", exact: true }).click();
    await expect(host.getByRole("progressbar", { name: "Manche suivante dans" })).toBeVisible();
    await expect(banner).toBeVisible();
    await expect(host.getByRole("region", { name: "Distribution des cartes" })).toBeVisible();
    await expect(banner).toHaveCount(0);
    await host.goto("/recompenses");
    await expect(panel(host)).toContainText(`6 / ${medalTotal} médailles débloquées`);
    await expect(panel(host).locator(dot)).toHaveCount(0);
  } finally {
    await Promise.all([guest.close(), mobile.close(), viewer.close()]);
  }
});

test("le mode anonyme du Hub renouvelle les pseudos, icônes et RN à chaque manche", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(65_000);
  const guest = await browser.newPage({ baseURL });
  try {
    await fixDeckOrder(host);
    await host.setViewportSize({ width: 320, height: 640 });
    await signIn(host, "hoteAnonyme", true);
    await signIn(guest, "inviteAnonyme", true);
    for (const [page, label] of [[host, "Standard"], [guest, "Pokémon"]] as const) {
      const settings = await openSettings(page);
      await settings.getByRole("combobox", { name: "Thème" }).selectOption({ label });
      await settings.getByRole("button", { name: "Fermer les paramètres" }).click();
    }
    const anonymous = (page: Page) => page.getByRole("button", { name: "Partie anonyme" });
    await expect(anonymous(host)).toHaveCount(0);
    await expectCreateAlongside(host, host.locator(".home-identity"));
    await host.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    const hubName = "Hub de HoteAnonyme";
    await expect(host.getByRole("heading", { name: hubName })).toBeVisible();
    await join(guest, "HoteAnonyme");
    const players = guest.getByRole("list", { name: "Joueurs présents" });
    const chat = guest.getByRole("textbox", { name: "Message du Hub" });
    await chat.fill("Salut !");
    await chat.press("Enter");
    await expect(host.getByRole("log")).toContainText("InviteAnonyme");
    await Promise.all([showHubOptions(host), showHubOptions(guest)]);
    await anonymous(host).click();
    await expect(anonymous(host)).toHaveAttribute("aria-pressed", "true");
    await expect(anonymous(guest)).toHaveAttribute("aria-pressed", "true");
    await expect(guest.getByRole("heading", { name: hubName })).toBeVisible();
    await expect(players.locator(".lobby-player-name")).toHaveText(["HoteAnonyme", "InviteAnonyme"]);
    await expect(host.getByRole("log")).toContainText("InviteAnonyme");

    await game(host).click();
    const playerName = (page: Page, position = "bottom") => page.locator(`.position-${position} .player-name-text`);
    const avatar = (page: Page, position = "bottom") => {
      const seat = page.locator(`.position-${position}`);
      return Promise.all([
        seat.locator(".player-avatar-mini").getAttribute("style"),
        seat.locator("[data-avatar-mark]").getAttribute("data-avatar-mark"),
      ]);
    };
    const anonymousRating = /^(?:[45]\d|60)$/;
    const hostRating = host.locator(".position-bottom .table-rn");
    const guestViewOfHostRating = guest.locator(".position-top .table-rn");
    for (const page of [host, guest]) {
      await expect(page.locator(".game-table .player-avatar-mini")).toHaveCount(2);
      await expect(page.locator(".game-table .table-rn")).toHaveText([anonymousRating, anonymousRating]);
    }
    const firstRoundRating = await hostRating.innerText();
    await expect(guestViewOfHostRating).toHaveText(firstRoundRating);
    const hostAlias = await playerName(host).innerText();
    const guestAlias = await playerName(host, "top").innerText();
    expect(anonymousNames).toContain(hostAlias);
    expect(anonymousNames).toContain(guestAlias);
    expect(guestAlias).not.toBe(hostAlias);
    await expect(playerName(guest)).toHaveText(anonymousThemeName("pokemon", guestAlias));
    await expect(playerName(guest, "top")).toHaveText(anonymousThemeName("pokemon", hostAlias));
    const firstAvatar = await avatar(host);
    expect(await avatar(guest, "top")).toEqual(firstAvatar);
    await expectLocalTurn(guest, 20_000);
    await drawDeck(guest).click();
    await expect(host.getByRole("img", { name: `Carte tirée par ${guestAlias}, face cachée` })).toBeVisible();
    await guest.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(guest);
    await expectLocalTurn(host);
    await drawDeck(host).click();
    await host.getByRole("button", { name: "Remplacer la carte 1", exact: true }).click();
    for (const page of [host, guest]) {
      const ranking = page.getByRole("table", { name: "Classement cumulé" });
      await expect(ranking.locator(".ranking-rn .rn-badge")).toHaveText([anonymousRating, anonymousRating]);
      await expect(ranking.getByRole("rowheader", { name: /HoteAnonyme/ })).toBeVisible();
      await expect(ranking.getByRole("rowheader", { name: /InviteAnonyme/ })).toBeVisible();
      await expect(page.getByRole("region", { name: "Main de HoteAnonyme" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Main de InviteAnonyme" })).toBeVisible();
    }
    await host.getByRole("button", { name: "Manche suivante" }).click();
    for (const page of [host, guest]) {
      await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 9_000 });
      await expect(page.getByRole("img", { name: "En tête du classement" })).toHaveCount(0);
    }
    await expect(hostRating).toHaveText(anonymousRating);
    const secondRoundRating = await hostRating.innerText();
    expect(secondRoundRating).not.toBe(firstRoundRating);
    await expect(guestViewOfHostRating).toHaveText(secondRoundRating);
    const nextHostAlias = await playerName(host).innerText();
    const nextGuestAlias = await playerName(host, "top").innerText();
    expect(anonymousNames).toContain(nextHostAlias);
    expect(anonymousNames).toContain(nextGuestAlias);
    expect(nextHostAlias).not.toBe(hostAlias);
    expect(nextGuestAlias).not.toBe(guestAlias);
    expect(nextGuestAlias).not.toBe(nextHostAlias);
    await expect(playerName(guest)).toHaveText(anonymousThemeName("pokemon", nextGuestAlias));
    await expect(playerName(guest, "top")).toHaveText(anonymousThemeName("pokemon", nextHostAlias));
    const secondAvatar = await avatar(host);
    expect(secondAvatar).not.toEqual(firstAvatar);
    expect(await avatar(guest, "top")).toEqual(secondAvatar);

    await guest.reload();
    await expect(playerName(guest)).toHaveText(anonymousThemeName("pokemon", nextGuestAlias));
    await expect(playerName(guest, "top")).toHaveText(anonymousThemeName("pokemon", nextHostAlias));
    await expect(guestViewOfHostRating).toHaveText(secondRoundRating);
    expect(await avatar(guest, "top")).toEqual(secondAvatar);

    const guestSettings = await openSettings(guest);
    await expect(guestSettings.getByRole("button", { name: "Quitter la table" })).toBeVisible();
    await expect(guestSettings.getByRole("button", { name: /Gérer la table|Terminer la partie|Se déconnecter/ })).toHaveCount(0);
    await guestSettings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "Standard" });
    await guestSettings.getByRole("button", { name: "Fermer les paramètres" }).click();
    await expect(playerName(guest)).toHaveText(nextGuestAlias);
    await expect(playerName(guest, "top")).toHaveText(nextHostAlias);

    const settings = await openSettings(host);
    const accountButton = settings.getByRole("button", { name: "Mon compte", exact: true });
    const manage = settings.getByRole("button", { name: "Gérer la table" });
    const leave = settings.getByRole("button", { name: "Quitter la table" });
    const endGame = settings.getByRole("button", { name: "Terminer la partie" });
    await expect(settings.getByRole("button", { name: "Se déconnecter" })).toHaveCount(0);
    const [accountBox, manageBox, leaveBox] = await Promise.all(
      [accountButton, manage, leave].map((button) => button.boundingBox()));
    expect(accountBox!.y).toBeCloseTo(manageBox!.y, 0);
    expect(accountBox!.x + accountBox!.width).toBeLessThan(manageBox!.x);
    await settings.screenshot({ path: testInfo.outputPath("compte-et-gestion-cote-a-cote.png") });
    expect(manageBox!.y + manageBox!.height).toBeLessThan(leaveBox!.y);
    await expect(endGame).toHaveCount(0);

    await manage.click();
    const management = host.getByRole("dialog", { name: "Gérer la table" });
    await expect(management.getByRole("button", { name: `Retirer ${nextGuestAlias}` })).toBeVisible();
    await management.getByRole("button", { name: "Retour aux paramètres" }).click();
    await settings.getByRole("button", { name: "Fermer les paramètres" }).click();
    await leaveAndReadReport(host, guest);
    for (const page of [host, guest]) {
      await expect(page).toHaveURL(/\/bilans\//);
      await expect(ready(page)).toBeVisible();
      await expect(page.getByRole("group", { name: "Totaux" })).toContainText("2 joueurs");
    }
  } finally { await guest.close(); }
});

test("l’avatar Pixel Art reste éditable hors ligne et demande un choix après un conflit entre appareils", async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(60_000);
  const phone = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await phone.newPage();
  const desktop = await browser.newPage({ baseURL, viewport: { width: 1280, height: 800 } });
  const editor = (target: Page) => target.getByRole("region", { name: "Éditeur d’avatar" });
  const checkAvatarShape = async (target: Page) => {
    const identity = target.getByRole("region", { name: "Identité du joueur" }).locator(".player-avatar");
    await expect(identity).toHaveCSS("border-radius", "25%");
    for (const avatar of [identity.locator("img"), editor(target).getByRole("img", { name: "Aperçu de l’avatar", exact: true }),
      editor(target).getByRole("img", { name: "Aperçu à la taille du jeu", exact: true })]) {
      await expect(avatar).toHaveCSS("border-radius", "25%");
      await expect(avatar).toHaveCSS("image-rendering", "pixelated");
      await expect(avatar).toHaveJSProperty("naturalWidth", 12);
      await expect(avatar).toHaveJSProperty("naturalHeight", 12);
      const { width, height } = (await avatar.boundingBox())!;
      expect(width).toBeCloseTo(height);
    }
    await expect(editor(target).getByLabel("Grille de dessin 12 par 12")).toHaveCSS("border-radius", "0px");
  };
  const openAccount = async (target: Page) => {
    await (await openSettings(target)).getByRole("button", { name: "Mon compte" }).click();
    await expect(editor(target).getByRole("img", { name: "Aperçu de l’avatar", exact: true })).toBeVisible();
  };
  const saveButton = (target: Page) => editor(target).getByRole("button", { name: "Enregistrer", exact: true });
  try {
    await signIn(page, "PixelAppareils", true);
    await signIn(desktop, "PixelAppareils");
    await openAccount(page);
    await openAccount(desktop);
    const palette = editor(page).getByRole("group", { name: "Palette de 21 couleurs" });
    const cells = palette.getByRole("button");
    await expect(cells).toHaveCount(21);
    await expect(palette.getByRole("button", { name: "Bleu pétrole" })).toBeVisible();
    for (const [width, height] of [[360, 640], [360, 780], [360, 800], [780, 360]]) {
      await page.setViewportSize({ width, height });
      const bounds = await cells.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
      expect(new Set(bounds.map(({ y }) => y)).size).toBe(3);
      expect(bounds[1].left - bounds[0].right).toBeLessThanOrEqual(1.05);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await checkAvatarShape(page);
      await page.screenshot({ path: testInfo.outputPath(`avatar-${width}x${height}.png`), fullPage: true, scale: "css" });
    }
    await page.setViewportSize({ width: 360, height: 780 });
    await checkAvatarShape(desktop);
    await desktop.screenshot({ path: testInfo.outputPath("avatar-pc.png"), fullPage: true, scale: "css" });
    await phone.setOffline(true);
    await expect(page.getByText("Hors ligne", { exact: true })).toBeVisible();
    await checkAvatarShape(page);
    await expect(page.getByRole("button", { name: "Mon profil public" })).toBeDisabled();
    const board = editor(page).getByLabel("Grille de dessin 12 par 12");
    const preview = editor(page).getByRole("img", { name: "Aperçu de l’avatar", exact: true });
    const initial = await preview.getAttribute("src");
    await palette.getByRole("button", { name: "Bleu pétrole" }).click();
    await board.press("Space");
    await expect(preview).not.toHaveAttribute("src", initial!);
    await editor(page).getByRole("button", { name: "Annuler le trait" }).click();
    await expect(preview).toHaveAttribute("src", initial!);
    await editor(page).getByRole("button", { name: "Rétablir le trait" }).click();
    const local = await preview.getAttribute("src");
    await saveButton(page).click();
    await expect(page.getByText("Avatar enregistré.")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("avatar-hors-ligne.png"), fullPage: true, scale: "css" });
    const otherEditor = editor(desktop);
    await otherEditor.getByRole("button", { name: "Rose" }).click();
    await otherEditor.getByLabel("Grille de dessin 12 par 12").press("Space");
    const remoteSaved = desktop.waitForResponse((response) => response.url().endsWith("/api/account/avatar/pixels") && response.ok());
    await saveButton(desktop).click();
    await remoteSaved;
    await phone.setOffline(false);
    const conflict = editor(page).getByRole("group", { name: "Conflit entre appareils" });
    await expect(conflict).toBeVisible();
    await expect(conflict.getByRole("img", { name: "Mon dessin", exact: true })).toHaveAttribute("src", local!);
    await page.screenshot({ path: testInfo.outputPath("avatar-conflit.png"), fullPage: true, scale: "css" });
    const resolved = page.waitForResponse((response) => response.url().endsWith("/api/account/avatar/pixels") && response.ok());
    await conflict.getByRole("button", { name: "Utiliser mon dessin" }).click();
    await resolved;
    await expect(desktop.getByRole("region", { name: "Identité du joueur" }).locator("img")).toHaveAttribute("src", local!);
    await expect(conflict).toHaveCount(0);
  } finally { await phone.close(); await desktop.close(); }
});

test("le compte sur mobile valide le pseudo, remplace l’avatar et se déconnecte depuis les paramètres", async ({ page, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signIn(page, "profilMobile", true);
  await expect(page.locator(".home-identity")).toHaveText("ProfilMobile");
  const settings = await openSettings(page);
  const settingsAccount = settings.getByRole("button", { name: "Mon compte" });
  const settingsSignOut = settings.getByRole("button", { name: "Se déconnecter" });
  await expect(settingsAccount).not.toHaveCSS("background-color", "rgb(145, 59, 54)");
  await expect(settingsSignOut).toHaveCSS("background-color", "rgb(145, 59, 54)");
  await expect(settingsSignOut).toHaveCSS("color", "rgb(255, 255, 255)");
  const [accountBox, signOutBox] = await Promise.all([settingsAccount.boundingBox(), settingsSignOut.boundingBox()]);
  expect(accountBox!.width).toBeCloseTo(signOutBox!.width, 0);
  expect(accountBox!.y).toBeCloseTo(signOutBox!.y, 0);
  await settings.screenshot({ path: testInfo.outputPath("options-accueil-mobile.png") });
  await settingsAccount.click();
  const pseudo = page.getByLabel("Pseudo", { exact: true });
  const change = page.getByRole("button", { name: "Changer", exact: true });
  await expect(change).toBeDisabled();
  await pseudo.fill("Trop");
  await expect(change).toBeDisabled();
  await pseudo.fill("TropDeCaracteres123");
  await expect(change).toBeDisabled();
  await page.route("**/api/account/name-availability?name=PseudoPris", (route) => route.fulfill({
    headers: { "Access-Control-Allow-Origin": baseURL!, "Access-Control-Allow-Credentials": "true" },
    json: { available: false },
  }));
  await pseudo.fill("pseudoPris");
  await expect(page.getByText("Ce pseudo est déjà utilisé.")).toBeVisible();
  await expect(change).toBeDisabled();
  await pseudo.fill("nouveauMobile");
  await expect(change).toBeEnabled();
  await expect(change).toHaveCSS("background-color", "rgb(243, 222, 154)");
  const fieldBox = (await pseudo.boundingBox())!;
  const buttonBox = (await change.boundingBox())!;
  expect(buttonBox.x).toBeGreaterThan(fieldBox.x + fieldBox.width);
  expect(buttonBox.y).toBeCloseTo(fieldBox.y);
  await page.screenshot({ path: testInfo.outputPath("pseudo-mobile-disponible.png") });
  await change.click();
  await expect(pseudo).toHaveValue("NouveauMobile");
  await expect(change).toBeDisabled();

  const editor = page.getByRole("region", { name: "Éditeur d’avatar" });
  const avatar = page.getByRole("region", { name: "Identité du joueur" }).locator("img");
  await expect(editor.getByRole("group", { name: "Palette de 21 couleurs" }).getByRole("button")).toHaveCount(21);
  await expect(avatar).toHaveJSProperty("naturalWidth", 12);
  const initial = await avatar.getAttribute("src");
  await editor.getByRole("button", { name: "Aléatoire" }).click();
  await expect(avatar).toHaveAttribute("src", initial!);
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/account/avatar/pixels") && response.ok());
  await editor.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await saved;
  await expect(avatar).not.toHaveAttribute("src", initial!);
  const generated = await avatar.getAttribute("src");
  await page.screenshot({ path: testInfo.outputPath("pixel-art-mon-compte-mobile.png"), fullPage: true });
  await page.reload();
  await expect(avatar).toHaveAttribute("src", generated!);
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  await page.getByRole("link", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Classement", exact: true }).click();
  const directory = page.getByRole("table", { name: "Classement des joueurs" });
  const profileRow = directory.getByRole("row").filter({ has: page.getByRole("link", { name: "NouveauMobile", exact: true }) });
  for (const sort of ["Nom", "RN", "Manches", "Rang"]) {
    await directory.getByRole("button", { name: sort, exact: true }).click();
    await expect(profileRow.locator(".directory-position")).toHaveText("-");
  }
  await page.screenshot({ path: testInfo.outputPath("classement-sans-rang.png"), fullPage: true });
  await page.getByRole("link", { name: "Retour à l’accueil" }).click();
  await openSettings(page);
  await settingsSignOut.click();
  await expect(login(page)).toBeVisible();
  await playAsGuest(page).click();
  await expect(guestIdentity(page)).toBeVisible();
  await openSettings(page);
  await expect(settingsSignOut).toHaveCount(0);
});

test("les invitations partent du Hub créé et respectent la disponibilité et les refus", async ({ page: inviter, browser, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  await fixDeckOrder(inviter);
  const [guest, decline, busy] = await Promise.all(Array.from({ length: 3 }, () => browser.newPage({ baseURL })));
  const server = "http://127.0.0.1:15301";
  const dialog = (page: Page) => page.getByRole("dialog", { name: "Invitation à un Hub" });
  const list = inviter.getByRole("list", { name: "Liste d’amis" });
  const systemChat = inviter.getByRole("log", { name: "Messages du Hub" }).locator(".chat-system strong");
  try {
    await observeAudio(inviter);
    await observeAudio(guest);
    for (const [page, name] of [[inviter, "HoteInvitation"], [guest, "InviteEnAttente"],
      [decline, "InviteQuiRefuse"], [busy, "InviteEnPartie"]] as const) await signIn(page, name, true);
    const id = async (page: Page) => {
      const response = await page.request.get(`${server}/api/session`);
      expect(response.ok()).toBe(true);
      return (await response.json()).account.id as string;
    };
    await expect.poll(() => inviter.evaluate(async () => {
      const moduleUrl = "/src/network/socket.ts";
      const { socket } = await import(moduleUrl);
      const activity = await socket.timeout(2_000).emitWithAck("home:activity", undefined);
      return activity.onlinePlayers;
    })).toBe(4);
    const hostId = await id(inviter);
    for (const friend of [guest, decline, busy]) {
      const request = await inviter.request.post(`${server}/api/friends/${await id(friend)}`,
        { headers: { Origin: baseURL! }, data: { action: "request" } });
      expect(request.ok()).toBe(true);
      const accept = await friend.request.post(`${server}/api/friends/${hostId}`,
        { headers: { Origin: baseURL! }, data: { action: "accept" } });
      expect(accept.ok()).toBe(true);
    }
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(list.getByRole("link")).toHaveCount(3);
    const homeTile = list.getByRole("listitem").filter({ hasText: "InviteEnAttente" });
    const homeLink = homeTile.getByRole("link");
    const homeBox = await homeTile.boundingBox();
    await expect(homeLink).toHaveCSS("text-decoration-line", "none");
    await homeTile.hover({ position: { x: 2, y: 12 } });
    await expect(homeTile).toHaveCSS("filter", "brightness(1.09)");
    await expect(homeLink).toHaveCSS("text-decoration-line", "none");
    await expect(homeLink).toHaveCSS("cursor", "pointer");
    expect(await homeTile.boundingBox()).toEqual(homeBox);
    await inviter.screenshot({ path: testInfo.outputPath("tuile-ami-accueil-survolee.png") });
    await homeTile.click({ position: { x: 2, y: 12 } });
    await expect(inviter.getByRole("heading", { name: "Profil public" })).toBeVisible();
    await inviter.getByRole("link", { name: "Retour à l’accueil" }).click();
    await expect(inviter.getByRole("button", { name: "Demandes d’amitié" })).toBeVisible();
    await guest.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await expect(guest.getByRole("heading", { name: "Hub de InviteEnAttente" })).toBeVisible();

    await busy.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await showHubOptions(busy);
    const privateHub = busy.getByRole("button", { name: "Hub privé" });
    await privateHub.click();
    await expect(privateHub).toHaveAttribute("aria-pressed", "true");
    await busy.getByRole("button", { name: "Ajouter un bot" }).click();
    await game(busy).click();
    const playingCard = list.getByRole("listitem").filter({ hasText: "InviteEnPartie" });
    await expect(playingCard.getByRole("link")).toHaveAccessibleDescription("En partie");
    await expect(playingCard).toHaveCSS("background-color", "rgb(38, 91, 65)");
    expect(await heardCues(inviter)).toEqual([]);
    await decline.evaluate(() => window.dispatchEvent(new Event("offline")));
    await decline.context().setOffline(true);
    await expect(list.getByRole("listitem").filter({ hasText: "InviteQuiRefuse" })
      .getByRole("link")).toHaveAccessibleDescription("Hors ligne");

    await inviter.setViewportSize({ width: 390, height: 760 });
    await inviter.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    const heading = "Hub de HoteInvitation";
    await expect(inviter.getByRole("heading", { name: heading })).toBeVisible();
    await expect(list).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(0);
    await expect(inviter.getByRole("region", { name: "Amis", exact: true }).locator("header button")).toHaveCount(0);
    const guestTile = list.getByRole("button", { name: /^InviteEnAttente/ });
    const offlineCard = list.getByRole("listitem").filter({ hasText: "InviteQuiRefuse" });
    const declineTile = offlineCard.getByRole("button");
    await expect(declineTile).toBeDisabled();
    await expect(playingCard.getByRole("button")).toBeDisabled();
    await expect(offlineCard).toHaveCSS("background-color", "rgb(203, 208, 213)");
    await offlineCard.hover({ position: { x: 2, y: 12 } });
    await expect(offlineCard).toHaveCSS("filter", "none");
    await offlineCard.click({ position: { x: 2, y: 12 } });
    const inviteTile = list.getByRole("listitem").filter({ hasText: "InviteEnAttente" });
    await expect(guestTile).toHaveCSS("text-decoration-line", "none");
    await inviteTile.dblclick({ position: { x: 2, y: 12 } });
    await expect(dialog(guest)).toContainText("HoteInvitation");
    await expect(guestTile).toHaveAccessibleDescription("Invitation envoyée");
    await expect(guestTile).toBeDisabled();
    await inviteTile.click({ position: { x: 2, y: 12 } });
    await expect(inviteTile).toHaveCSS("filter", "none");
    await expect(guestTile.locator("[data-state='sent']")).toBeVisible();
    await expect(systemChat.getByText("Invitation envoyée à InviteEnAttente.", { exact: true })).toHaveCount(1);
    await expect(inviter.locator("dialog[open]")).toHaveCount(0);
    await inviter.screenshot({ path: testInfo.outputPath("amis-invitation-envoyee.png") });
    await expect(dialog(decline)).not.toBeVisible();
    await decline.context().setOffline(false);
    await decline.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(declineTile).toBeEnabled({ timeout: 12_000 });
    await declineTile.click();
    await expect(dialog(decline)).toContainText("HoteInvitation");
    await expect.poll(() => heardCues(inviter)).toEqual(["friend-online.mp3"]);
    await expect.poll(() => heardCues(guest)).toEqual(["friend-invitation.mp3"]);
    await expect(dialog(busy)).not.toBeVisible();
    const onlineFriends = inviter.getByRole("dialog", { name: "Amis connectés" });
    const refusedFriend = onlineFriends.getByRole("button", { name: "Inviter InviteQuiRefuse" });
    await dialog(guest).getByRole("button", { name: "Rejoindre le Hub" }).click();
    await expect(guestTile).toHaveCount(0);
    await expect(guest.getByRole("heading", { name: heading })).toBeVisible();
    await expect(guest.getByRole("list", { name: "Liste d’amis" }).getByRole("button", { name: /^HoteInvitation/ })).toHaveCount(0);
    await expect(guest.getByRole("log", { name: "Messages du Hub" }).locator(".chat-system strong")
      .getByText("Invitation envoyée à InviteEnAttente.", { exact: true })).toHaveCount(1);
    await expect(systemChat.getByText("Invitation annulée pour InviteEnAttente.", { exact: true })).toHaveCount(0);
    await inviter.screenshot({ path: testInfo.outputPath("ami-arrive-dans-le-hub.png") });
    await dialog(decline).getByRole("button", { name: "Refuser" }).click();
    await expect(declineTile).toHaveAccessibleDescription("Invitation refusée");
    await expect(declineTile).toBeDisabled();
    await expect(offlineCard.locator("[data-state='refused']")).toBeVisible();
    await expect(systemChat.getByText("Invitation refusée par InviteQuiRefuse.", { exact: true })).toHaveCount(1);
    await expect(inviter.locator("dialog[open]")).toHaveCount(0);
    await inviter.screenshot({ path: testInfo.outputPath("amis-invitation-refusee.png") });
    await expect(guest.getByRole("log", { name: "Messages du Hub" }).locator(".chat-system strong")
      .getByText("Invitation refusée par InviteQuiRefuse.", { exact: true })).toHaveCount(1);
    await guest.getByRole("button", { name: "Quitter le hub", exact: true }).click();
    await expect(guest.getByRole("button", { name: "Créer un Hub", exact: true })).toBeVisible();
    await expect(guest.locator("dialog[open]")).toHaveCount(0);
    await expect(guestTile).toBeEnabled();
    await expect(guestTile.locator(".player-avatar")).toBeVisible();
    await expect(guest.getByRole("list", { name: "Liste d’amis" }).getByRole("link", { name: /^HoteInvitation/ })).toBeVisible();
    await inviter.screenshot({ path: testInfo.outputPath("ami-revient-dans-la-liste.png") });
    await join(guest, "HoteInvitation");
    await expect(guestTile).toHaveCount(0);
    await expect(dialog(decline)).not.toBeVisible();
    await expect(inviter.getByRole("list", { name: "Joueurs présents" }).locator("li > :is(strong, .lobby-player-name)"))
      .toHaveText(["HoteInvitation", "InviteEnAttente"]);
    for (const [page, own, other] of [[inviter, "HoteInvitation", "InviteEnAttente"], [guest, "InviteEnAttente", "HoteInvitation"]] as const) {
      const roster = page.getByRole("list", { name: "Joueurs présents" });
      const ownTile = roster.getByRole("listitem").filter({ hasText: own });
      await ownTile.click({ position: { x: 2, y: 12 } });
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      await expect(ownTile).toHaveCSS("filter", "none");
      const otherTile = roster.getByRole("listitem").filter({ hasText: other });
      await expect(otherTile.getByRole("link", { name: other })).toHaveCSS("text-decoration-line", "none");
      await otherTile.click({ position: { x: 2, y: 12 } });
      await expect(page.getByRole("heading", { name: "Profil public" })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`profil-depuis-tuile-${own}.png`) });
      await page.getByRole("link", { name: "Retour à la table" }).click();
      await expect(roster.getByRole("listitem")).toHaveCount(2);
    }
    await expect(decline.getByRole("button", { name: "Créer un Hub", exact: true })).toBeVisible();
    const declineList = decline.getByRole("list", { name: "Liste d’amis" });
    await expect(declineList.getByRole("link", { name: /HoteInvitation/ })).toHaveAccessibleDescription("En ligne");
    await Promise.all([showHubOptions(inviter), showHubOptions(guest)]);
    await inviter.getByRole("button", { name: "Hub privé" }).click();
    await expect(guest.getByRole("button", { name: "Hub privé" })).toHaveAttribute("aria-pressed", "true");
    await game(inviter).click();
    await expect(declineList.getByRole("link", { name: /HoteInvitation/ })).toHaveAccessibleDescription("En partie");

    await expectLocalTurn(guest, 20_000);
    await drawDeck(guest).click();
    await guest.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(guest);
    await expectLocalTurn(inviter);
    await drawDeck(inviter).click();
    await discardDrawn(inviter);
    await expect(inviter.locator(".round-results")).toBeVisible();
    await inviter.getByRole("button", { name: "Ajouter des amis" }).click();
    await expect(onlineFriends.getByRole("button", { name: "Inviter InviteEnPartie" })).toBeDisabled();
    await expect(refusedFriend).toBeEnabled({ timeout: 31_000 });
    await refusedFriend.click();
    await expect(refusedFriend).toHaveAccessibleDescription("Invitation envoyée");
    await inviter.getByRole("button", { name: "Fermer · Amis connectés" }).click();
    await dialog(decline).getByRole("button", { name: "Rejoindre le Hub" }).click();
    await expect(decline.getByText("Tu entreras en jeu à la prochaine manche.")).toBeVisible();
    await expect(guest.getByRole("complementary", { name: "Joueurs en attente" })).toContainText("InviteQuiRefuse");
    await inviter.getByRole("button", { name: "Manche suivante" }).click();
    await expect(decline.getByRole("region", { name: "Distribution des cartes" })).toBeVisible();
  } finally {
    await Promise.all([guest.close(), decline.close(), busy.close()]);
  }
});

test("accepter un autre Hub annonce l’annulation dans le chat et restaure l’avatar", async ({ page: host, browser, baseURL }, testInfo) => {
  const [firstHost, friend] = await Promise.all([browser.newPage({ baseURL }), browser.newPage({ baseURL })]);
  const server = "http://127.0.0.1:15301";
  const dialog = friend.getByRole("dialog", { name: "Invitation à un Hub" });
  const chat = host.getByRole("log", { name: "Messages du Hub" }).locator(".chat-system strong");
  const tile = (page: Page) => page.getByRole("list", { name: "Liste d’amis" }).getByRole("button", { name: /^AmiDoubleHub/ });
  try {
    await host.setViewportSize({ width: 390, height: 844 });
    const id = async (page: Page) => (await (await page.request.get(server + "/api/session")).json()).account.id as string;
    for (const [page, name] of [[host, "HoteAnnulation"], [firstHost, "HotePrioritaire"], [friend, "AmiDoubleHub"]] as const) {
      await signIn(page, name, true);
    }
    const friendId = await id(friend);
    for (const page of [firstHost, host]) {
      expect((await page.request.post(`${server}/api/friends/${friendId}`,
        { headers: { Origin: baseURL! }, data: { action: "request" } })).ok()).toBe(true);
      expect((await friend.request.post(`${server}/api/friends/${await id(page)}`,
        { headers: { Origin: baseURL! }, data: { action: "accept" } })).ok()).toBe(true);
      await page.getByRole("button", { name: "Créer un Hub" }).click();
      await tile(page).click();
      await expect(tile(page).locator("[data-state='sent']")).toBeVisible();
    }
    await expect(dialog).toContainText("HotePrioritaire");
    await dialog.getByRole("button", { name: "Rejoindre le Hub" }).click();
    await expect(friend.getByRole("heading", { name: "Hub de HotePrioritaire" })).toBeVisible();
    await expect(dialog).not.toBeVisible();
    await expect(chat).toHaveText(["Invitation envoyée à AmiDoubleHub.", "Invitation annulée pour AmiDoubleHub."]);
    await expect(tile(host).locator(".player-avatar")).toBeVisible();
    await expect(tile(host)).toBeEnabled();
    await expect(host.locator("dialog[open]")).toHaveCount(0);
    await host.screenshot({ path: testInfo.outputPath("amis-invitation-annulee.png") });
  } finally { await Promise.all([firstHost.close(), friend.close()]); }
});

test("sept invitations restent valides en jeu et les acceptations concurrentes s’arrêtent à six humains", async ({ baseURL }) => {
  const server = "http://127.0.0.1:15301";
  const contexts: APIRequestContext[] = [];
  const sockets: Socket[] = [];
  async function connectAccount(handle: string) {
    const api = await request.newContext({ baseURL: server, extraHTTPHeaders: { Origin: baseURL! } });
    contexts.push(api);
    const registered = await api.post("/api/accounts", { data: { handle, password } });
    expect(registered.ok()).toBe(true);
    const { account } = await registered.json() as { account: { id: string } };
    const cookie = (await api.storageState()).cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
    const socket = io(server, { autoConnect: false, extraHeaders: { Origin: baseURL!, Cookie: cookie },
      auth: { buildRevision: "abcdef0123456789abcdef0123456789abcdef01" }, reconnection: false });
    sockets.push(socket);
    const invitations: FriendHubInvitation[] = [];
    const closed = new Set<string>();
    socket.on("hub:friend-invitation", (invitation: FriendHubInvitation) => invitations.push(invitation));
    socket.on("hub:friend-invitation-closed", (id: string) => closed.add(id));
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
      socket.connect();
    });
    return { api, id: account.id, socket, invitations, closed };
  }
  async function create(socket: Socket) {
    const created = new Promise<HubMembership>((resolve) => socket.once("hub:created", resolve));
    socket.emit("hub:create", {});
    return (await created).hub;
  }
  try {
    const host = await connectAccount("HoteFileSix");
    const other = await connectAccount("AutreInvitation");
    const guests = [];
    for (const suffix of ["A", "B", "C", "D", "E", "F", "G"]) guests.push(await connectAccount(`InviteFile${suffix}`));
    for (const [sender, targets] of [[host, guests], [other, guests.slice(-1)]] as const) {
      for (const guest of targets) {
        expect((await sender.api.post(`/api/friends/${guest.id}`, { data: { action: "request" } })).ok()).toBe(true);
        expect((await guest.api.post(`/api/friends/${sender.id}`, { data: { action: "accept" } })).ok()).toBe(true);
      }
    }

    await expect.poll(async () => {
      const { friends }: FriendsList = await (await host.api.get("/api/friends")).json();
      return friends.filter(({ online }) => online).length;
    }).toBe(guests.length);
    expect(await host.socket.timeout(5_000).emitWithAck("hub:invite-friends", { ids: [guests[0].id] }))
      .toEqual({ error: "Crée un Hub avant d’inviter tes amis." });
    let hub = await create(host.socket);
    const otherHub = await create(other.socket);
    const humanCounts: number[] = [];
    host.socket.on("hub:state", (state: Hub) => {
      hub = state;
      humanCounts.push(state.players.filter(({ isBot }) => !isBot).length);
    });
    expect(await host.socket.timeout(5_000).emitWithAck("hub:invite-friends", { hubId: hub.id, ids: guests.map(({ id }) => id) })).toEqual({});
    const first = guests.at(-1)!;
    expect(await other.socket.timeout(5_000).emitWithAck("hub:invite-friends", { hubId: otherHub.id, ids: [first.id] })).toEqual({});
    await expect.poll(() => guests.map(({ invitations }) => invitations.length)).toEqual([1, 1, 1, 1, 1, 1, 2]);

    for (let count = 2; count <= 6; count++) {
      host.socket.emit("hub:add-bot", { hubId: hub.id });
      await expect.poll(() => hub.players.length).toBe(count);
    }
    const cardCounts = Object.fromEntries(hub.players.map(({ id }) => [id, 4]));
    expect(await host.socket.timeout(5_000).emitWithAck("hub:start", { hubId: hub.id, cardCounts,
      variants: hub.variants, endThreshold: hub.endThreshold })).toBe(true);
    await expect.poll(() => hub.gameStarted).toBe(true);
    expect(guests.every(({ closed }) => closed.size === 0)).toBe(true);

    const accept = ({ socket, invitations }: typeof first) =>
      socket.timeout(5_000).emitWithAck("hub:friend-invitation-decision", { id: invitations[0].id, accept: true }) as Promise<FriendHubResponse>;
    expect(await accept(first)).toEqual({});
    await expect.poll(() => first.closed.has(first.invitations[1].id)).toBe(true);
    const replies = await Promise.all(guests.slice(0, -1).map(accept));
    expect(replies.filter(({ error }) => !error)).toHaveLength(4);
    expect(replies.filter(({ invalidated }) => invalidated)).toHaveLength(2);
    await expect.poll(() => guests.every(({ closed, invitations }) => closed.has(invitations[0].id))).toBe(true);
    expect(Math.max(...humanCounts)).toBe(6);
    expect(hub.players.filter(({ isBot }) => isBot)).toHaveLength(5);
    expect(hub.players.filter(({ waitingForBot }) => waitingForBot)).toHaveLength(5);
    expect(hub.initialCardCounts).toEqual(cardCounts);
    const cancelled = guests[replies.findIndex(({ invalidated }) => invalidated)];
    expect((await host.socket.timeout(5_000).emitWithAck("hub:invite-friends", { hubId: hub.id, ids: [cancelled.id] })).error).toBeTruthy();

    host.socket.emit("hub:round-results", { hubId: hub.id, gameNumber: 1, roundNumber: 1 });
    await expect.poll(() => hub.players.filter(({ waitingForBot, isBot }) => waitingForBot || isBot).length).toBe(0);
    expect(hub.players).toHaveLength(6);
    first.socket.emit("hub:leave", {});
    await expect.poll(() => hub.players.length).toBe(5);
    expect(cancelled.invitations).toHaveLength(1);
    expect(await host.socket.timeout(5_000).emitWithAck("hub:invite-friends", { hubId: hub.id, ids: [cancelled.id] })).toEqual({});
    await expect.poll(() => cancelled.invitations.length).toBe(2);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await Promise.all(contexts.map((api) => api.dispose()));
  }
});

test("un Hub plein répartit la hauteur entre le chat, les amis et les demandes", async ({ page: host, baseURL }, testInfo) => {
  const server = "http://127.0.0.1:15301";
  const sampleFriends: FriendsList["friends"] = Array.from({ length: 12 }, (_, i) => ({
    id: `98e11000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `AmiEnLigne${i + 1}`,
    rating: 100 + i, avatarPhotoId: null, avatarStyle: i, online: true, playing: false,
  }));
  await host.route(/\/api\/(?:account\/summary|friends)$/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const directory = { friends: sampleFriends, incoming: [] };
    await route.fulfill({ response, json: route.request().url().endsWith("/summary") ? { ...data, friends: directory } : directory });
  });

  const applicants: Socket[] = [];
  const frame = host.locator(".home-content");
  const friends = host.getByRole("list", { name: "Liste d’amis" });
  const queue = host.getByRole("list", { name: "Demandes d’admission" });
  const log = host.getByRole("log", { name: "Messages du Hub" });
  const composer = host.getByRole("textbox", { name: "Message du Hub" });
  const send = host.getByRole("button", { name: "Envoyer", exact: true });
  const start = game(host);
  const metrics = () => frame.evaluate((root) => {
    const chat = root.querySelector<HTMLElement>(".chat-log")!;
    const friendList = root.querySelector<HTMLElement>(".home-friends-list")!;
    const admissions = root.querySelector<HTMLElement>(".admission-queue")!;
    return {
      scroll: root.scrollHeight - root.clientHeight, width: root.scrollWidth - root.clientWidth,
      chat: chat.clientHeight, font: getComputedStyle(chat).fontSize, chatFloor: parseFloat(getComputedStyle(chat).minHeight),
      friends: friendList.clientHeight, friendRow: friendList.firstElementChild!.getBoundingClientRect().height,
      requests: admissions.clientHeight, requestRow: admissions.firstElementChild!.getBoundingClientRect().height,
    };
  });

  try {
    await host.setViewportSize({ width: 1280, height: 900 });
    await signIn(host, "HoteCompact", true);
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await showHubOptions(host);
    await host.getByRole("button", { name: "Hub Privé" }).click();
    const add = host.getByRole("button", { name: "Ajouter un bot" });
    const players = host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem");
    for (let count = 2; count <= 6; count++) {
      await add.click();
      await expect(players).toHaveCount(count);
    }
    await expect(add).toBeDisabled();
    await expect(friends.getByRole("listitem")).toHaveCount(sampleFriends.length);
    const hubId = await host.evaluate(async () => {
      const path = "/src/network/hubSession.ts";
      const { readHubSession } = await import(/* @vite-ignore */ path);
      return readHubSession().hubId;
    });
    await Promise.all(Array.from({ length: 12 }, async () => {
      const applicant = io(server, { autoConnect: false, reconnection: false,
        auth: { buildRevision: "abcdef0123456789abcdef0123456789abcdef01" } });
      applicants.push(applicant);
      const guestToken = randomBytes(32).toString("hex");
      const response = await host.request.post(server + "/api/guest", { headers: { Origin: baseURL! }, data: { token: guestToken } });
      expect(response.ok()).toBe(true);
      await new Promise<void>((resolve, reject) => {
        applicant.once("connect_error", reject);
        applicant.once("connect", () => { applicant.emit("hub:join", { hubId, guestToken }); resolve(); });
        applicant.connect();
      });
    }));
    await expect(queue.getByRole("listitem")).toHaveCount(12);
    await expect(log.locator("li")).toHaveCount(12);
    const desktop = await metrics();
    expect(desktop).toMatchObject({ scroll: 0, width: 0, friends: 78, requests: 78, friendRow: 28, requestRow: 28 });
    await host.screenshot({ path: testInfo.outputPath("hub-prive-plein-ordinateur.png") });

    await host.setViewportSize({ width: 390, height: 844 });
    await expect(start).toBeInViewport({ ratio: 1 });
    const mobile = await metrics();
    expect(mobile.scroll).toBeLessThanOrEqual(1);
    expect(mobile.chat).toBeLessThan(desktop.chat);
    expect(mobile).toMatchObject({ width: 0, friends: 76, requests: 78, friendRow: 28, requestRow: 28 });
    await host.screenshot({ path: testInfo.outputPath("hub-prive-plein-mobile.png") });

    await host.setViewportSize({ width: 360, height: 550 });
    await expect.poll(async () => (await metrics()).requests).toBeLessThan(mobile.requests);
    const compact = await metrics();
    expect(compact).toMatchObject({ width: 0, font: mobile.font, friendRow: 28, requestRow: 28 });
    expect(compact.chat).toBeGreaterThanOrEqual(Math.floor(compact.chatFloor) - 2);
    expect(compact.chat).toBeLessThanOrEqual(Math.ceil(compact.chatFloor));
    expect(compact.friends).toBeGreaterThanOrEqual(28);
    expect(compact.requests).toBeGreaterThanOrEqual(28);
    await queue.evaluate((list) => { list.scrollTop = list.scrollHeight; });
    await expect.poll(() => queue.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
    await queue.evaluate((list) => { list.scrollTop = 0; });
    await start.scrollIntoViewIfNeeded();
    await expect(start).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("hub-prive-petit-ecran.png") });

    await host.setViewportSize({ width: 390, height: 844 });
    await composer.fill("Message avec clavier ouvert");
    await host.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", { configurable: true, value: 360 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect(host.locator(".home-page")).toHaveCSS("height", "360px");
    await expect.poll(async () => (await metrics()).requests).toBe(28);
    await expect.poll(async () => (await metrics()).friends).toBe(28);
    await expect(composer).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await metrics()).scroll).toBeGreaterThan(0);
    await expect(log.locator("li")).toHaveCount(12);
    await host.screenshot({ path: testInfo.outputPath("hub-chat-clavier-simule.png"), clip: { x: 0, y: 0, width: 390, height: 360 } });
    await send.click();
    await expect(log).toContainText("Message avec clavier ouvert");
    await host.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, "height");
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect.poll(async () => (await metrics()).scroll).toBeLessThanOrEqual(1);
    await expect.poll(async () => (await metrics()).requests).toBe(78);
    await expect.poll(async () => (await metrics()).friends).toBe(76);
    await expect(log.locator("li")).toHaveCount(13);

    await host.getByRole("button", { name: "Hub Privé" }).click();
    await expect(queue).toHaveCount(0);
    await expect.poll(async () => log.evaluate((element) => element.clientHeight)).toBeGreaterThan(mobile.chat);
    await expect(start).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("hub-public-plein-options-mobile.png") });
  } finally {
    applicants.forEach((applicant) => applicant.disconnect());
  }
});

test("les invitations et demandes suivent le Hub lors du transfert et les modales s’affichent successivement", async ({ page: host, browser, baseURL }, testInfo) => {
  const [successor, invitee, otherHost, applicant] = await Promise.all(Array.from({ length: 4 }, () => browser.newPage({ baseURL })));
  const server = "http://127.0.0.1:15301";
  const modal = invitee.getByRole("dialog", { name: "Invitation à un Hub" });
  const friendsPanel = (page: Page) => page.getByRole("list", { name: "Liste d’amis" });
  const roster = (page: Page) => page.getByRole("list", { name: "Joueurs présents" });
  const chat = successor.getByRole("log", { name: "Messages du Hub" });
  const systemChat = chat.locator(".chat-system strong");
  const waiting = successor.getByRole("status").filter({ hasText: "En attente du lancement" });
  const quit = successor.getByRole("button", { name: "Quitter le hub", exact: true });
  const queue = successor.getByRole("list", { name: "Demandes d’admission" });
  const successorSetting = (name: string) => successor.getByRole("button", { name, exact: true });
  async function sendInvitation(page: Page) {
    const tile = friendsPanel(page).getByRole("button", { name: /^InviteFileHub/ });
    await tile.click();
    await expect(tile).toHaveAccessibleDescription("Invitation envoyée");
  }
  try {
    const id = async (page: Page) => (await (await page.request.get(server + "/api/session")).json()).account.id as string;
    for (const [page, name] of [[host, "HoteTransfert"], [successor, "NouvelHote"], [invitee, "InviteFileHub"], [otherHost, "AutreHote"]] as const)
      await signIn(page, name, true);
    const inviteeId = await id(invitee);
    for (const page of [host, successor, otherHost]) {
      expect((await page.request.post(`${server}/api/friends/${inviteeId}`,
        { headers: { Origin: baseURL! }, data: { action: "request" } })).ok()).toBe(true);
      expect((await invitee.request.post(`${server}/api/friends/${await id(page)}`,
        { headers: { Origin: baseURL! }, data: { action: "accept" } })).ok()).toBe(true);
    }

    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await join(successor, "HoteTransfert");
    await expect(roster(host).getByRole("listitem")).toHaveCount(2);
    await expect(successor.getByRole("region", { name: "Amis", exact: true })).toHaveCount(0);
    await expect(successor.locator(".lobby-panel + .home-friends")).toHaveCount(0);
    await expect(successor.getByRole("button", { name: "Ajouter un bot" })).toHaveCount(0);
    await expect(roster(successor).getByRole("button")).toHaveCount(0);
    await expect(game(successor)).toHaveCount(0);
    await expect(waiting).toHaveText("En attente du lancement");
    await expect(successor.getByRole("button", { name: "En attente du lancement" })).toHaveCount(0);
    await expect(quit).toBeVisible();

    await Promise.all([showHubOptions(host), showHubOptions(successor)]);
    await host.getByRole("button", { name: "Hub Amis", exact: true }).click();
    await expect(successorSetting("Hub Amis")).toHaveAttribute("aria-pressed", "true");
    await expect(successorSetting("Hub Amis")).toBeDisabled();
    await host.getByRole("button", { name: "Hub Amis", exact: true }).click();
    await host.getByRole("button", { name: "Hub privé" }).click();
    await expect(successorSetting("Hub Privé")).toHaveAttribute("aria-pressed", "true");
    await expect(successor.getByText("Aucune demande en attente", { exact: true })).toBeVisible();
    await Promise.all([showHubOptions(host, false), showHubOptions(successor, false)]);
    await host.getByRole("button", { name: "6 cartes", exact: true }).click();
    await expect(successorSetting("6 cartes")).toHaveAttribute("aria-pressed", "true");
    await expect(successorSetting("6 cartes")).toBeDisabled();
    await Promise.all([showHubOptions(host), showHubOptions(successor)]);
    await host.getByRole("button", { name: "Bot standard", exact: true }).click();
    await host.getByRole("button", { name: "Ajouter un bot" }).click();
    await expect(successorSetting("Hub Privé")).toHaveAttribute("aria-pressed", "true");
    await expect(successorSetting("Hub Privé")).toBeDisabled();
    await expect(successorSetting("Bot expert")).toBeDisabled();
    await expect(successor.getByRole("slider", { name: "Fin de partie" })).toBeDisabled();
    await expect(roster(successor).getByRole("img", { name: "Bot", exact: true })).toHaveCount(1);
    await expect(roster(successor).getByRole("button")).toHaveCount(0);
    await openAsGuest(applicant);
    const applicantName = await guestIdentity(applicant).innerText();
    await join(applicant, "HoteTransfert");
    await expect(host.getByRole("button", { name: `Accepter ${applicantName}` })).toBeVisible();
    await expect(queue.locator("li strong")).toHaveText([applicantName]);
    await expect(queue.getByRole("button")).toHaveCount(0);
    await expect(systemChat.getByText(`${applicantName} demande à rejoindre le Hub.`, { exact: true })).toHaveCount(1);
    const outgoing = await successor.evaluate(async (friendId) => {
      const socketModule = "/src/network/socket.ts";
      const sessionModule = "/src/network/hubSession.ts";
      const { socket } = await import(/* @vite-ignore */ socketModule);
      const { readHubSession } = await import(/* @vite-ignore */ sessionModule);
      return socket.timeout(5_000).emitWithAck("hub:invite-friends", { hubId: readHubSession().hubId, ids: [friendId] });
    }, inviteeId);
    expect(outgoing).toEqual({ error: "Les invitations sont indisponibles pour ce Hub." });
    await expect(modal).toHaveCount(0);
    await sendInvitation(host);
    await expect(modal).toContainText("HoteTransfert");
    await expect(systemChat.getByText("Invitation envoyée à InviteFileHub.", { exact: true })).toHaveCount(1);
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await successor.setViewportSize(viewport);
      await expectScreenFits(successor);
      expect((await quit.boundingBox())!.width).toBeCloseTo((await successor.locator(".lobby-actions").boundingBox())!.width);
      await successor.screenshot({ path: testInfo.outputPath(`hub-participant-${viewport.width}.png`) });
    }
    await otherHost.getByRole("button", { name: "Créer un Hub" }).click();
    await sendInvitation(otherHost);
    await expect(modal).toHaveCount(1);
    await expect(modal).toContainText("HoteTransfert");

    await host.getByRole("button", { name: "Annuler", exact: true }).click();
    const approve = successor.getByRole("button", { name: `Accepter ${applicantName}` });
    await expect(approve).toBeVisible();
    await expect(successor.getByRole("button", { name: `Refuser ${applicantName}` })).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await expect(quit).toHaveCount(0);
    await expect(game(successor)).toBeEnabled();
    await expect(successor.getByRole("button", { name: "Ajouter un bot" })).toBeEnabled();
    await expect(roster(successor).getByRole("button")).toHaveCount(1);
    await expect(successor.getByRole("slider", { name: "Fin de partie" })).toBeEnabled();
    await expect(successorSetting("Hub Privé")).toHaveAttribute("aria-pressed", "true");
    await expect(successorSetting("Hub Privé")).toBeEnabled();
    await expect(successorSetting("Bot expert")).toBeEnabled();
    await showHubOptions(successor, false);
    await expect(successorSetting("6 cartes")).toHaveAttribute("aria-pressed", "true");
    await expect(successorSetting("6 cartes")).toBeEnabled();
    const cancel = successorSetting("Annuler");
    expect((await game(successor).boundingBox())!.width).toBeGreaterThan(2 * (await cancel.boundingBox())!.width);
    await expect(cancel).toHaveCSS("background-color", "rgb(145, 59, 54)");
    await expect(friendsPanel(successor).getByRole("button", { name: /^InviteFileHub/ }))
      .toHaveAccessibleDescription("Invitation envoyée");
    await expect(chat.locator(".chat-system strong").filter({ hasText: "NouvelHote devient l’hôte du Hub." })).toHaveCount(1);
    await expect(chat.locator(".chat-system strong").filter({ hasText: "HoteTransfert quitte le Hub." })).toHaveCount(1);
    await expect(chat.locator(".chat-system strong").filter({ hasText: "Invitation envoyée à InviteFileHub." })).toHaveCount(1);
    await expect(modal).toContainText("HoteTransfert");
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      await successor.setViewportSize(viewport);
      await expectScreenFits(successor);
      await successor.screenshot({ path: testInfo.outputPath(`hub-administrateur-${viewport.width}.png`) });
    }
    await approve.click();
    await expect(roster(successor).getByRole("listitem")).toHaveCount(3);
    await expect(systemChat.getByText(`Demande d’accès de ${applicantName} acceptée.`, { exact: true })).toHaveCount(1);

    await modal.getByRole("button", { name: "Refuser" }).click();
    await expect(modal).toHaveCount(1);
    await expect(modal).toContainText("AutreHote");
    await otherHost.getByRole("button", { name: "Annuler", exact: true }).click();
    await expect(modal).toHaveCount(0);
    await invitee.screenshot({ path: testInfo.outputPath("invitation-annulee-hub-ferme.png") });
  } finally { await Promise.all([successor, invitee, otherHost, applicant].map((page) => page.close())); }
});

test("les amis se valident sur demande, voient leur présence et peuvent se retirer", async ({ page: alice, browser, baseURL }, testInfo) => {
  test.setTimeout(45_000);
  const bobContext = await browser.newContext({ baseURL });
  const [bob, claire, david] = await Promise.all([bobContext.newPage(), browser.newPage({ baseURL }), browser.newPage({ baseURL })]);
  const friends = (tab: Page) => tab.getByRole("region", { name: "Amis", exact: true });
  const friend = (tab: Page, name: string) => friends(tab).getByRole("listitem").filter({ has: tab.getByRole("link", { name: new RegExp(name) }) });
  const openProfile = async (tab: Page, name: string) => {
    await tab.goto("/joueurs");
    await tab.getByRole("link", { name, exact: true }).click();
    await expect(tab.getByRole("heading", { name, exact: true })).toBeVisible();
  };
  const send = async (tab: Page, name: string) => {
    await openProfile(tab, name);
    await tab.getByRole("button", { name: "Ajouter en ami" }).click();
    await expect(tab.getByText("Demande envoyée", { exact: true })).toBeVisible();
  };
  const requests = async (tab: Page) => {
    await friends(tab).getByRole("button", { name: "1 demande d’amitié", exact: true }).click();
    return tab.getByRole("dialog", { name: "Demandes d’amitié" });
  };
  try {
    await alice.setViewportSize({ width: 390, height: 844 });
    await signIn(alice, "AliceAmis", true);
    await signIn(bob, "BobbyAmis", true);
    await signIn(claire, "ClaireAmis", true);
    await signIn(david, "DavidAmis", true);
    await send(bob, "AliceAmis");
    await expect(friends(bob)).toHaveCount(0);
    await expect(friends(alice)).toContainText("Aucun ami");
    const dialog = await requests(alice);
    await alice.screenshot({ path: testInfo.outputPath("demandes-amis-portrait.png") });
    await dialog.getByRole("button", { name: "Accepter la demande de BobbyAmis" }).click();
    await expect(bob.getByRole("button", { name: "Retirer des amis" })).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer les demandes d’amitié" }).click();
    await expect(friend(alice, "BobbyAmis").getByRole("link")).toHaveAccessibleDescription("En ligne");
    const secondBob = await bob.context().newPage();
    await secondBob.goto("/");
    await expect(friend(secondBob, "AliceAmis").getByRole("link")).toHaveAccessibleDescription("En ligne");
    await secondBob.close();
    await expect(friend(alice, "BobbyAmis").getByRole("link")).toHaveAccessibleDescription("En ligne");

    await send(claire, "AliceAmis");
    const refusal = await requests(alice);
    await refusal.getByRole("button", { name: "Refuser la demande de ClaireAmis" }).click();
    await expect(refusal.getByText("Aucune demande en attente.")).toBeVisible();
    await refusal.getByRole("button", { name: "Fermer les demandes d’amitié" }).click();
    await expect(claire.getByRole("button", { name: "Ajouter en ami" })).toBeVisible();
    await send(claire, "AliceAmis");
    const acceptance = await requests(alice);
    await acceptance.getByRole("button", { name: "Accepter la demande de ClaireAmis" }).click();
    await acceptance.getByRole("button", { name: "Fermer les demandes d’amitié" }).click();
    const claireCard = friend(alice, "ClaireAmis");
    await expect(claireCard.getByRole("link")).toHaveAccessibleDescription("En ligne");
    await expect(claireCard).toHaveCSS("background-color", "rgb(38, 91, 65)");
    await claire.close();
    await expect(claireCard.getByRole("link")).toHaveAccessibleDescription("Hors ligne");
    await expect(claireCard).toHaveCSS("background-color", "rgb(203, 208, 213)");

    await send(david, "AliceAmis");
    const last = await requests(alice);
    await last.getByRole("button", { name: "Accepter la demande de DavidAmis" }).click();
    await last.getByRole("button", { name: "Fermer les demandes d’amitié" }).click();
    const list = friends(alice).getByRole("list", { name: "Liste d’amis" });
    const cards = list.getByRole("listitem");
    await expect(cards).toHaveCount(3);
    await expect(list.locator("li > span")).toHaveCount(0);
    await expect(list.locator(".rn-badge")).toHaveText(["H-24", "H-24", "H-24"]);
    const [first, second, third] = await Promise.all((await cards.all()).map((card) => card.boundingBox()));
    expect(first!.y).toBe(second!.y);
    expect(third!.y).toBe(first!.y);
    await alice.screenshot({ path: testInfo.outputPath("amis-en-ligne-et-hors-ligne.png") });
    await david.goto("/");
    await david.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await expect(alice.getByRole("button", { name: "Aperçu du Hub de DavidAmis" })).toBeVisible();
    await alice.setViewportSize({ width: 320, height: 568 });
    await expect(friends(alice)).toBeInViewport({ ratio: 1 });
    await expect(alice.getByRole("region", { name: "Podium RN" })).toHaveCount(0);
    expect(await list.evaluate((element) => element.scrollHeight === element.clientHeight)).toBe(true);
    await alice.screenshot({ path: testInfo.outputPath("amis-accueil-320.png") });

    await friend(alice, "BobbyAmis").getByRole("link").click();
    await expect(alice.locator(".archive-screen > :last-child").getByRole("button", { name: "Retirer des amis" })).toBeVisible();
    await alice.screenshot({ path: testInfo.outputPath("profil-retrait-ami.png"), fullPage: true });
    await alice.getByRole("button", { name: "Retirer des amis" }).click();
    await expect(alice.getByRole("button", { name: "Ajouter en ami" })).toBeVisible();
    await expect(bob.getByRole("button", { name: "Ajouter en ami" })).toBeVisible();
    await alice.getByRole("link", { name: "Accueil" }).click();
    await expect(friend(alice, "BobbyAmis")).toHaveCount(0);
  } finally {
    await Promise.all([bobContext.close(), ...[claire, david].map((tab) => tab.isClosed() ? undefined : tab.close())]);
  }
});

test("l’accueil montre deux rangées et demie d’amis et tronque les longs pseudos d’un point", async ({ page, baseURL }, testInfo) => {
  const longName = "WilliamWallaceW";
  const data: FriendsList = {
    friends: [longName, "Camille", "AugusteDeParis", "Noemie", "Bernard", "Sophie", "Laurent", "Pauline", "Charles", "Gustave"].map((name, index) => ({
      id: `ami-test-${index}`, name, rating: 50 + index, avatarStyle: index, avatarPhotoId: null, online: index < 5, playing: false,
    })),
    incoming: [],
  };
  const headers = { "Access-Control-Allow-Origin": baseURL!, "Access-Control-Allow-Credentials": "true" };
  await page.route("**/api/session", (route) => route.fulfill({ headers, json: {
    enabled: true, account: { id: "profil-test-amis", name: "Alexis", handle: "Alexis" },
  } }));
  await page.route("**/api/friends", (route) => route.fulfill({ headers, json: data }));
  await page.addInitScript(() => localStorage.setItem("ficodutch-theme", "standard"));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");

  const panel = page.getByRole("region", { name: "Amis", exact: true });
  const list = panel.getByRole("list", { name: "Liste d’amis" });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(10);
  const longLabel = list.getByRole("link", { name: new RegExp(`^${longName}`) }).locator(".friend-name-label");
  await expect(longLabel).toHaveText(/^[A-Za-z]+\.$/);
  await expect(longLabel).not.toHaveText(`${longName}.`);
  const shortLabel = list.getByRole("link", { name: /^Camille/ }).locator(".friend-name-label");
  await expect(shortLabel).toHaveText("Camille");
  await expect(panel).toBeInViewport({ ratio: 1 });

  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 800 });
    if (width === 1280) await expect(longLabel).toHaveText(longName);
    const { frame, tiles, scrollHeight, scrollWidth, clientWidth } = await list.evaluate((element) => {
      const bounds = (item: Element) => item.getBoundingClientRect().toJSON() as DOMRect;
      return { frame: bounds(element), tiles: Array.from(element.children, bounds),
        scrollHeight: element.scrollHeight, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
    });
    expect(tiles[0].top).toBeCloseTo(frame.top);
    const columns = width === 320 ? 2 : 3;
    expect(tiles[columns].bottom).toBeLessThan(frame.bottom);
    expect(tiles[columns * 2].top + tiles[columns * 2].height / 2).toBeCloseTo(frame.bottom);
    expect(tiles[columns * 3].top).toBeGreaterThan(frame.bottom);
    for (const tile of tiles) expect(tile.width).toBeCloseTo(tiles[0].width, 1);
    expect(scrollHeight).toBeGreaterThan(frame.height);
    expect(scrollWidth).toBe(clientWidth);
    await page.screenshot({ path: testInfo.outputPath(`accueil-amis-${width}.png`) });
  }

  await page.setViewportSize({ width: 320, height: 568 });
  await expect(longLabel).toHaveText(/^[A-Za-z]+\.$/);
  await list.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(cards.last()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("accueil-amis-defilement-320.png") });
});

test("l’ouverture d’un Hub privé respecte le mode Hub Amis, les invitations valides et les demandes devenues incompatibles", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  const [member, hostFriend, invited, excluded] = await Promise.all(Array.from({ length: 4 }, () => browser.newPage({ baseURL })));
  const server = "http://127.0.0.1:15301";
  const headers = { Origin: baseURL! };
  async function id(page: Page) {
    return (await (await page.request.get(`${server}/api/session`)).json()).account.id as string;
  }
  async function makeFriends(first: Page, second: Page) {
    expect((await first.request.post(`${server}/api/friends/${await id(second)}`, { headers, data: { action: "request" } })).ok()).toBe(true);
    expect((await second.request.post(`${server}/api/friends/${await id(first)}`, { headers, data: { action: "accept" } })).ok()).toBe(true);
  }
  const privateSetting = host.getByRole("button", { name: "Hub Privé" });
  const friendsSetting = host.getByRole("button", { name: "Hub Amis" });
  const queue = host.getByRole("list", { name: "Demandes d’admission" });
  const roster = host.getByRole("list", { name: "Joueurs présents" });
  try {
    await host.setViewportSize({ width: 390, height: 844 });
    await excluded.setViewportSize({ width: 390, height: 844 });
    for (const [page, name] of [[host, "HoteOuverture"], [member, "MembreOuverture"], [hostFriend, "AmieOuverture"],
      [invited, "InviteOuverture"], [excluded, "ExcluOuverture"]] as const) await signIn(page, name, true);
    await makeFriends(host, hostFriend);
    await makeFriends(host, excluded);
    await makeFriends(member, invited);

    await member.getByRole("button", { name: "Créer un Hub" }).click();
    await join(host, "MembreOuverture");
    await expect(roster.getByRole("listitem")).toHaveCount(2);
    await showHubOptions(member);
    await member.getByRole("button", { name: "Hub Privé" }).click();
    for (const [page, name] of [[hostFriend, "AmieOuverture"], [excluded, "ExcluOuverture"], [invited, "InviteOuverture"]] as const) {
      await join(page, "MembreOuverture");
      await expect(queue.getByText(name, { exact: true })).toBeVisible();
    }
    await member.getByRole("list", { name: "Liste d’amis" }).getByRole("button", { name: /^InviteOuverture/ }).click();
    const invitation = invited.getByRole("dialog", { name: "Invitation à un Hub" });
    await expect(invitation).toBeVisible();
    await showHubOptions(host);
    await expect(friendsSetting).toBeDisabled();
    await member.getByRole("button", { name: "Annuler", exact: true }).click();
    await friendsSetting.click();
    await expect(friendsSetting).toHaveAttribute("aria-pressed", "true");
    await expect(queue.locator("li strong")).toHaveText(["InviteOuverture", "ExcluOuverture", "AmieOuverture"]);
    expect((await host.request.delete(`${server}/api/friends/${await id(excluded)}`, { headers })).ok()).toBe(true);
    await host.screenshot({ path: testInfo.outputPath("file-privee-hub-amis.png") });

    await privateSetting.click();
    await expect(queue).toHaveCount(0);
    await expect(friendsSetting).toHaveAttribute("aria-pressed", "true");
    await expect(excluded.getByText("Ta demande d’accès au Hub a été annulée.")).toBeVisible();
    await expect(invitation).not.toBeVisible();
    for (const page of [hostFriend, invited]) await expect(page.getByRole("heading", { name: "Hub de MembreOuverture" })).toBeVisible();
    await expect(roster.getByRole("listitem")).toHaveCount(3);
    const events = host.getByRole("log", { name: "Messages du Hub" }).locator(".chat-system strong");
    await expect(events.filter({ hasText: /(?:Amie|Invite)Ouverture rejoint/ })).toHaveText([
      "AmieOuverture rejoint le Hub.", "InviteOuverture rejoint le Hub.",
    ]);
    await expect(events.getByText("Invitation annulée pour InviteOuverture.")).toHaveCount(0);
    await host.screenshot({ path: testInfo.outputPath("ouverture-hub-amis-admissions.png") });
    await excluded.screenshot({ path: testInfo.outputPath("ouverture-hub-amis-annulation.png") });
  } finally { await Promise.all([member, hostFriend, invited, excluded].map((page) => page.close())); }
});

test("le Hub Amis exige une amitié acceptée, avec ou sans validation de l’hôte", async ({ page: host, browser, baseURL }, testInfo) => {
  const [friend, stranger, guest] = await Promise.all(Array.from({ length: 3 }, () => browser.newPage({ baseURL })));
  const name = "HoteAmis";
  const listing = (tab: Page) => tab.locator(".hub-item").filter({ hasText: `Hub de ${name}` });
  const create = (tab: Page) => tab.getByRole("button", { name: "Créer un Hub", exact: true }).click();
  const leave = (tab: Page) => tab.getByRole("button", { name: /^(Annuler|Quitter le hub)$/ }).click();
  const accessError = "Ce Hub est réservé aux amis de l’hôte.";
  const expectRejection = async (tab: Page) => {
    const rejected = tab.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.dismiss();
      return message;
    });
    await join(tab, name);
    expect(await rejected).toBe(accessError);
  };
  try {
    await host.setViewportSize({ width: 360, height: 740 });
    await signIn(host, name, true);
    await signIn(friend, "MembreAmis", true);
    await signIn(stranger, "InconnuAmis", true);
    await friend.goto("/joueurs");
    await friend.getByRole("link", { name, exact: true }).click();
    await friend.getByRole("button", { name: "Ajouter en ami" }).click();
    await expect(friend.getByText("Demande envoyée", { exact: true })).toBeVisible();
    await openAsGuest(guest);
    await expect(guestIdentity(guest)).toBeVisible();
    await create(guest);
    await showHubOptions(guest);
    await expect(guest.getByRole("button", { name: "Hub Amis" })).toBeDisabled();
    await leave(guest);

    await create(host);
    await showHubOptions(host);
    const privateSetting = host.getByRole("button", { name: "Hub Privé" });
    const friendsSetting = host.getByRole("button", { name: "Hub Amis" });
    await friendsSetting.click();
    await expect(friendsSetting).toHaveAttribute("aria-pressed", "true");
    await expect(listing(stranger)).toContainText("Hub Amis");
    await expect(listing(guest).getByRole("button", { name: "Rejoindre" })).toBeDisabled();
    await expectRejection(stranger);
    await friend.goto("/");
    await expectRejection(friend);
    await leave(host);
    await host.getByRole("button", { name: "1 demande d’amitié" }).click();
    await host.getByRole("button", { name: "Accepter la demande de MembreAmis" }).click();
    await host.getByRole("button", { name: "Fermer les demandes d’amitié" }).click();
    await create(host);
    await showHubOptions(host);
    await friendsSetting.click();
    await expect(friendsSetting).toHaveAttribute("aria-pressed", "true");
    await join(friend, name);
    await expect(friend.getByRole("heading", { name: `Hub de ${name}` })).toBeVisible();
    const server = "http://127.0.0.1:15301";
    const accountId = async (tab: Page) => (await (await tab.request.get(`${server}/api/session`)).json()).account.id as string;
    expect((await friend.request.post(`${server}/api/friends/${await accountId(stranger)}`,
      { headers: { Origin: baseURL! }, data: { action: "request" } })).ok()).toBe(true);
    expect((await stranger.request.post(`${server}/api/friends/${await accountId(friend)}`,
      { headers: { Origin: baseURL! }, data: { action: "accept" } })).ok()).toBe(true);
    await expect(friend.getByRole("region", { name: "Amis", exact: true })).toHaveCount(0);
    await expect(stranger.getByRole("dialog", { name: "Invitation à un Hub" })).toHaveCount(0);
    await expect(friend.locator("dialog[open]")).toHaveCount(0);
    await friend.screenshot({ path: testInfo.outputPath("invitation-non-autorisee.png") });
    await leave(friend);

    await privateSetting.click();
    await expect(privateSetting).toHaveAttribute("aria-pressed", "true");
    await expect(friendsSetting).toHaveAttribute("aria-pressed", "true");
    await expect(listing(stranger)).toContainText("Hub Privé · Amis");
    await expect(listing(stranger).getByRole("button", { name: /Aperçu/ })).toHaveCount(0);
    await expectRejection(stranger);
    await join(friend, name);
    await expect(friend.getByText("En attente de validation")).toBeVisible();
    await expect(host.getByRole("heading", { name: `Hub de ${name}` }).locator("img, svg")).toHaveCount(0);
    const [privateTile, friendsTile] = await Promise.all([privateSetting.boundingBox(), friendsSetting.boundingBox()]);
    expect(friendsTile!.x).toBeGreaterThan(privateTile!.x + privateTile!.width);
    expect(friendsTile!.y).toBeCloseTo(privateTile!.y, 0);
    await host.screenshot({ path: testInfo.outputPath("hub-prive-amis-mobile.png") });
    await host.getByRole("button", { name: "Accepter MembreAmis" }).click();
    await expect(friend.getByRole("heading", { name: `Hub de ${name}` })).toBeVisible();
  } finally {
    await Promise.all([friend.close(), stranger.close(), guest.close()]);
  }
});

test("les comptes voient le même classement, et le bilan survit au Hub, au renommage et au changement d’appareil", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(85_000);
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  const otherDevice = await browser.newPage({ baseURL });
  try {
    await signIn(host, "AliceCompte", true);
    await signIn(guest, "BobbyCompte", true);
    await signIn(otherDevice, "bobbycompte");
    await (await openSettings(host)).getByRole("button", { name: "Mon compte", exact: true }).click();
    const editor = host.getByRole("region", { name: "Éditeur d’avatar" });
    const avatar = host.getByRole("region", { name: "Identité du joueur" }).locator("img");
    await expect(avatar).toHaveJSProperty("naturalWidth", 12);
    const initial = await avatar.getAttribute("src");
    await editor.getByRole("button", { name: "Aléatoire" }).click();
    const saved = host.waitForResponse((response) => response.url().endsWith("/api/account/avatar/pixels") && response.ok());
    await editor.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await saved;
    await expect(avatar).not.toHaveAttribute("src", initial!);
    const generated = await avatar.getAttribute("src");
    await host.reload();
    await expect(avatar).toHaveAttribute("src", generated!);
    await host.screenshot({ path: testInfo.outputPath("pixel-art-compte.png"), fullPage: true });
    await host.getByRole("link", { name: "Retour", exact: true }).click();
    await expect(host.locator(".home-identity .player-avatar-mini img")).toHaveAttribute("src", generated!);
    await host.screenshot({ path: testInfo.outputPath("avatar-accueil.png") });
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await expect(guest.locator(".hub-item").filter({ hasText: "Hub de AliceCompte" })
      .locator(".hub-name .player-avatar-mini img")).toHaveAttribute("src", generated!);
    await join(guest, "AliceCompte");
    const roster = guest.getByRole("list", { name: "Joueurs présents" });
    const playerTile = (name: string) => roster.getByRole("listitem").filter({ hasText: name });
    await expect(playerTile("AliceCompte").locator(".lobby-player-avatar img")).toHaveAttribute("src", generated!);
    await expect(playerTile("BobbyCompte").locator(".lobby-player-avatar img")).toBeVisible();
    await guest.screenshot({ path: testInfo.outputPath("avatars-hub-portrait.png") });
    await expect(game(host)).toBeEnabled({ timeout: 12_000 });
    const rejected = otherDevice.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.dismiss();
      return message;
    });
    await join(otherDevice, "AliceCompte");
    expect(await rejected).toContain("déjà une place");
    await host.getByRole("slider").press("Home");
    await host.getByRole("button", { name: "6 cartes", exact: true }).click();
    await expect(guest.getByRole("button", { name: "6 cartes", exact: true })).toHaveAttribute("aria-pressed", "true");
    await game(host).click();
    await expect(guest.locator(".position-top .player-name-text")).toHaveText("AliceCompt");
    await expect(guest.locator(".position-top .player-avatar-mini img")).toHaveAttribute("src", generated!);
    const badge = (await guest.locator(".position-top .player-credentials").boundingBox())!;
    const name = (await guest.locator(".position-top .player-name-label").boundingBox())!;
    expect(badge.y + badge.height).toBeLessThanOrEqual(name.y);
    await expect(guest.locator(".position-top .table-rn")).toHaveText("H-24");
    await expectLocalTurn(guest, 28_000);
    const opponent = host.locator(".position-top");
    await expect(opponent.locator(".player-credentials .table-rn")).toHaveText("H-24");
    await guest.evaluate(() => window.dispatchEvent(new Event("offline")));
    await guest.context().setOffline(true);
    await expect(opponent.getByRole("img", { name: "Déconnecté" })).toBeVisible();
    await expect(opponent.locator(".player-credentials")).toHaveCount(0);
    await host.setViewportSize({ width: 390, height: 844 });
    await host.screenshot({ path: testInfo.outputPath("joueur-deconnecte-portrait.png") });
    await guest.context().setOffline(false);
    await guest.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(opponent.getByRole("img", { name: "Déconnecté" })).toHaveCount(0);
    await expect(opponent.locator(".player-credentials .table-rn")).toHaveText("H-24");
    await expectLocalTurn(guest, 20_000);
    await guest.screenshot({ path: testInfo.outputPath("icones-en-jeu.png") });
    await drawDeck(guest).click();
    await guest.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(guest);
    await expectLocalTurn(host);
    await drawDeck(host).click();
    await discardDrawn(host);
    for (const tab of [host, guest]) {
      await expect(tab.getByRole("heading", { name: "Fin de la partie" })).toBeVisible({ timeout: 15_000 });
      const ranking = tab.getByRole("table", { name: "Classement cumulé" });
      await expect(ranking).not.toContainText("→");
      await expect(ranking.getByRole("row", { name: /AliceCompte/ }).locator(".ranking-rn")).toHaveText("H-24");
      await expect(ranking.getByRole("row", { name: /BobbyCompte/ }).locator(".ranking-rn")).toHaveText("H-24");
      await expect(ready(tab)).toHaveCount(0);
    }
    await expect(guest.getByRole("button", { name: "Fin de partie", exact: true })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Nouvelle partie", exact: true })).toBeEnabled();
    await expect(host.getByRole("button", { name: "Fin de partie", exact: true })).toHaveCount(0);
    await host.screenshot({ path: testInfo.outputPath("01-fin-de-partie.png"), fullPage: true });
    await host.getByRole("button", { name: "Nouvelle partie", exact: true }).click();
    await expect(guest.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
    await leaveAndReadReport(host, guest);
    await Promise.all([host, guest].map((tab) => expect(ready(tab)).toBeVisible()));
    for (const tab of [host, guest]) {
      const header = tab.locator(".archive-header-inline");
      await expect(header.getByRole("link", { name: "Retour à l’accueil" })).toBeVisible();
      await expect(header.getByRole("heading", { name: "Statistiques de la partie" })).toBeVisible();
      await expect(tab.locator(".archive-card").first()).toHaveCSS("background-color", "rgba(35, 93, 67, 0.5)");
      const totals = tab.getByRole("group", { name: "Totaux" });
      await expect(totals.getByText("2 manches", { exact: true })).toBeVisible();
      await expect(totals.getByText("2 parties", { exact: true })).toBeVisible();
      await expect(tab.getByRole("heading", { name: "Bilan cumulé de la table" })).toHaveCount(0);
      await expect(tab.getByRole("heading", { name: "Classement officiel" })).toBeVisible();
      const rating = tab.getByRole("table", { name: "Classement officiel" });
      await expect(rating.getByRole("columnheader")).toHaveText(["Rang", "Joueur", "RN", "Total"]);
      await expect(rating.getByRole("link")).toHaveText(["AliceCompte", "BobbyCompte"]);
      await expect(rating.locator(".rn-change")).toHaveCount(0);
      await expect(tab.getByRole("region", { name: "Interactions et rivalités" })).toContainText("a fait échouer 1 Dutch.");
    }
    expect(await host.locator(".archive-screen").innerText()).toEqual(await guest.locator(".archive-screen").innerText());
    await guest.screenshot({ path: testInfo.outputPath("02-bilan-cumule-portrait.png"), fullPage: true });

    await otherDevice.goto("/compte");
    await otherDevice.getByLabel("Pseudo", { exact: true }).fill("BobbyMobile");
    await otherDevice.getByRole("button", { name: "Changer", exact: true }).click();
    await expect(otherDevice.getByRole("status")).toHaveText("Pseudo enregistré.");
    const link = otherDevice.getByRole("link", { name: "Mon profil public" });
    const profileUrl = (await link.getAttribute("href"))!;
    await link.click();
    await expect(otherDevice.getByRole("heading", { name: "BobbyMobile" })).toBeVisible();
    await expect(otherDevice.getByRole("region", { name: "Parties", exact: true }).getByRole("heading")).toHaveText("Parties 2");
    await expect(otherDevice.getByRole("region", { name: "Manches", exact: true }).getByRole("heading")).toHaveText("Manches 1");
    await expect(otherDevice.getByRole("region", { name: "Dutch", exact: true })).toContainText("Réussite");
    await expect(otherDevice.locator(".profile-headline")).toContainText("Indice RNH-24");
    await expect(otherDevice.locator(".profile-headline")).toContainText("0 %");
    await expect(otherDevice.getByText("Interrompues", { exact: true })).toHaveCount(0);
    await expect(otherDevice.getByText("Terminées", { exact: true })).toHaveCount(0);
    await expect(otherDevice.getByRole("img", { name: "Évolution du RN sur 7 jours" })
      .locator("circle")).toHaveCount(0);
    await otherDevice.screenshot({ path: testInfo.outputPath("03-profil-apres-renommage.png"), fullPage: true });
    await host.goto(profileUrl);
    await expect(host.getByRole("heading", { name: "BobbyMobile" })).toBeVisible();
    await expect(host.getByRole("button", { name: "Signaler cet historique" })).toHaveCount(0);
    await otherDevice.goto("/");
    await otherDevice.getByRole("button", { name: "Classement", exact: true }).click();
    const bobbyRow = otherDevice.getByRole("row").filter({ has: otherDevice.getByRole("link", { name: "BobbyMobile" }) });
    await expect(bobbyRow.getByRole("cell").nth(0)).toHaveText("-");
    await expect(bobbyRow.locator("td:not(:first-child)")).toHaveText(["1", "0 %", "H-24", "—"]);
    await otherDevice.screenshot({ path: testInfo.outputPath("classement-rn-sept-jours.png") });
    await otherDevice.getByRole("link", { name: "Retour à l’accueil" }).click();
    await otherDevice.getByRole("button", { name: "Mes stats" }).click();
    const statsHeading = otherDevice.getByRole("heading", { name: "Mes stats" });
    const statsBack = otherDevice.getByRole("link", { name: "Retour à l’accueil" });
    await expect(statsHeading).toBeVisible();
    await expect(statsBack.locator("svg")).toBeVisible();
    const [statsTitleBox, statsBackBox] = await Promise.all([statsHeading.boundingBox(), statsBack.boundingBox()]);
    expect(statsTitleBox!.x).toBeGreaterThan(statsBackBox!.x + statsBackBox!.width);
    expect(statsTitleBox!.y + statsTitleBox!.height / 2).toBeCloseTo(statsBackBox!.y + statsBackBox!.height / 2, 0);
    await expect(otherDevice.getByRole("link", { name: "Mes parties" })).toHaveCount(0);
    await otherDevice.goto("/mes-parties");
    await otherDevice.getByRole("listitem").filter({ hasText: "Terminée" }).getByRole("link").click();
    await expect(ready(otherDevice)).toBeVisible();
    await expect(otherDevice.getByRole("heading", { name: "Classement officiel" })).toBeVisible();
    await expect(otherDevice.getByRole("table", { name: "Classement officiel" }).locator(".rn-change")).toHaveCount(0);
    const url = otherDevice.url();

    const anonymous = await browser.newPage({ baseURL });
    try {
      await anonymous.goto(profileUrl);
      await expect(anonymous.getByRole("heading", { name: "BobbyMobile" })).toBeVisible();
      await expect(anonymous.getByText("Identifiant de connexion")).toHaveCount(0);
      await anonymous.goto(url);
      await expect(anonymous.getByRole("heading", { name: "Connexion", exact: true })).toBeVisible();
      await expect(anonymous.getByRole("heading", { name: "Classement officiel" })).toHaveCount(0);
    } finally { await anonymous.close(); }
  } finally {
    await guest.close();
    await otherDevice.close();
  }
});

test("les manches non classées s’annoncent à chaque départ et restent hors des médailles et du bilan", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(145_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 1280, height: 800 } });
  const api = "http://127.0.0.1:15301/api";
  const rail = (page: Page) => page.locator(".game-table .table-ranking-mode");
  const preview = (page: Page) => page.getByRole("region", { name: "Partie non classée", exact: true });
  const option = (page: Page) => page.getByRole("button", { name: "Non classé", exact: true });
  const openOptions = (page: Page) => page.getByRole("button", { name: "Options", exact: true }).click();
  const next = () => host.getByRole("button", { name: "Manche suivante", exact: true }).click();
  const end = (other?: Page) => leaveAndReadReport(host, other);
  const playRound = async () => {
    let first: Page = host;
    await expect.poll(async () => {
      for (const page of [host, guest]) {
        const draw = drawDeck(page);
        if (await draw.count() && await draw.isEnabled()) {
          first = page;
          return true;
        }
      }
      return false;
    }, { timeout: 25_000 }).toBe(true);
    const second = first === host ? guest : host;
    await drawDeck(first).click();
    await first.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(first);
    await expectLocalTurn(second);
    await drawDeck(second).click();
    await discardDrawn(second);
    await expect(host.getByRole("table", { name: "Classement cumulé" })).toBeVisible({ timeout: 9000 });
  };
  try {
    await host.setViewportSize({ width: 390, height: 844 });
    await fixDeckOrder(host);
    await signIn(host, "HoteLibre", true);
    await signIn(guest, "InviteLibre", true);
    const id = (await (await host.request.get(`${api}/session`)).json()).account.id;
    const counters = async () => (await (await host.request.get(`${api}/players/${id}/rewards`)).json()).counters;
    const profile = async () => (await (await host.request.get(`${api}/players/${id}`)).json());
    await host.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    const lobbyMode = (page: Page) => page.getByRole("button", { name: /^Mode de classement/ });
    await expect(lobbyMode(host)).toHaveAttribute("aria-pressed", "false");
    await join(guest, "HoteLibre");
    await expect(lobbyMode(guest)).toBeDisabled();
    await host.getByRole("slider", { name: "Fin de partie" }).press("End");
    await expect(host.getByRole("slider", { name: "Fin de partie" })).toHaveAttribute("aria-valuetext", "Sans limite");
    await lobbyMode(host).click();
    await expect(lobbyMode(guest)).toHaveAttribute("aria-pressed", "true");
    await expect(game(host)).toBeEnabled({ timeout: 12_000 });
    await host.screenshot({ path: testInfo.outputPath("01-bouton-compact-hub-mobile.png") });
    await game(host).click();
    await Promise.all([host, guest].map(async (page) => {
      await expect(preview(page)).toBeVisible();
      await expect(preview(page).getByRole("progressbar", { name: "Début de la partie dans" })).toBeVisible();
    }));
    await guest.screenshot({ path: testInfo.outputPath("02-annonce-non-classee-ordinateur.png") });
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 8000 });
    await expect(rail(host)).toBeVisible();
    const hand = host.locator(".position-bottom .player-cards");
    const table = host.locator(".game-table");
    const [badgeBox, handBox, tableBox] = await Promise.all([rail(host).boundingBox(), hand.boundingBox(), table.boundingBox()]);
    expect(badgeBox!.y).toBeGreaterThan(handBox!.y + handBox!.height);
    expect(badgeBox!.x + badgeBox!.width / 2).toBeCloseTo(tableBox!.x + tableBox!.width / 2, 0);
    await host.screenshot({ path: testInfo.outputPath("03-indicateur-table-mobile.png") });
    await playRound();
    expect((await counters()).rounds ?? 0).toBe(0);
    await Promise.all([openOptions(host), openOptions(guest)]);
    await expect(option(host)).toHaveAttribute("aria-pressed", "true");
    await expect(option(guest)).toBeDisabled();
    await host.screenshot({ path: testInfo.outputPath("04-cinq-options-fin-de-manche.png") });
    await next();
    await expect(preview(guest)).toBeVisible();
    await expect(preview(guest).getByRole("group", { name: "Variantes actives" })).toHaveCount(0);
    await playRound();
    expect((await counters()).rounds ?? 0).toBe(0);
    await openOptions(host);
    await option(host).click();
    await expect(option(host)).toHaveAttribute("aria-pressed", "false");
    await next();
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 9000 });
    await expect(rail(host)).toHaveCount(0);
    await playRound();
    await expect.poll(async () => (await counters()).rounds).toBe(1);
    await openOptions(host);
    await option(host).click();
    await next();
    await expect(preview(host)).toBeVisible();
    await expect(rail(host)).toBeVisible({ timeout: 9000 });
    await end(guest);
    await expect(ready(guest)).toBeVisible();
    await expect(guest.getByRole("group", { name: "Totaux" })).toContainText("1 manche");
    await expect(guest.getByRole("heading", { name: /interrompue|Classement officiel/ })).toHaveCount(0);
    expect(await profile()).toMatchObject({ rounds: 1, matches: 1, interrupted: 1, victories: 0 });
    await guest.screenshot({ path: testInfo.outputPath("05-bilan-mixte-manches-classees.png"), fullPage: true });

    await host.getByRole("button", { name: "Revenir à l’accueil" }).click();
    await host.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await lobbyMode(host).click();
    await host.getByRole("button", { name: "Ajouter un bot" }).click();
    await game(host).click();
    await expect(rail(host)).toBeVisible({ timeout: 9000 });
    await end();
    await expect(host.getByText("Aucune manche classée à récapituler.", { exact: true })).toBeVisible();
    expect(await profile()).toMatchObject({ rounds: 1, matches: 1, interrupted: 1, victories: 0 });
    expect((await counters()).rounds).toBe(1);
    await host.screenshot({ path: testInfo.outputPath("06-bilan-entrainement-sans-manche-classee.png") });
  } finally { await guest.close(); }
});

test("l’interruption d’une manche conserve une réaction et une pénalité sans résultat officiel", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(55_000);
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 320, height: 620 } });
  try {
    await signIn(host, "AlicePartie", true);
    await signIn(guest, "BobbyPartie", true);
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await join(guest, "AlicePartie");
    await expect(game(host)).toBeEnabled({ timeout: 12_000 });
    await host.getByRole("button", { name: "+1 / -1", exact: true }).click();
    await expect(guest.getByRole("button", { name: "+1 / -1", exact: true })).toHaveAttribute("aria-pressed", "true");
    await game(host).click();
    await expectLocalTurn(guest, 25_000);
    await drawDeck(guest).click();
    await discardDrawn(guest);
    await expect(discard(host)).toHaveAccessibleName("Défausse, 5 de pique");
    await host.locator(".position-bottom .playing-card").first().click({ clickCount: 3 });
    await expect(host.locator(".position-bottom .playing-card")).toHaveCount(5);
    await guest.locator(".position-bottom .playing-card").nth(3).click({ clickCount: 3 });
    await expect(discard(host)).toHaveAccessibleName("Défausse, 6 de pique");
    await leaveAndReadReport(host, guest);
    for (const page of [host, guest]) {
      await expect(ready(page)).toBeVisible();
      await expect(ready(page)).toHaveCSS("color", "rgb(255, 248, 231)");
      await expect(page.getByText("1 manche", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Classement officiel" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Activité de la manche 1 interrompue" })).toContainText("1 réaction valide · 1 pénalité");
      const rewards = page.getByRole("region", { name: "Médailles individuelles" }).getByRole("listitem");
      await expect(rewards.filter({ hasText: "Le défausseur" })).toContainText("BobbyPartie");
      await expect(rewards.filter({ hasText: "Le boulet" }))
        .toContainText(/AlicePartie avec 1 erreur pour \d+ points?\./);
      await expect(rewards.filter({ hasText: "Le distributeur" })).toHaveCount(0);
    }
    await guest.screenshot({ path: testInfo.outputPath("01-interruption-portrait.png"), fullPage: true });
    await guest.setViewportSize({ width: 740, height: 360 });
    await guest.screenshot({ path: testInfo.outputPath("02-interruption-paysage.png"), fullPage: true });
  } finally { await guest.close(); }
});

test("le bilan affiche les interactions en phrases avec leurs icônes", async ({ page }, testInfo) => {
  await signIn(page, "LecteurBilan", true);
  await page.setViewportSize({ width: 360, height: 640 });
  const awards = {
    boulet: [{ players: ["alice"], value: 3, extra: 18 }],
    rivalite: [{ players: ["alice", "bob"], value: 5 }],
    pire: [{ players: ["bob"], value: 13, exchange: { opponentId: "alice", given: "spades-A", received: "joker-1" } }],
    bourreau: [{ players: ["alice"], value: 1 }, { players: ["bob"], value: 1 }],
    voleur: [{ players: ["alice"], value: 1 }],
  };
  const report: SavedMatch = {
    id: "00000000-0000-4000-8000-000000000001:1", startedAt: 0, endedAt: 60_000,
    status: "interrupted", partial: false, rounds: 4, awards,
    lastRoundBots: [{ engine: "standard-v2", count: 1 }, { engine: "standard", count: 2 }],
    botDifficulties: [{ engine: "easy", label: "Bot facile", game: 1, round: 1 }],
    ratingMovements: [
      { accountId: "alice", name: "Alice", delta: -2 },
      { accountId: "bob", name: "Bob", delta: 1.25 },
      { accountId: "celine", name: "Céline", delta: 0.75 },
      { accountId: "denis", name: "Denis", delta: 0 },
    ],
    players: [
      { id: "alice", accountId: "alice", name: "Alice", rounds: 3, wins: 1, scoreSum: 36, rank: 1, total: 36 },
      { id: "bob", accountId: "bob", name: "Bob", rounds: 2, wins: 1, scoreSum: 13 },
      { id: "emma", name: "Emma", rounds: 0, wins: 0, scoreSum: 0 },
      { id: "gabriel", name: "Gabriel", rounds: 4, wins: 3, scoreSum: 26 },
    ].map((player) => ({ bestScore: 0, dutch: 0, dutchWon: 0, reactions: 0, penalties: 0, exchanges: 0, ...player })),
  };
  await page.route("**/api/matches/*", (route) => route.fulfill({ json: report }));
  await page.goto(`/parties/${encodeURIComponent(report.id)}`);
  const [back, title] = await Promise.all([
    page.getByRole("link", { name: "Retour à l’accueil" }).boundingBox(),
    ready(page).boundingBox(),
  ]);
  expect(back!.x + back!.width).toBeLessThan(title!.x);
  expect(back!.y + back!.height / 2).toBeCloseTo(title!.y + title!.height / 2, 0);
  const individual = page.getByRole("region", { name: "Médailles individuelles" });
  await expect(individual.getByRole("listitem")).toHaveText(["Le boulet : Alice avec 3 erreurs pour 18 points."]);
  const botSummary = page.getByRole("group", { name: "Difficultés des bots" });
  await expect(botSummary.locator(".bot-difficulty-badge")).toHaveText(["1 bot standard", "2 bots experts"]);
  const rn = page.getByRole("table", { name: "Classement des participants" });
  const names = rn.getByRole("rowheader");
  await expect(names).toHaveCount(6);
  for (const [index, name] of ["Bob", "Gabriel", "Alice", "Emma", "Céline", "Denis"].entries()) {
    await expect(names.nth(index)).toHaveAccessibleName(name);
  }
  await expect(rn.locator("tbody td:first-child")).toHaveText(["1", "2", "3", "—", "—", "—"]);
  await expect(rn.locator(".rn-change")).toHaveText(["+1,25", "-2,00", "+0,75", "0,00"]);
  await expect(rn.locator('.rn-change[data-direction="up"]').first()).toHaveCSS("color", "rgb(171, 227, 184)");
  await expect(rn.locator('.rn-change[data-direction="down"]')).toHaveCSS("color", "rgb(255, 179, 168)");
  for (const row of await rn.getByRole("row").filter({ has: rn.locator(".rn-change") }).all()) {
    const name = (await row.getByRole("link").boundingBox())!;
    const change = (await row.locator(".rn-change").boundingBox())!;
    expect(name.y + name.height / 2).toBeCloseTo(change.y + change.height / 2);
    expect(change.x).toBeGreaterThanOrEqual(name.x + name.width);
  }
  const interactions = page.getByRole("region", { name: "Interactions et rivalités" });
  await expect(interactions.getByText("Alice et Bob ont échangé 5 fois.", { exact: true })).toBeVisible();
  await expect(interactions.getByText("Alice a donné un joker à Bob contre un as.", { exact: true })).toBeVisible();
  await expect(interactions.getByText("Alice & Bob ont fait échouer 1 Dutch.", { exact: true })).toBeVisible();
  await expect(interactions.getByText("Voleur de victoires")).toHaveCount(0);
  await expect(interactions.locator("dt > svg")).toHaveCount(3);
  await expect(interactions).not.toContainText("Non attribuée");
  Object.assign(report.awards, {
    shuriken: [{ players: ["alice"], value: 18 }], luckyLuke: [{ players: ["bob"], value: 812 }],
    cible: [{ players: ["bob"], value: 4, extra: 2 }], roisNoirs: [{ players: ["bob"], value: 2 }],
    distributeur: [{ players: ["alice"], value: 4 }],
  });
  await page.reload();
  const lines = individual.getByRole("listitem");
  await expect(lines.locator(":scope > span > strong:first-child")).toHaveText([
    "Le défausseur :", "Lucky Lucke :", "Le boulet :", "Cible dans le dos :", "Mr. Roinoir :", "Le distributeur :",
  ]);
  expect(new Set(await lines.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().x))).size).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("bilan-interactions-portrait.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath("bilan-interactions-pc.png"), fullPage: true });
  for (const id of ["boulet", "cible", "roisNoirs", "distributeur", "shuriken", "luckyLuke"] as const) delete report.awards[id];
  await page.reload();
  await expect(interactions).toBeVisible();
  await expect(individual).toHaveCount(0);
  for (const id of Object.keys(report.awards)) delete report.awards[id as keyof typeof report.awards];
  await page.reload();
  await expect(interactions).toHaveCount(0);
});

test("l’historique classe Botanic selon les points affichés même lorsqu’il a joué moins de manches", async ({ page, browser, baseURL }, testInfo) => {
  await signIn(page, "LecteurScores", true);
  const id = "00000000-0000-4000-8000-000000000001:1";
  const endedAt = Date.UTC(2026, 11, 14, 23, 2);
  const participants = [
    { name: "Alice", rounds: 3, scoreSum: 25, rank: 1, total: 25 },
    { name: "Bobby", rounds: 3, scoreSum: 28, rank: 2, total: 28 },
    { name: "Botanic", rounds: 1, scoreSum: 13, botAlias: true as const },
    { name: "Camille", rounds: 3, scoreSum: 40, rank: 3, total: 40 },
    { name: "Denis", rounds: 3, scoreSum: 57, rank: 4, total: 57 },
  ];
  const report: SavedMatch = { id, startedAt: endedAt - 300_000, endedAt, status: "finished", partial: false, rounds: 3, awards: {},
    players: participants.map((player) => ({ id: player.name, wins: 0, bestScore: null, dutch: 0, dutchWon: 0,
      reactions: 0, penalties: 0, exchanges: 0, ...player })),
  };
  async function checkHistory(tab: Page) {
    await tab.route("**/api/matches/recent", (route) => route.fulfill({ json: { matches: [{ id, date: endedAt, status: "finished" }] } }));
    await tab.route(`**/api/matches/${encodeURIComponent(id)}`, (route) => route.fulfill({ json: report }));
    await tab.goto("/mes-parties");
    await tab.locator(".archive-list").getByRole("link").click();
    const table = tab.getByRole("table", { name: "Classement des participants" });
    await expect(table.getByRole("rowheader")).toHaveText(["Botanic", "Alice", "Bobby", "Camille", "Denis"]);
    await expect(table.locator("tbody td:last-child")).toHaveText(["13", "25", "28", "40", "57"]);
    await expect(table.locator("tbody td:first-child")).toHaveText(["1", "2", "3", "4", "5"]);
    return table;
  }
  const phone = await browser.newPage({ baseURL, storageState: await page.context().storageState(), deviceScaleFactor: 3,
    isMobile: true, hasTouch: true, viewport: { width: 360, height: 640 } });
  try {
    const table = await checkHistory(phone);
    for (const [label, width, height] of [
      ["1080x1920", 360, 640], ["1080x2340", 360, 780], ["1080x2400", 360, 800], ["paysage", 780, 360],
    ] as const) {
      await phone.setViewportSize({ width, height });
      await expect(table).toBeVisible();
      const bounds = (await table.boundingBox())!;
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await phone.screenshot({ path: testInfo.outputPath(`classement-${label}.png`), fullPage: true });
    }
  } finally { await phone.close(); }
  await page.setViewportSize({ width: 1280, height: 800 });
  await checkHistory(page);
  await page.screenshot({ path: testInfo.outputPath("classement-ordinateur.png"), fullPage: true });
});

test("un ami rejoint une table pleine après la manche et le bilan garde le bot remplacé", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(110_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  const server = "http://127.0.0.1:15301";
  try {
    await fixDeckOrder(host);
    await host.setViewportSize({ width: 390, height: 844 });
    await signIn(host, "HoteSwapBot", true);
    await signIn(guest, "AmiSwapBot", true);
    const hostId = (await (await host.request.get(`${server}/api/session`)).json()).account.id;
    const guestId = (await (await guest.request.get(`${server}/api/session`)).json()).account.id;
    expect((await host.request.post(`${server}/api/friends/${guestId}`,
      { headers: { Origin: baseURL! }, data: { action: "request" } })).ok()).toBe(true);
    expect((await guest.request.post(`${server}/api/friends/${hostId}`,
      { headers: { Origin: baseURL! }, data: { action: "accept" } })).ok()).toBe(true);
    for (const page of [host, guest]) {
      const settings = await openSettings(page);
      await settings.getByRole("combobox", { name: "Thème" }).selectOption({ label: "Standard" });
      await settings.getByRole("button", { name: "Fermer les paramètres" }).click();
    }

    await host.getByRole("button", { name: "Créer un Hub" }).click();
    const lobbyAdd = host.getByRole("button", { name: "Ajouter un bot" });
    for (let count = 2; count <= 5; count++) {
      await lobbyAdd.click();
      await expect(host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(count);
    }
    await host.getByRole("slider", { name: "Fin de partie" }).press("End");
    await game(host).click();
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 10_000 });
    await host.evaluate(() => { Math.random = () => 0; });
    const management = await openManagement(host);
    const bots = management.getByRole("listitem");
    await expect(bots).toHaveCount(4);
    const replacedBot = await bots.first().locator("strong").innerText();
    await management.screenshot({ path: testInfo.outputPath("ajouter-un-bot-en-jeu.png") });
    await management.getByRole("button", { name: "Ajouter un bot" }).click();
    await expect(bots).toHaveCount(5);
    await expect(management.getByRole("button", { name: "Ajouter un bot" })).toHaveCount(0);
    await management.screenshot({ path: testInfo.outputPath("gestion-table-avec-bots.png") });
    await management.getByRole("button", { name: "Fermer", exact: true }).click();

    await host.getByRole("button", { name: "Ajouter des amis", exact: true }).click();
    await host.getByRole("button", { name: "Inviter AmiSwapBot", exact: true }).click();
    await host.getByRole("button", { name: "Fermer · Amis connectés" }).click();
    const invitation = guest.getByRole("dialog", { name: "Invitation à un Hub" });
    await invitation.getByRole("button", { name: "Rejoindre le Hub" }).click();
    await expect(guest.getByRole("heading", { name: "En attente de la prochaine manche" })).toBeVisible();
    await expect(host.getByRole("complementary", { name: "Joueurs en attente" })).toContainText("AmiSwapBot");
    await expect(host.locator(".table-player")).toHaveCount(5);
    await guest.screenshot({ path: testInfo.outputPath("ami-en-attente-dans-un-hub-plein.png") });

    await expectLocalTurn(host, 25_000);
    await drawDeck(host).click();
    await host.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(host);
    await expect(guest.getByText("Tu entreras en jeu à la prochaine manche.")).toBeVisible({ timeout: 40_000 });
    await expect(host.getByRole("region", { name: `Main de ${replacedBot}`, exact: true })).toBeVisible();
    await expect(host.getByRole("complementary", { name: "Joueurs en attente" })).toContainText("AmiSwapBot");
    await host.screenshot({ path: testInfo.outputPath("ami-admis-et-score-du-bot.png") });
    await host.getByRole("button", { name: "Manche suivante", exact: true }).click();
    await expect(guest.locator(".game-table")).toHaveAttribute("data-player-count", "6");
    await expect(guest.locator(".position-bottom .player-name-text")).toHaveText("AmiSwapBot");
    await expect(guest.locator(".game-table").getByText(replacedBot, { exact: true })).toHaveCount(0);

    await leaveAndReadReport(host, guest);
    await expect(host).toHaveURL(/\/bilans\//);
    const report = host.getByRole("table", { name: "Classement des participants" });
    await expect(report.getByRole("columnheader")).toHaveText(["Rang", "Joueur", "RN", "Total"]);
    await expect(host.getByText(/La moyenne de points par manche terminée détermine le rang/)).toHaveCount(0);
    await expect(host.getByRole("heading", { name: "Participants hors classement" })).toHaveCount(0);
    await expect(report.getByRole("rowheader")).toHaveCount(7);
    const bot = report.getByRole("row", { name: new RegExp(replacedBot) });
    await expect(bot.getByRole("cell").first()).toHaveText(/^\d+$/);
    await expect(bot.getByRole("cell").last()).toHaveText(/^\d+$/);
    const friend = report.getByRole("row", { name: /AmiSwapBot/ });
    await expect(friend.getByRole("cell").first()).toHaveText("—");
    await expect(friend.getByRole("cell").last()).toHaveText("0");
    const ranking = host.getByRole("region", { name: "Classement des participants" });
    await ranking.screenshot({ path: testInfo.outputPath("classement-unique-joueurs-et-bots.png") });
    await host.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => host.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expect.poll(() => ranking.evaluate((region) =>
      region.querySelector("table")!.getBoundingClientRect().right <= region.getBoundingClientRect().right,
    )).toBe(true);
    await ranking.screenshot({ path: testInfo.outputPath("classement-unique-320px.png") });
  } finally { await guest.close(); }
});

test("la disparition du dernier humain ferme la table des bots avec un bilan partiel", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(40_000);
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    await signIn(host, "AlicePause", true);
    await openAsGuest(guest);
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await host.getByRole("button", { name: "Ajouter un bot" }).click();
    await expect(game(host)).toBeEnabled({ timeout: 12_000 });
    await game(host).click();
    await expect(host.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
    await expect(guest.getByText("Hub de AlicePause", { exact: true })).toBeVisible();
    await host.evaluate(() => window.dispatchEvent(new Event("offline")));
    await host.context().setOffline(true);
    await expect(guest.getByText("Hub de AlicePause", { exact: true })).toHaveCount(0);
    await host.context().setOffline(false);
    await host.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(ready(host)).toBeVisible();
    await expect(host.getByText(/Bilan partiel établi/)).toBeVisible();
    await expect(host.getByRole("group", { name: "Totaux" })).toContainText("1 partie");
    await expect(host.getByRole("heading", { name: "Classement officiel" })).toHaveCount(0);
    await host.screenshot({ path: testInfo.outputPath("01-bilan-partiel-apres-deconnexion.png"), fullPage: true });
  } finally { await guest.close(); }
});

test("l’inscription affiche les règles et signale les erreurs sous chaque champ", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/compte");
  await page.getByRole("button", { name: "S’inscrire", exact: true }).click();
  const pseudo = page.getByLabel("Pseudo", { exact: true });
  const secret = page.getByLabel("Mot de passe", { exact: true });
  const submit = page.getByRole("button", { name: "Créer mon compte", exact: true });
  const rules = page.locator(".registration-rules li");
  const invalidRules = rules.filter({ has: page.locator(".lucide-circle") });
  const validRules = rules.filter({ has: page.locator(".lucide-check") });
  await expect(rules).toHaveText(["5 à 15 caractères.", "Lettres A–Z et chiffres, avec une lettre au début.", "5 à 128 caractères."]);
  await expect(invalidRules).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath("inscription-regles-mobile.png") });

  const attempts: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/accounts" && request.method() === "POST") attempts.push(request.url());
  });
  await pseudo.fill("Ax");
  await secret.fill("abc");
  await expect(validRules).toHaveCount(1);
  await submit.click();
  await expect(pseudo).toBeFocused();
  await expect(pseudo).toHaveAccessibleDescription(/Ton pseudo doit faire 5 à 15 caractères/);
  await expect(secret).toHaveAccessibleDescription(/Ton mot de passe doit faire 5 à 128 caractères/);
  expect(attempts).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath("inscription-erreurs-mobile.png") });

  await pseudo.fill("1Abcd");
  await secret.fill("x".repeat(129));
  await expect(validRules).toHaveCount(1);
  await expect(pseudo).toHaveAccessibleDescription(/Commence ton pseudo par une lettre/);
  await expect(secret).toHaveAttribute("aria-invalid", "true");
  await pseudo.fill("Elo42");
  await secret.fill(password);
  await expect(validRules).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath("inscription-validee-ordinateur.png") });

  await submit.click();
  await expect(page).toHaveURL("/");
  expect(attempts).toHaveLength(1);
  await page.goto("/compte");
  await page.getByRole("button", { name: "Se déconnecter" }).click();
  await expect(page).toHaveURL("/");
  await page.goto("/compte");
  await page.getByRole("button", { name: "S’inscrire", exact: true }).click();
  await pseudo.fill("Elo42");
  await secret.fill(password);
  await submit.click();
  await expect(pseudo).toHaveAccessibleDescription(/Ce nom est déjà utilisé/);
  await expect(secret).toHaveAttribute("aria-invalid", "false");
});

test("un membre non hôte invite ses amis depuis une liste ouverte et actualisée", async ({ page: host, browser, baseURL }, testInfo) => {
  const guest = await browser.newPage({ baseURL, viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, hasTouch: true });
  const friend = await browser.newPage({ baseURL });
  const server = "http://127.0.0.1:15301";
  const headers = { Origin: baseURL! };
  try {
    await signIn(host, "HotePlaces", true);
    await signIn(friend, "AmiPlaces", true);
    const friendId = (await (await friend.request.get(server + "/api/session")).json()).account.id;
    const fake = Array.from({ length: 60 }, (_, i) => ({
      id: randomBytes(16).toString("hex"), name: "Joueur " + String(60 - i).padStart(2, "0"),
      avatarStyle: null, rating: 0, online: true, playing: i % 2 === 0,
    }));
    for (const endpoint of ["friends", "account/summary"]) {
      await guest.route("**/api/" + endpoint, async (route) => {
        const response = await route.fetch();
        if (!response.ok()) return route.fulfill({ response });
        const json = await response.json();
        const list = endpoint === "friends" ? json : json.friends;
        const friends = { ...list, friends: [...list.friends, ...fake] };
        await route.fulfill({ response, json: endpoint === "friends" ? friends : { ...json, friends } });
      });
    }
    await signIn(guest, "InvitePlaces", true);
    const guestId = (await (await guest.request.get(server + "/api/session")).json()).account.id;
    expect((await guest.request.post(server + "/api/friends/" + friendId, { headers, data: { action: "request" } })).ok()).toBe(true);
    expect((await friend.request.post(server + "/api/friends/" + guestId, { headers, data: { action: "accept" } })).ok()).toBe(true);
    await host.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await join(guest, "HotePlaces");
    await game(host).click();
    const plus = (page: Page) => page.getByRole("button", { name: "Ajouter des amis", exact: true });
    await expect(plus(host)).toBeVisible();
    await plus(guest).click();
    const popup = guest.getByRole("dialog", { name: "Amis connectés" });
    const list = popup.getByRole("list", { name: "Liste d’amis à inviter" });
    const invite = list.getByRole("button", { name: "Inviter AmiPlaces" });
    await expect(list.getByRole("listitem")).toHaveCount(61);
    await expect(list.getByRole("button").first()).toHaveAccessibleName("Inviter AmiPlaces");
    for (const [width, height] of [[360, 640], [780, 360], [1280, 800]]) {
      await guest.setViewportSize({ width, height });
      const grid = await list.evaluate((node) => ({
        columns: getComputedStyle(node).gridTemplateColumns.split(" ").length,
        scroll: node.scrollHeight > node.clientHeight,
      }));
      expect(grid).toEqual({ columns: 3, scroll: true });
      await popup.screenshot({ path: testInfo.outputPath("invitation-" + width + ".png"), scale: "css" });
    }
    await invite.click();
    await expect(invite).toHaveAccessibleDescription("Invitation envoyée");
    await friend.getByRole("dialog", { name: "Invitation à un Hub" }).getByRole("button", { name: "Refuser" }).click();
    await expect(invite).toHaveAccessibleDescription("Invitation refusée");
    await expect(popup).toBeVisible();
    await friend.close();
    await expect(invite).toHaveCount(0);
    await popup.getByRole("button", { name: "Fermer · Amis connectés" }).click();
    const seats = (page: Page) => page.locator(".table-player").evaluateAll((nodes) =>
      nodes.map((node) => [node.getAttribute("data-hand-player"), [...node.classList].find((name) => name.startsWith("position-"))]));
    const before = await seats(guest);
    expect(before.length).toBeGreaterThanOrEqual(2);
    expect(new Set((await seats(host)).map(([id]) => id))).toEqual(new Set(before.map(([id]) => id)));
    await guest.reload();
    await expect.poll(() => seats(guest), { timeout: 15_000 }).toEqual(before);
  } finally { await Promise.all([guest.close(), friend.close()]); }
});
test("le mode hors ligne masque la session et synchronise la partie contre un bot", async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  const player = await browser.newPage({ baseURL, viewport: { width: 360, height: 800 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const observer = await browser.newPage({ baseURL });
  const api = "http://127.0.0.1:15301/api";
  const toggle = player.getByRole("switch", { name: "Mode hors ligne" });
  const playerId = async (page: Page) => (await (await page.request.get(`${api}/session`)).json()).account.id as string;
  try {
    await fixDeckOrder(player);
    await signIn(player, "JoueurDiscret", true);
    await signIn(observer, "AmiObservateur", true);
    const id = await playerId(player);
    const observerId = await playerId(observer);
    const online = async () => {
      const friends: FriendsList = await (await observer.request.get(`${api}/friends`)).json();
      return friends.friends.find((entry) => entry.id === id)?.online;
    };
    expect((await observer.request.post(`${api}/friends/${id}`, {
      headers: { Origin: baseURL! }, data: { action: "request" },
    })).ok()).toBe(true);
    expect((await player.request.post(`${api}/friends/${observerId}`, {
      headers: { Origin: baseURL! }, data: { action: "accept" },
    })).ok()).toBe(true);
    await expect.poll(online).toBe(true);

    await player.reload();
    await expect(toggle).not.toBeChecked();
    expect(await online()).toBe(false);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(player.getByText("Mode hors ligne activé", { exact: true })).toBeVisible();
    await expect(player.locator(".brand-lockup")).toHaveCSS("filter", "grayscale(1)");
    const settings = player.getByRole("button", { name: "Paramètres du jeu" });
    expect((await toggle.boundingBox())?.width).toBe((await settings.boundingBox())?.width);
    await player.screenshot({ path: testInfo.outputPath("mode-hors-ligne-mobile.png") });
    for (const [width, height] of [[360, 640], [360, 780], [780, 360], [1280, 800]]) {
      await player.setViewportSize({ width, height });
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await expect(player.getByText("Mode hors ligne activé", { exact: true })).toBeInViewport({ ratio: 1 });
      expect(await player.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await player.setViewportSize({ width: 360, height: 800 });

    await observer.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await expect(observer.getByRole("heading", { name: "Hub de AmiObservateur" })).toBeVisible();
    const invitation = await observer.evaluate(async (id) => {
      const moduleUrl = "/src/network/socket.ts";
      const { socket } = await import(moduleUrl);
      const hubId = JSON.parse(sessionStorage.getItem("ficodutch-hub-session")!).hubId;
      return socket.timeout(2_000).emitWithAck("hub:invite-friends", { hubId, ids: [id] });
    }, id);
    expect(invitation).toHaveProperty("error");
    await expect(player.getByRole("dialog", { name: "Invitation à un Hub" })).toHaveCount(0);
    await observer.getByRole("button", { name: "Annuler", exact: true }).click();

    await player.getByRole("button", { name: "Créer un hub hors ligne" }).click();
    await expect(toggle).toHaveCount(0);
    await expect(observer.locator(".hub-item").filter({ hasText: "JoueurDiscret" })).toHaveCount(0);
    await player.getByRole("button", { name: "Ajouter un bot" }).click();
    await player.getByRole("button", { name: "Lancer la partie" }).click();
    await expectLocalTurn(player, 35_000);
    await drawDeck(player).click();
    await player.getByRole("button", { name: "Annoncer Dutch en fin de tour" }).click();
    await discardDrawn(player);
    await expect(player.locator(".round-results")).toBeVisible({ timeout: 25_000 });
    expect(await online()).toBe(false);
    const gameSettings = await openSettings(player);
    await gameSettings.getByRole("button", { name: "Quitter la table", exact: true }).click();
    await resolveTableDeparture(player);
    await expect(toggle).toBeChecked();
    await expect.poll(async () => {
      const { matches } = await (await player.request.get(`${api}/matches/recent`)).json();
      return matches.length;
    }).toBe(1);
    const publicProfile = await observer.request.get(`${api}/players/${id}`);
    expect(publicProfile.ok()).toBe(true);
    expect(await publicProfile.json()).toMatchObject({ id, rounds: 1 });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    expect(await online()).toBe(true);
    await player.screenshot({ path: testInfo.outputPath("mode-en-ligne-mobile.png") });
    await toggle.click();
    await expect(toggle).toBeChecked();
    const reconnectAt = Date.now();
    await player.reload();
    await expect(toggle).not.toBeChecked();
    expect(await online()).toBe(false);
    await expect.poll(online).toBe(true);
    expect(Date.now() - reconnectAt).toBeGreaterThanOrEqual(3_000);
  } finally {
    await player.close();
    await observer.close();
  }
});
