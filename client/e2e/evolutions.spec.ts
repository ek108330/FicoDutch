import { expect, test, type Page } from "@playwright/test";
import type { FriendsList } from "../../shared/friends";
import { chooseHomeTheme, fixDeckOrder } from "./tableFlow";

const createHub = (page: Page) => page.getByRole("button", { name: "Créer un Hub", exact: true });
const name = (page: Page) => page.locator(".home-identity > span:last-child");
const roster = (page: Page) => page.getByRole("list", { name: "Joueurs présents" });

async function openGuest(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Jouer en invité", exact: true }).click();
  await expect(name(page)).toHaveText(/^[A-Z][a-z]+[A-Z][a-z]+\d*$/);
  return name(page).innerText();
}

async function register(page: Page, pseudo: string, screenshot?: string) {
  await page.goto("/compte/inscription");
  await page.getByLabel("Pseudo", { exact: true }).fill(pseudo);
  await page.getByLabel("Mot de passe", { exact: true }).fill("essai");
  await page.getByRole("button", { name: "Changer d’icône" }).click();
  if (screenshot) await page.screenshot({ path: screenshot });
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(name(page)).toHaveText(pseudo);
}

test("les invités gardent leurs initiales et leur aide après une reconnexion", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(55_000);
  await fixDeckOrder(host);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const guest = await context.newPage();
    const hostName = await openGuest(host);
    const guestName = await openGuest(guest);
    expect(guestName).not.toBe(hostName);
    const otherTab = await context.newPage();
    expect(await openGuest(otherTab)).toBe(guestName);
    await expect(guest.locator(".home-identity .guest-avatar-initials")).toHaveText(guestName.match(/[A-Z]/g)!.join(""));
    await guest.screenshot({ path: testInfo.outputPath("identite-invite-mobile.png") });
    await otherTab.close();
    await createHub(host).click();
    await guest.locator(".hub-item").filter({ hasText: `Hub de ${hostName}` }).getByRole("button", { name: "Rejoindre" }).click();
    await expect(roster(host)).toContainText(guestName);
    await host.getByRole("button", { name: "Lancer la partie" }).click();
    const guide = guest.getByRole("button", { name: "Aide des cartes action" });
    await expect(guide).toHaveAttribute("aria-pressed", "true", { timeout: 27_000 });
    await guest.screenshot({ path: testInfo.outputPath("aide-automatique-mobile.png") });
    await guide.click();
    await expect(guide).toHaveAttribute("aria-pressed", "false");
    await guest.reload();
    await expect(guide).toHaveAttribute("aria-pressed", "false", { timeout: 12_000 });
    await guest.screenshot({ path: testInfo.outputPath("aide-masquee-apres-reprise.png") });
  } finally { await context.close(); }
});

test("un nouveau compte affiche H-24 et aucun rang dans le classement", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page, "JoueurProtege", testInfo.outputPath("inscription-icone-mobile.png"));
  await page.getByRole("button", { name: "Classement", exact: true }).click();
  const table = page.getByRole("table", { name: "Classement des joueurs" });
  const row = table.getByRole("row").filter({ has: page.getByRole("link", { name: "JoueurProtege", exact: true }) });
  const directory = page.locator(".directory-card");
  const next = page.getByRole("navigation", { name: "Pages des joueurs" }).getByRole("button", { name: "Suivant" });
  await expect(directory).toHaveAttribute("aria-busy", "false");
  while (!(await row.count()) && await next.isVisible()) {
    await next.click();
    await expect(directory).toHaveAttribute("aria-busy", "false");
  }
  await expect(row.locator(".rn-badge")).toHaveText("H-24");
  await expect(row.locator(".directory-position")).toHaveText("-");
  expect(await row.evaluate((entry) => {
    const siblings = Array.from(entry.parentElement!.children);
    const later = siblings.slice(siblings.indexOf(entry) + 1);
    return later.every((player) => player.querySelector(".rn-badge")?.getAttribute("data-rn-band") === "pending");
  })).toBe(true);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("classement-protection-mobile.png") });
});

