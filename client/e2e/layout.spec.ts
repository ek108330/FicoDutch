import { expect, test } from "@playwright/test";
import { guestName, guestIdentity, chooseHomeTheme, closeSettings, expectScreenFits, openLobby, openSettings } from "./tableFlow";

test("l’accueil et le Hub tiennent à l’écran et les règles peuvent défiler", async ({ page, browser, baseURL }, testInfo) => {
  const guest = await browser.newPage({ baseURL });
  const gear = page.getByRole("button", { name: "Paramètres du jeu" });
  try {
    await page.setViewportSize({ width: 393, height: 702 });
    await page.goto("/");
    await expect(page).toHaveTitle("NokNokDutch");
    await expect(page.locator(".home-page")).toHaveCSS("background-color", "rgb(16, 47, 41)");
    const logo = page.getByRole("img", { name: "NokNokDutch", exact: true });
    await expect(logo).toHaveAttribute("src", /\/noknokdutch-logo-transparent(?:-[\w-]+)?\.png$/);
    await expect(logo).toHaveJSProperty("naturalWidth", 864);
    await expect(logo).toHaveJSProperty("naturalHeight", 335);
    const [backgroundAlpha, cardAlpha] = await logo.evaluate((element) => {
      const image = element as HTMLImageElement;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return [648, 259].map((x) => context.getImageData(x, 285, 1, 1).data[3]);
    });
    expect(backgroundAlpha).toBe(0);
    expect(cardAlpha).toBeGreaterThan(240);
    const signature = page.getByText("by Kevin", { exact: true });
    await expect(signature).toHaveCount(0);
    const version = page.locator(".top-bar .version");
    await expect(version).toHaveText("ef0");
    const logoBox = (await logo.boundingBox())!;
    const gearBox = (await gear.boundingBox())!;
    expect(logoBox.x + logoBox.width / 2).toBeCloseTo(393 / 2, 0);
    expect(logoBox.width / logoBox.height).toBeCloseTo(864 / 335, 2);
    expect(logoBox.x + logoBox.width).toBeLessThan(gearBox.x);
    expect(logoBox.y + logoBox.height / 2).toBeCloseTo(gearBox.y + gearBox.height / 2, 0);
    const faviconPath = "/noknokdutch-icon.png?v=2";
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", faviconPath);
    const favicon = await page.request.get(faviconPath);
    expect(favicon.ok()).toBe(true);
    expect(favicon.headers()["content-type"]).toBe("image/png");
    const [corner, artwork] = await page.evaluate(async (source) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 96;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return [context.getImageData(0, 0, 1, 1).data[3], context.getImageData(39, 17, 1, 1).data[3]];
    }, faviconPath);
    expect(corner).toBe(0);
    expect(artwork).toBeGreaterThan(240);
    const pseudo = guestIdentity(page);
    await expect(pseudo).toHaveText(/^[A-Z][a-z]+[A-Z][a-z]+\d*$/);
    await expect(page.getByText("Choisis ton pseudo", { exact: true })).toHaveCount(0);
    const hubs = page.getByRole("region", { name: "Hubs disponibles" });
    await expect(hubs.getByText("Aucun Hub disponible.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Rejoindre une partie" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("accueil-identite-invite.png") });
    await Promise.all([openLobby(page, "AliceLayout"), openLobby(guest, "BobLayout")]);
    for (const [width, height] of [[320, 568], [740, 360], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await expectScreenFits(page);
      await expect(gear).toBeInViewport();
      await expect(logo).toBeInViewport({ ratio: 1 });
      const currentLogo = (await logo.boundingBox())!;
      expect(currentLogo.x + currentLogo.width).toBeLessThan((await gear.boundingBox())!.x);
      await expect(signature).toHaveCount(0);
      await expect(version).toBeInViewport({ ratio: 1 });
      const versionBox = (await version.boundingBox())!;
      expect(versionBox.y).toBeLessThan(8);
      expect(versionBox.x + versionBox.width).toBeLessThan(currentLogo.x);
      await expect(hubs).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`accueil-${width}.png`) });
      if (width === 1280) {
        expect(currentLogo.width).toBeCloseTo(270 * 1.2, 0);
        const screenshot = await logo.screenshot({ path: testInfo.outputPath("logo-rouge-feutre.png") });
        const [red, king, spade] = await page.evaluate(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          return [[64, 145], [102, 133], [107, 201]].map(([x, y]) =>
            [...context.getImageData(x * canvas.width / 864, y * canvas.height / 335, 1, 1).data].slice(0, 3));
        }, screenshot.toString("base64"));
        expect(red[0]).toBeGreaterThan(105);
        expect(red[0]).toBeLessThan(155);
        expect(red[1]).toBeGreaterThan(20);
        expect(red[2]).toBeGreaterThan(35);
        expect(Math.max(...king)).toBeLessThan(40);
        expect(Math.max(...spade)).toBeLessThan(40);
      }
    }

    await page.setViewportSize({ width: 360, height: 640 });
    const settings = await openSettings(page);
    await expect(settings.getByRole("slider", { name: "Volume des musiques" })).toBeInViewport();
    await expect(settings.getByRole("slider", { name: "Volume des effets sonores" })).toBeInViewport();
    await settings.screenshot({ path: testInfo.outputPath("parametres-accueil.png") });
    await settings.getByRole("button", { name: "Règles du jeu" }).click();
    const rules = page.getByRole("dialog", { name: "Règles du NokNokDutch" });
    await expect(rules.getByRole("button", { name: "Retour" })).toBeFocused();
    expect(await rules.evaluate((dialog) => dialog.scrollHeight)).toBeGreaterThan(640);
    await page.screenshot({ path: testInfo.outputPath("regles.png") });
    const zeroTie = rules.getByText(/^À égalité à 0 point/);
    await expect(zeroTie).toBeVisible();
    await zeroTie.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("regles-egalite-zero.png") });
    await rules.getByRole("button", { name: "Retour" }).click();
    await closeSettings(page);
    await expect(gear).toBeFocused();

    await chooseHomeTheme(page, "Standard");
    const homeLogoWidths = new Map<number, number>();
    for (const [width, height] of [[360, 640], [740, 360], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      homeLogoWidths.set(width, (await logo.boundingBox())!.width);
    }
    await page.setViewportSize({ width: 360, height: 640 });
    await page.getByRole("button", { name: "Créer un Hub" }).click();
    const start = page.getByRole("button", { name: "Lancer la partie" });
    await guest.locator(".hub-item").filter({ hasText: `Hub de ${guestName("AliceLayout")}` })
      .getByRole("button", { name: "Rejoindre", exact: true }).click();
    await expect(start).toBeEnabled();
    expect((await logo.boundingBox())!.width).toBeCloseTo(homeLogoWidths.get(360)!, 0);
    await expect(signature).toHaveCount(0);
    await expectScreenFits(page);
    await expect(start).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("hub-360.png") });
    const threshold = page.getByRole("slider", { name: "Fin de partie" });
    const guestThreshold = guest.getByRole("slider", { name: "Fin de partie" });
    await expect(guestThreshold).toBeDisabled();
    await threshold.press("End");
    await expect(guestThreshold).toHaveAttribute("aria-valuetext", "Sans limite");
    await threshold.press("Home");
    await expect(guestThreshold).toHaveAttribute("aria-valuetext", "50 points");

    for (const [width, height] of [[360, 640], [740, 360]]) {
      await page.setViewportSize({ width, height });
      expect((await logo.boundingBox())!.width).toBeCloseTo(homeLogoWidths.get(width)!, 0);
      await expectScreenFits(page);
      const players = page.getByRole("list", { name: "Joueurs présents" });
      const chat = page.getByRole("region", { name: "Chat du Hub" });
      await expect(chat.getByRole("textbox", { name: "Message du Hub" })).toBeInViewport({ ratio: 1 });
      const playerBox = (await players.boundingBox())!;
      const chatBox = (await chat.boundingBox())!;
      expect(playerBox.y + playerBox.height).toBeLessThanOrEqual(chatBox.y);
      await expect(start).toBeInViewport();
      const tiles = page.getByRole("group", { name: "Variantes", exact: true }).getByRole("button");
      await expect(tiles).toHaveCount(4);
      for (const tile of await tiles.all()) {
        await expect(tile).toBeInViewport({ ratio: 1 });
        expect((await tile.boundingBox())!.y).toBe((await tiles.first().boundingBox())!.y);
      }
      await page.screenshot({ path: testInfo.outputPath(`chat-${width}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    expect((await logo.boundingBox())!.width).toBeCloseTo(homeLogoWidths.get(1280)!, 0);
    await page.screenshot({ path: testInfo.outputPath("hub-logo-1280.png") });

    await start.click();
    await page.setViewportSize({ width: 360, height: 640 });
    const table = page.locator(".game-table");
    await expect(table).toHaveAttribute("data-theme", "standard");
    await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
    const back = table.locator(".position-bottom .playing-card.face-down .card-back-pattern > span").first();
    await expect(back).toBeVisible();
    await expect.poll(() => back.evaluate((element) => getComputedStyle(element, "::after").maskImage))
      .toMatch(/\/card-back-crowned-spade(?:-[\w-]+)?\.svg/);
    await expect.poll(() => back.evaluate((element) => getComputedStyle(element, "::after").backgroundColor))
      .toBe("rgb(255, 218, 81)");
    await expectScreenFits(page);
    await expect(gear).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("pique-couronne-360.png") });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(back).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("pique-couronne-1280.png") });
  } finally {
    await guest.close();
  }
});

test("le panneau des six thèmes donne accès à Politico et à ses cartes", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLobby(page, "AliceThemes");
  const home = page.locator(".home-page");
  await expect(home).toHaveAttribute("data-theme", "standard");
  await expect(home).toHaveCSS("background-color", "rgb(16, 47, 41)");
  await expect(home).toHaveCSS("background-image", /radial-gradient/);
  const openThemes = page.getByRole("button", { name: "Thèmes", exact: true });
  const themes = page.getByRole("dialog", { name: "Thèmes", exact: true });
  const closeThemes = themes.getByRole("button", { name: "Fermer les thèmes" });
  const tiles = themes.locator("button[aria-pressed]");
  await expect(themes).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("logo-transparent-standard-mobile.png") });
  await openThemes.click();
  await expect(tiles).toHaveText(["Standard", "Pokémon", "One Piece", "Noël", "Ghibli", "Politico"]);
  await expect(tiles.first()).toHaveAttribute("aria-pressed", "true");
  const electionTile = themes.getByRole("button", { name: "Politico", exact: true });
  await electionTile.click();
  await expect(electionTile).toHaveAttribute("aria-pressed", "true");
  await expect(electionTile.locator("svg")).toHaveCount(1);
  await expect(electionTile).toHaveText("Politico");
  const art = /presidentielle-soiree-electorale\.webp/;
  await expect(page.locator(".home-page")).toHaveCSS("background-image", art);
  await closeThemes.click();
  await expect(openThemes).toBeFocused();
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await expectScreenFits(page);
    const footer = (await page.locator(".home-footer").boundingBox())!;
    const shortcut = (await openThemes.boundingBox())!;
    expect(footer.width).toBeCloseTo(width, 0);
    const activity = (await page.locator(".home-activity").boundingBox())!;
    expect(activity.y).toBeGreaterThan(shortcut.y + shortcut.height);
    expect(height - activity.y - activity.height).toBeCloseTo(1, 0);
    await page.screenshot({ path: testInfo.outputPath(`presidentielle-accueil-${width}.png`) });
    await openThemes.click();
    const first = (await tiles.first().boundingBox())!;
    const third = (await tiles.nth(2).boundingBox())!;
    const fourth = (await tiles.nth(3).boundingBox())!;
    expect(third.y).toBe(first.y);
    expect(fourth.x).toBe(first.x);
    expect(fourth.y).toBeGreaterThan(first.y + first.height);
    for (const tile of await tiles.all()) {
      await expect(tile).toBeInViewport({ ratio: 1 });
      const box = (await tile.boundingBox())!;
      const label = tile.locator("span");
      expect(box.width).toBeCloseTo(first.width, 0);
      expect(box.height).toBe(first.height);
      expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath(`panneau-themes-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(themes).toHaveCount(0);
    await expect(openThemes).toBeFocused();
  }
  await page.reload();
  await openThemes.click();
  await expect(electionTile).toHaveAttribute("aria-pressed", "true");
  await closeThemes.click();
  await expect((await openSettings(page)).getByRole("combobox", { name: "Thème" })).toHaveValue("presidentielle");
  await closeSettings(page);
  await page.getByRole("button", { name: "Créer un Hub" }).click();
  await page.getByRole("button", { name: "Ajouter un bot" }).click();
  await expect(page.getByRole("list", { name: "Joueurs présents" })).toContainText("E. Philippe");
  await page.screenshot({ path: testInfo.outputPath("politico-hub-bot.png") });
  await page.evaluate(() => {
    // Place la Dame de cœur et l’As de pique dans les deux premières places de la main de l’hôte.
    let slot = 51;
    Math.random = () => {
      const current = slot--;
      const card = current === 51 ? 11 : current === 49 ? 39 : current;
      return current >= 1 ? (card + 0.5) / (current + 1) : 0.999;
    };
  });
  await page.getByRole("button", { name: "Lancer la partie" }).click();
  await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
  const table = page.locator(".game-table");
  await expect(table).toHaveCSS("background-image", art);
  const back = table.locator(".position-bottom [data-card-position='2'] .card-back-pattern");
  await expect(back).toHaveCSS("background-image", art);
  await page.getByRole("button", { name: "Carte 1 face cachée", exact: true }).click();
  await page.getByRole("button", { name: "Carte 2 face cachée", exact: true }).click();
  const queen = page.getByRole("button", { name: "Carte 1 Dame de cœur" });
  const ace = page.getByRole("button", { name: "Carte 2 As de pique" });
  await expect(queen.locator('[data-illustration="queen"]')).toBeVisible();
  await expect(ace.locator('[data-illustration="ace"]')).toBeVisible();
  for (const card of [queen, ace]) {
    const value = card.locator(".election-card-value");
    await expect(value).toBeVisible();
    const ratio = await value.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).fontSize) / element.parentElement!.clientWidth);
    expect(ratio).toBeCloseTo(.59, 2);
  }
  await page.screenshot({ path: testInfo.outputPath("presidentielle-table-ordinateur.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expectScreenFits(page);
  await expect(queen).toBeInViewport();
  await expect(ace).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("presidentielle-table-mobile.png") });
  await page.setViewportSize({ width: 844, height: 390 });
  await expectScreenFits(page);
  await expect(queen).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("presidentielle-table-paysage.png") });
});

