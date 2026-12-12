import { guestName } from "./tableFlow";
import { expect, test, type Page } from "@playwright/test";
import { chatLayout, drawDeck, expectScreenFits, fixDeckOrder, openLobby, openTwoPlayerHub, expectLocalTurn } from "./tableFlow";
import roundTiming from "../../shared/roundTiming.json" with { type: "json" };

const chat = (page: Page) => page.getByRole("region", { name: "Chat du Hub" });
const messages = (page: Page) => page.getByRole("log", { name: "Messages du Hub" });
const emoji = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^Envoyer l’[eé]moji ${label}$`) });
const bubble = (page: Page, label: string) => page.getByRole("status", { name: label });
const tableEmojis = (page: Page) => page.getByRole("button", { name: "Émojis de la table" });
const tableChoices = (page: Page) => page.getByRole("group", { name: "Choisir un émoji de table" });

async function expectToolbarBelowTable(page: Page) {
  const board = (await page.locator(".game-table").boundingBox())!;
  const toolbar = (await tableEmojis(page).boundingBox())!;
  expect(toolbar.y).toBeGreaterThan(board.y + board.height);
  await expect(tableEmojis(page)).toBeInViewport({ ratio: 1 });
  await expectScreenFits(page);
}

test("le chat garde l’historique de son Hub et les emojis de table disparaissent", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  test.setTimeout(70_000);
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  const newcomer = await browser.newPage({ baseURL });
  try {
    const start = await openTwoPlayerHub(host, guest, "AliceChat", "BobChat");
    await openLobby(newcomer, "ChloeChat");
    await newcomer.getByRole("button", { name: "Créer un Hub" }).click();
    await expect(chat(newcomer)).toBeVisible();

    const input = chat(guest).getByRole("textbox", { name: "Message du Hub" });
    const content = "<b>Salut tout le monde !</b>";
    await input.fill(content);
    await input.press("Enter");
    await expect(messages(host)).toContainText(content);
    await expect(messages(host)).toContainText(`${guestName("BobChat")}`);
    await expect(messages(host).locator("b")).toHaveCount(0);
    await expect(input).toHaveValue("");
    await input.fill("Message trop rapide");
    await input.press("Enter");
    const emojiPicker = host.getByRole("button", { name: "Émojis du Hub" });
    const emojiOptions = host.getByRole("group", { name: "Choisir un émoji" });
    const logHeight = (await messages(host).boundingBox())!.height;
    await expect(emojiOptions).not.toBeVisible();
    await emojiPicker.click();
    await expect(emojiOptions.getByRole("button")).toHaveCount(16);
    expect((await messages(host).boundingBox())!.height).toBe(logHeight);
    await host.screenshot({ path: testInfo.outputPath("00-selecteur-emojis-hub.png") });
    await emoji(host, "Cadeau").click();
    await expect(emojiOptions).not.toBeVisible();
    await expect(messages(guest).getByRole("img", { name: "Cadeau" })).toBeVisible();
    await expect(messages(guest)).toContainText(`${guestName("AliceChat")}`);
    await expect(messages(host)).not.toContainText("Message trop rapide");
    await expect(chat(guest).getByRole("status")).toContainText("Attends un instant");
    await expect(input).toHaveValue("Message trop rapide");
    await input.clear();
    await expect(messages(newcomer)).toHaveText("Aucun message pour le moment.");
    await chat(guest).screenshot({ path: testInfo.outputPath("01-chat-lobby-portrait.png") });

    await newcomer.getByRole("button", { name: "Annuler", exact: true }).click();
    await newcomer.locator(".hub-item").filter({ hasText: `Hub de ${guestName("AliceChat")}` })
      .getByRole("button", { name: "Rejoindre", exact: true }).click();
    await expect(messages(newcomer)).toContainText(content);
    await expect(messages(host)).toContainText(content);
    const arrival = messages(host).locator(".chat-system strong").filter({ hasText: `${guestName("ChloeChat")} rejoint le Hub.` });
    await expect(arrival).toHaveCount(1);
    await expect(arrival).toHaveCSS("font-weight", "700");
    await expect(host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(3);

    const variantNames = ["Joker +", "+1 / -1", "Pose infinie", "6 cartes"];
    for (const name of variantNames) {
      await host.getByRole("button", { name, exact: true }).click();
      await expect(guest.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    await start.click();
    await expectLocalTurn(newcomer, roundTiming.roundStartMs + roundTiming.dealingMs + roundTiming.memorizationMs + 5_000);
    for (const page of [host, guest, newcomer]) {
      await expect(chat(page)).toHaveCount(0);
      await expect(page.getByRole("textbox", { name: "Message du Hub" })).toHaveCount(0);
    }
    await guest.setViewportSize({ width: 320, height: 620 });
    await expect(tableChoices(guest)).toHaveCount(0);
    const variants = guest.getByRole("group", { name: "Variantes actives" });
    for (const name of variantNames) await expect(variants.getByRole("img", { name, exact: true })).toBeInViewport({ ratio: 1 });

    const help = guest.getByRole("button", { name: "Aide des cartes action" });
    const guide = guest.getByRole("complementary", { name: "Aide des cartes action" });
    await expect(guide).toBeVisible();
    await help.tap();
    await expect(guide).toHaveCount(0);
    await help.tap();
    await expect(help).toHaveAttribute("aria-pressed", "true");
    await expect(guide).toBeInViewport({ ratio: 1 });
    await expect(guide.getByRole("img")).toHaveCount(5);
    await expect(guide.getByText("Roi noir = 0 point", { exact: true })).toBeVisible();
    const card = guide.getByRole("img", { name: "10", exact: true });
    await expect(card).toHaveCSS("width", "17px");
    await expect(card).toHaveCSS("height", "21px");
    await expect(card.locator(".card-face")).toHaveCSS("font-size", "12px");
    const hand = (await guest.locator(".position-bottom .player-cards").boundingBox())!;
    const guideBox = (await guide.boundingBox())!;
    const board = await guest.locator(".game-table").evaluate((table) =>
      table.getBoundingClientRect().left + parseFloat(getComputedStyle(table).borderLeftWidth));
    expect(guideBox.x - board).toBeCloseTo(4, 0);
    expect(guideBox.x + guideBox.width).toBeLessThan(hand.x);
    expect(guideBox.y + guideBox.height).toBeGreaterThan(hand.y);
    await guest.screenshot({ path: testInfo.outputPath("09-aide-cartes-portrait.png") });
    await help.tap();
    await expect(guide).toHaveCount(0);

    await tableEmojis(guest).tap();
    const choices = tableChoices(guest).getByRole("button");
    await expect(choices).toHaveCount(16);
    await expect(choices.first()).toHaveAccessibleName("Envoyer l’émoji Demande de pause");
    for (const choice of await choices.all()) await expect(choice).toBeInViewport({ ratio: 1 });
    await expect(choices.first()).toHaveCSS("filter", "grayscale(1)");
    await expect(bubble(host, `${guestName("BobChat")} · Salut`)).toHaveCount(0);
    await guest.screenshot({ path: testInfo.outputPath("10-emojis-portrait.png") });
    await tableEmojis(guest).tap();
    await expect(tableChoices(guest)).toHaveCount(0);
    await tableEmojis(guest).tap();
    await emoji(guest, "Chut").tap();
    await expect(tableChoices(guest)).toHaveCount(0);
    await expect(bubble(host, `${guestName("BobChat")} · Chut`)).toBeVisible();
    await expect(bubble(newcomer, `${guestName("BobChat")} · Chut`)).toBeVisible();
    await expectToolbarBelowTable(guest);

    await tableEmojis(host).press("Enter");
    await emoji(host, "Bravo").click();
    const reaction = bubble(guest, `${guestName("AliceChat")} · Bravo`);
    await expect(reaction).toBeVisible();
    const visibleSince = Date.now();
    await expect(bubble(newcomer, `${guestName("AliceChat")} · Bravo`)).toBeVisible();
    await expect(reaction).toHaveCSS("animation-name", "table-emoji-zoom");
    await expect(reaction).toHaveCSS("opacity", "1");
    await reaction.evaluate(async (element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    const placement = await reaction.evaluate((element) => {
      const emojiBox = element.getBoundingClientRect();
      const name = element.closest(".player-name")!.getBoundingClientRect();
      return { gap: name.top - emojiBox.bottom, offset: emojiBox.x + emojiBox.width / 2 - name.x - name.width / 2 };
    });
    expect(placement.gap).toBeGreaterThanOrEqual(0);
    expect(placement.offset).toBeCloseTo(0, 0);
    await guest.screenshot({ path: testInfo.outputPath("02-reaction-table-portrait.png") });
    await expect(reaction).toHaveCount(0, { timeout: 6_000 });
    expect(Date.now() - visibleSince).toBeGreaterThan(4_500);

    await guest.setViewportSize({ width: 844, height: 390 });
    await expectToolbarBelowTable(guest);
    await tableEmojis(guest).press("Enter");
    await expect(emoji(guest, "Cœur")).toBeInViewport({ ratio: 1 });
    await guest.screenshot({ path: testInfo.outputPath("03-choix-emojis-paysage.png") });
    await guest.keyboard.press("Escape");
    await expect(tableChoices(guest)).toHaveCount(0);
    await tableEmojis(guest).tap();
    await guest.touchscreen.tap(9, 9);
    await expect(tableChoices(guest)).toHaveCount(0);
    await tableEmojis(guest).tap();
    await emoji(guest, "Demande de pause").tap();
    await expect(bubble(host, `${guestName("BobChat")} · Demande de pause`)).toBeVisible();
    await expect(drawDeck(newcomer)).toBeEnabled();

    await host.getByRole("button", { name: "Mettre la partie en pause" }).click();
    await expect(messages(host)).toContainText(content);
    await expect(input).toBeEnabled();
    const typing = chat(host).locator(".chat-typing-text");
    await expect(typing).toBeEmpty();
    const pausedLayout = await chatLayout(host);
    await input.fill("Je prépare un message pendant la pause.");
    await expect(typing).toHaveText(`${guestName("BobChat")} est en train d’écrire…`);
    expect(await chatLayout(host)).toEqual(pausedLayout);
    await expect(messages(host).getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("11-chat-pause-indicateur.png") });
    await input.clear();
    await expect(typing).toBeEmpty();
    expect(await chatLayout(host)).toEqual(pausedLayout);
    await guest.evaluate(() => window.dispatchEvent(new Event("offline")));
    const disconnected = messages(host).locator(".chat-system strong").filter({ hasText: `${guestName("BobChat")} se déconnecte.` });
    await expect(disconnected).toHaveCount(1);
    await guest.reload();
    await expect(messages(guest)).toContainText(content);
    await expect(messages(guest).locator(".chat-system strong").filter({ hasText: `${guestName("BobChat")} se reconnecte.` })).toHaveCount(1);
    await expect(arrival).toHaveCount(1);
    await guest.screenshot({ path: testInfo.outputPath("chat-apres-reconnexion.png") });
  } finally {
    await Promise.all([guest.close(), newcomer.close()]);
  }
});