test("un humain peut reprendre le nom d’un bot et le suffixe est partagé par le Hub", async ({ page: host, browser, baseURL }, testInfo) => {
  const guest = await browser.newPage({ baseURL });
  try {
    await register(host, "HoteDesBots");
    await chooseHomeTheme(host, "Pokémon");
    await createHub(host).click();
    let alias = "";
    for (let count = 0; count < 4 && !alias; count++) {
      await host.getByRole("button", { name: "Ajouter un bot" }).click();
      const botNames = roster(host).getByRole("listitem").filter({ has: host.getByRole("img", { name: "Bot", exact: true }) })
        .locator(".lobby-player-name");
      await expect(botNames).toHaveCount(count + 1);
      alias = (await botNames.allTextContents()).find((label) => /^[A-Za-z]{5,15}$/.test(label)) ?? "";
    }
    expect(alias).not.toBe("");
    await register(guest, alias);
    await guest.locator(".hub-item").filter({ hasText: "Hub de HoteDesBots" }).getByRole("button", { name: "Rejoindre" }).click();
    for (const page of [host, guest]) {
      await expect(roster(page).getByText(alias, { exact: true })).toBeVisible();
      await expect(roster(page).getByText(`${alias}Bot`, { exact: true })).toBeVisible();
    }
    await host.setViewportSize({ width: 1280, height: 800 });
    await host.screenshot({ path: testInfo.outputPath("conflit-bot-hub-ordinateur.png") });
  } finally { await guest.close(); }
});

