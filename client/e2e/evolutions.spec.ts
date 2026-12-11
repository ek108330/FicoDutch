import { expect, test, type Page } from "@playwright/test";
import type { FriendsList } from "../../shared/friends";
import { fixDeckOrder } from "./tableFlow";

const createHub = (page: Page) => page.getByRole("button", { name: "Créer un Hub", exact: true });
const name = (page: Page) => page.locator(".home-identity > span:last-child");
const roster = (page: Page) => page.getByRole("list", { name: "Joueurs présents" });

async function openGuest(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Jouer en tant qu’invité" }).click();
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
    await otherTab.goto("/");
    await expect(name(otherTab)).toHaveText(guestName);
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

test("un nouveau compte affiche H-24 après les joueurs actifs du classement", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page, "JoueurProtege", testInfo.outputPath("inscription-icone-mobile.png"));
  await page.getByRole("button", { name: "Classement", exact: true }).click();
  await page.getByRole("checkbox", { name: "Afficher les bots" }).check();
  const table = page.getByRole("table", { name: "Classement des joueurs" });
  const row = table.getByRole("row").filter({ has: page.getByRole("link", { name: "JoueurProtege", exact: true }) });
  await expect(row.locator(".rn-badge")).toHaveText("H-24");
  await expect(row.locator(".directory-position")).toHaveText("-");
  await expect(table.locator("tbody tr").first().locator(".rn-badge")).not.toHaveText(/^H-/);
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
    await host.getByRole("button", { name: "Pokémon" }).click();
    await createHub(host).click();
    let alias = "";
    for (let count = 0; count < 4 && !alias; count++) {
      await host.getByRole("button", { name: "Ajouter un bot" }).click();
      const buttons = roster(host).locator(".lobby-player-name");
      await expect(buttons).toHaveCount(count + 1);
      alias = (await buttons.allTextContents()).find((label) => /^[A-Za-z]{5,15}$/.test(label)) ?? "";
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

test("la liste d’amis affiche trois colonnes ou deux sur un mobile étroit", async ({ page, baseURL }, testInfo) => {
  const data: FriendsList = {
    friends: ["WilliamWallaceW", "Camille", "AugusteDeParis", "Noemie", "Bernard", "Sophie", "Laurent", "Pauline", "Charles", "Gustave"]
      .map((name, index) => ({ id: `ami-test-${index}`, name, rating: 50 + index, avatarStyle: index, avatarPhotoId: null, online: true, playing: false })),
    incoming: [],
  };
  const headers = { "Access-Control-Allow-Origin": baseURL!, "Access-Control-Allow-Credentials": "true" };
  await page.route("**/api/session", (route) => route.fulfill({ headers, json: {
    enabled: true, account: { id: "profil-test-amis", name: "Alexis", handle: "Alexis" },
  } }));
  await page.route("**/api/friends", (route) => route.fulfill({ headers, json: data }));
  await page.goto("/");
  const list = page.getByRole("list", { name: "Liste d’amis" });
  await expect(list.getByRole("listitem")).toHaveCount(10);
  for (const [width, height, columns] of [[320, 568, 2], [1280, 800, 3]]) {
    await page.setViewportSize({ width, height });
    const layout = await list.evaluate((element) => {
      const boundary = element.getBoundingClientRect();
      const cards = Array.from(element.children, (card) => card.getBoundingClientRect());
      const firstRow = cards.filter(({ top }) => top === cards[0].top);
      return { bottom: boundary.bottom, count: firstRow.length, widths: firstRow.map(({ width }) => width),
        thirdMiddle: cards[firstRow.length * 2].top + cards[0].height / 2 };
    });
    expect(layout.count).toBe(columns);
    expect(layout.thirdMiddle).toBeCloseTo(layout.bottom);
    expect(Math.max(...layout.widths) - Math.min(...layout.widths)).toBeLessThan(0.1);
    await page.screenshot({ path: testInfo.outputPath(`amis-${columns}-colonnes.png`) });
  }
});