test("le fond de l’accueil passe derrière les barres Android et les boutons restent accessibles", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLobby(page, "AccueilMobile");
  await (await openSettings(page)).getByRole("combobox", { name: "Thème" }).selectOption({ label: "Pokémon" });
  await closeSettings(page);
  const modes = await page.evaluateHandle(() => {
    const channel = new MessageChannel();
    const values: string[] = [];
    channel.port1.onmessage = ({ data }) => values.push(data);
    window.dispatchEvent(new MessageEvent("message", {
      data: "ficodutch:home-layout", ports: [channel.port2],
    }));
    channel.port1.postMessage("28,0,24,0");
    return values;
  });
  const home = page.locator(".home-page");
  const viewport = page.locator('meta[name="viewport"]');
  await expect.poll(() => modes.jsonValue()).toEqual(["home"]);
  await expect(viewport).toHaveAttribute("content", /viewport-fit=cover/);
  await expect(home).toHaveCSS("padding-top", "28px");
  await expect(home).toHaveCSS("padding-bottom", "24px");
  await expect(home).toHaveCSS("background-image", /table-pokemon-2/);
  await expect(home).toHaveCSS("background-clip", "border-box");
  expect(await home.boundingBox()).toMatchObject({ y: 0, height: 844 });
  expect((await page.locator(".home-top-bar").boundingBox())!.y).toBe(28);
  expect((await page.locator(".home-content").boundingBox())!.height).toBeLessThan(844 - 28 - 24);
  await page.screenshot({ path: testInfo.outputPath("accueil-sous-barres.png") });

  await page.getByRole("button", { name: "Créer un Hub" }).click();
  await expect.poll(() => modes.jsonValue()).toEqual(["home", "screen"]);
  await expect(viewport).not.toHaveAttribute("content", /viewport-fit=cover/);
  await expect(home).toHaveCSS("padding-top", "0px");
  await expect(home).toHaveCSS("padding-bottom", "0px");
});