test("la même liste compacte d’amis s’affiche à l’accueil et sous la tuile du Hub", async ({ page, browser, baseURL }, testInfo) => {
  const data: FriendsList = {
    friends: ["WilliamWallaceW", "Camille", "AugusteDeParis", "Noemie", "Bernard", "Sophie", "Laurent", "Pauline", "Charles", "Gustave"]
      .map((name, index) => ({ id: `ami-test-${index}`, name, rating: 50 + index, avatarStyle: index, avatarPhotoId: null, online: index < 8, playing: index === 1,
        ...(index === 0 && { ratingAt: Date.now() + 86_399_000 }) })),
    incoming: [],
  };
  await register(page, "AlexisCompact");
  const { account } = await (await page.request.get("http://127.0.0.1:15301/api/session")).json() as { account: { id: string } };
  const headers = { "Access-Control-Allow-Origin": baseURL!, "Access-Control-Allow-Credentials": "true" };
  await page.route("**/api/account/summary", (route) => route.fulfill({ headers, json: {
    accountId: account.id, friends: data, rewards: { badges: [], population: {}, counters: {} },
  } }));
  await page.route("**/api/friends", (route) => route.fulfill({ headers, json: data }));
  const host = await browser.newPage({ baseURL });
  const hubName = await openGuest(host);
  await createHub(host).click();
  await expect(roster(host)).toBeVisible();
  await page.goto("/");
  await page.bringToFront();
  const list = page.getByRole("list", { name: "Liste d’amis" });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(10);
  const hubs = page.getByRole("region", { name: "Hubs disponibles" });
  await expect(hubs.getByText(`Hub de ${hubName}`)).toBeVisible();
  const tutorial = page.locator(".home-tutorial");
  const header = page.locator(".home-top-bar");
  const creation = page.locator(".home-create");
  const shortcuts = page.getByRole("navigation", { name: "Raccourcis" });
  const friends = page.getByRole("region", { name: "Amis", exact: true });
  const longName = list.getByRole("link", { name: /^WilliamWallaceW/ });
  const label = longName.locator(".friend-name-label");
  await expect(longName.locator(".rn-badge")).toHaveText("H-24");

  const gridStyle = () => friends.evaluate((panel) => {
    const list = panel.querySelector("ul")!;
    const styles = (element: Element, properties: string[]) => properties.map((key) => getComputedStyle(element).getPropertyValue(key));
    return {
      panel: styles(panel, ["width", "border", "border-radius", "background-color", "padding"]),
      list: styles(list, ["grid-template-columns", "grid-auto-rows", "row-gap", "column-gap", "max-height", "overflow-y"]),
      cards: Array.from(list.children, (item) => ({
        tile: styles(item, ["width", "height", "border", "border-radius", "padding", "background-color"]),
        identity: styles(item.querySelector(".friend-identity")!, ["grid-template-columns", "font-size", "text-decoration-line", "text-align", "color"]),
      })),
    };
  });
  const homeGrids = new Map<number, Awaited<ReturnType<typeof gridStyle>>>();
  const viewports = [[320, 568, 2], [336, 640, 2], [348, 640, 3], [360, 640, 3],
    [375, 667, 3], [390, 844, 3], [430, 932, 3], [740, 360, 3], [1280, 800, 3]];
  for (const [width, height, columns] of viewports) {
    await page.setViewportSize({ width, height });
    const [bar, guide, create, directory, friendPanel, navigation] = await Promise.all(
      [header, tutorial, creation, hubs, friends, shortcuts].map((item) => item.boundingBox()),
    );
    expect(guide!.y - bar!.y - bar!.height).toBeCloseTo(5, 0);
    expect(create!.y).toBeGreaterThan(guide!.y + guide!.height);
    expect(create!.y - guide!.y - guide!.height).toBeLessThan(20);
    expect(directory!.y - create!.y - create!.height).toBeCloseTo(7, 0);
    expect(directory!.width).toBeCloseTo(create!.width, 0);
    expect(navigation!.y - friendPanel!.y - friendPanel!.height).toBeCloseTo(5, 0);
    await expect(shortcuts).toBeInViewport({ ratio: 1 });
    if (width >= 740) await expect(label).toHaveText("WilliamWallaceW");
    else await expect(label).toHaveText(/^[A-Za-z]{4,14}\.$/);
    if (width === 360) await expect(list.getByRole("link", { name: /^Camille/ }).locator(".friend-name-label")).toHaveText("Camille");
    const layout = await list.evaluate((element) => {
      const boundary = element.getBoundingClientRect();
      const cards = Array.from(element.children, (card) => card.getBoundingClientRect());
      const firstRow = cards.filter(({ top }) => top === cards[0].top);
      return { bottom: boundary.bottom, count: firstRow.length, widths: firstRow.map(({ width }) => width),
        secondBottom: cards[firstRow.length].bottom, thirdMiddle: cards[firstRow.length * 2].top + cards[0].height / 2,
        scrollable: element.scrollHeight > element.clientHeight,
        horizontalOverflow: [element, element.closest(".home-footer")!, document.documentElement]
          .some((container) => container.scrollWidth > container.clientWidth),
        labelsFit: Array.from(element.querySelectorAll(".friend-name-label"), (name) =>
          name.getBoundingClientRect().width <= name.parentElement!.getBoundingClientRect().width + 0.1).every(Boolean),
      };
    });
    expect(layout.count).toBe(columns);
    expect(layout.secondBottom).toBeLessThan(layout.bottom);
    expect(layout.thirdMiddle).toBeCloseTo(layout.bottom);
    expect(Math.max(...layout.widths) - Math.min(...layout.widths)).toBeLessThan(0.1);
    expect(layout.scrollable).toBe(true);
    expect(layout.horizontalOverflow).toBe(false);
    expect(layout.labelsFit).toBe(true);
    if ([320, 360, 390, 1280].includes(width)) {
      homeGrids.set(width, await gridStyle());
      await page.screenshot({ path: testInfo.outputPath(`amis-mobile-${width}.png`) });
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const home = page.locator(".home-page");
  await home.evaluate((element) => {
    element.style.setProperty("--native-safe-left", "25px");
    element.style.setProperty("--native-safe-right", "25px");
  });
  await expect.poll(() => list.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(2);
  await home.evaluate((element) => {
    element.style.removeProperty("--native-safe-left");
    element.style.removeProperty("--native-safe-right");
  });
  await expect.poll(() => list.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(3);
  await list.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(cards.last()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("amis-mobile-apres-defilement.png") });
  await page.getByRole("button", { name: "Masquer le didacticiel sur l’accueil" }).click();
  await expect(tutorial).toHaveCount(0);
  const bar = (await header.boundingBox())!;
  const create = (await creation.boundingBox())!;
  const directory = (await hubs.boundingBox())!;
  expect(create.y - bar.y - bar.height).toBeLessThan(20);
  expect(directory.y - create.y - create.height).toBeCloseTo(7, 0);
  await expect(hubs.getByRole("button", { name: "Rejoindre", exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("accueil-sans-didacticiel.png") });
  await expect(friends.getByRole("button", { name: "Demandes d’amitié" })).toBeVisible();
  await expect(list.getByRole("link")).toHaveCount(10);
  await createHub(page).click();
  const lobby = page.getByRole("region", { name: "Hub de AlexisCompact" });
  await expect(lobby).toBeVisible();
  await expect(cards).toHaveCount(10);
  await expect(friends.locator("header button")).toHaveCount(0);
  await expect(list.getByRole("link")).toHaveCount(0);
  await expect(list.getByRole("button", { name: /^WilliamWallaceW/ })).toBeEnabled();
  await expect(list.getByRole("button", { name: /^Camille/ })).toBeDisabled();
  await expect(list.getByRole("button", { name: /^Gustave/ })).toBeDisabled();
  for (const [width, height, columns] of viewports.filter(([width]) => homeGrids.has(width))) {
    await page.setViewportSize({ width, height });
    await expect.poll(gridStyle).toEqual(homeGrids.get(width));
    await expect.poll(() => list.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(columns);
    const panel = (await lobby.boundingBox())!;
    const friendPanel = (await friends.boundingBox())!;
    expect(friendPanel.y - panel.y - panel.height).toBeCloseTo(5, 0);
    expect(friendPanel.width).toBeCloseTo(panel.width, 0);
    await expect(cards.getByRole("button")).toHaveCount(10);
    await page.screenshot({ path: testInfo.outputPath(`hub-amis-${width}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await list.hover();
  await page.mouse.wheel(0, 300);
  await expect(cards.last()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("hub-amis-apres-defilement.png") });
  await host.close();
});
