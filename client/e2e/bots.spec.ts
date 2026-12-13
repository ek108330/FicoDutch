import { expect, test, type Page } from "@playwright/test";
import { createDeck } from "../src/game/deck.ts";
import { activeTurn, closeSettings, discard, discardDrawn, drawDeck, expectScreenFits, expectLocalTurn,
  chooseHomeTheme, fixDeckOrder, openLobby, openManagement, openSettings, openTwoPlayerHub, showHubOptions } from "./tableFlow";

const difficultyOrder = ["standard", "expert", "stratégiste", "débutant", "facile"];

test("les bots affichent le même RN fictif que les humains sur une table anonyme", async ({ browser, baseURL }, testInfo) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  try {
    await openLobby(page, "BotAnonyme");
    await page.getByRole("button", { name: "Créer un Hub" }).click();
    await page.getByRole("button", { name: "Ajouter un bot" }).click();
    await expect(page.getByRole("list", { name: "Joueurs présents" }).locator(".lobby-rn")).toHaveCount(0);
    await showHubOptions(page);
    await page.getByRole("button", { name: "Partie anonyme" }).click();
    await page.getByRole("button", { name: "Lancer la partie" }).click();
    await expect(page.getByRole("region", { name: "Mémorisation" })).toBeVisible({ timeout: 12_000 });
    const table = page.locator(".game-table");
    const ratings = table.locator(".table-rn");
    await expect(ratings).toHaveText([/^(?:[45]\d|60)$/, /^(?:[45]\d|60)$/]);
    await expect(table.locator("[data-avatar-mark='robot']")).toHaveCount(0);
    await expectScreenFits(page);
    await page.screenshot({ path: testInfo.outputPath("rn-anonymes-mobile.png"), scale: "css" });
  } finally { await page.close(); }
});

async function selectDifficulty(page: Page, difficulty: string) {
  for (const previous of difficultyOrder) {
    if (previous === difficulty) break;
    await page.getByRole("button", { name: `Bot ${previous}`, exact: true }).click();
  }
  await expect(page.getByRole("button", { name: `Bot ${difficulty}`, exact: true })).toBeVisible();
}

const palette = [
  { name: "standard", color: "rgb(234, 181, 45)", width: 360, height: 640, theme: "Standard" },
  { name: "expert", color: "rgb(233, 123, 37)", width: 360, height: 780, theme: "Noël" },
  { name: "stratégiste", color: "rgb(216, 60, 60)", width: 360, height: 800, theme: "One Piece" },
  { name: "débutant", color: "rgb(39, 150, 83)", width: 640, height: 360, theme: "Pokémon" },
  { name: "facile", color: "rgb(141, 191, 53)", width: 1280, height: 720, theme: "Standard" },
];

for (const { name, width, height, theme } of palette) {
  test(`les cinq couleurs des bots sur ${width}×${height} en thème ${theme}`, async ({ browser, baseURL }, testInfo) => {
    const mobile = width !== 1280;
    const page = await browser.newPage({ baseURL, viewport: { width, height }, deviceScaleFactor: mobile ? 3 : 1, hasTouch: mobile, isMobile: mobile });
    try {
      await openLobby(page, `Palette${name}`);
      if (theme !== "Standard") await chooseHomeTheme(page, theme);
      await page.getByRole("button", { name: "Créer un Hub" }).click();
      await showHubOptions(page);
      for (const profile of palette) {
        const button = page.getByRole("button", { name: `Bot ${profile.name}`, exact: true });
        await expect(button).toHaveCSS("background-color", profile.color);
        await expect(button).toHaveCSS("color", "rgb(0, 0, 0)");
        await expect(button).toBeInViewport();
        const lines = await button.evaluate((element) => {
          const text = document.createRange();
          text.selectNodeContents(element);
          return new Set(Array.from(text.getClientRects(), ({ top }) => top)).size;
        });
        expect(lines).toBeLessThanOrEqual(2);
        if (profile.name === name) {
          await expectScreenFits(page);
          await page.screenshot({ path: testInfo.outputPath(`${name}-${width}x${height}.png`) });
        }
        await button.click();
      }
      await expect(page.getByRole("button", { name: "Bot standard", exact: true })).toBeVisible();
    } finally {
      await page.close();
    }
  });
}

test("deux joueurs gardent leur thème et voient le même nom de bot", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(55_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  const chooseTheme = async (page: Page, theme: string) => {
    const settings = await openSettings(page);
    await settings.getByRole("combobox", { name: "Thème" }).selectOption({ label: theme });
    await closeSettings(page);
  };
  try {
    await fixDeckOrder(host);
    await Promise.all([openLobby(host, "ThemeHote"), openLobby(guest, "ThemeInvite")]);
    await chooseTheme(host, "Standard");
    await host.reload();
    await expect(host.locator(".home-page")).toHaveCSS("background-image", /radial-gradient/);
    await expect(host.locator(".home-page")).not.toHaveCSS("background-image", /url\(/);
    await expect(host.locator(".home-top-bar .settings-trigger")).toHaveCSS("background-color", "rgba(35, 93, 67, 0.5)");
    await expect(host.locator(".home-theme")).toHaveCount(0);
    await Promise.all([chooseTheme(host, "Pokémon"), chooseTheme(guest, "Pokémon")]);
    await expect(host.locator(".home-page")).toHaveCSS("background-image", /table-pokemon-3\.webp/);
    await expect(host.locator(".home-page")).toHaveCSS("background-size", "cover");
    await expect(host.locator(".home-top-bar .settings-trigger")).toHaveCSS("background-color", "rgba(255, 255, 255, 0.55)");
    await expect(guest.locator(".home-page")).toHaveCSS("background-image", /table-pokemon-2-portrait\.webp/);
    await guest.screenshot({ path: testInfo.outputPath("accueil-pokemon-mobile.png") });
    await chooseTheme(guest, "One Piece");
    await expect(guest.locator(".home-page")).toHaveCSS("background-image", /home-one-piece/);
    await expect(guest.locator(".home-top-bar .settings-trigger")).toHaveCSS("background-color", "rgba(255, 255, 255, 0.55)");
    await host.screenshot({ path: testInfo.outputPath("accueil-pokemon.png") });
    const start = await openTwoPlayerHub(host, guest, "ThemeHote", "ThemeInvite");
    await host.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
    await expect(host.getByRole("list", { name: "Joueurs présents" })).toContainText("Pikachu");
    await expect(guest.getByRole("list", { name: "Joueurs présents" })).toContainText("Pikachu");
    await start.click();
    const views = [[host, "pokemon", "Pikachu"], [guest, "one-piece", "Pikachu"]] as const;
    await Promise.all(views.map(async ([page, theme, name]) => {
      const table = page.locator(".game-table");
      await expect(table).toHaveAttribute("data-theme", theme);
      await expect(table).toHaveCSS("background-image", new RegExp(`table-${theme}-1`));
      await expect(table.locator(".card-back-pattern").first()).toHaveCSS("background-image", /repeating-/);
      if (theme === "pokemon") {
        await expect.poll(() => table.locator(".card-back-pattern > span").first().evaluate(
          (mark) => getComputedStyle(mark, "::after").backgroundImage)).toMatch(/237, 81, 72/);
      }
      await expect(table.locator(`[data-avatar-mark="${theme}"]`)).toHaveCount(1);
      await expect(activeTurn(page)).toHaveText(`${name} joue`, { timeout: 24_000 });
      await page.screenshot({ path: testInfo.outputPath(`table-${theme}.png`) });
    }));
    await chooseTheme(guest, "Standard");
    await expect(guest.locator(".game-table")).toHaveAttribute("data-theme", "standard");
    await expect(guest.locator(".game-table .player-name-text")).toContainText(["Pikachu"]);
    await expect(host.locator(".game-table")).toHaveAttribute("data-theme", "pokemon");
  } finally {
    await guest.close();
  }
});

test("Noël enneige l’accueil et le Hub et décore les deux faces des cartes", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLobby(page, "NoelSolo");
  await chooseHomeTheme(page, "Noël");
  await expect((await openSettings(page)).getByRole("combobox", { name: "Thème" })).toHaveValue("noel");
  await closeSettings(page);
  const snow = page.locator(".home-snow");
  const snowAnimation = () => snow.evaluate((layer) => getComputedStyle(layer, "::before").animationName);
  const home = page.locator(".home-page");
  await expect(home).toHaveCSS("background-image", /home-noel-moonlight-mobile/);
  await expect(home).toHaveCSS("background-size", "cover, cover");
  await expect.poll(() => home.locator(".brand").evaluate((brand) => getComputedStyle(brand, "::before").backdropFilter)).toBe("blur(14px)");
  await expect.poll(snowAnimation).toBe("snowfall");
  await expect.poll(() => snow.evaluate((layer) => {
    const style = getComputedStyle(layer, "::before");
    return style.backgroundImage.match(/radial-gradient\(/g)?.length === 3 &&
      style.backgroundSize.split(", ").every((size) => size === "156px 156px");
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("accueil-noel.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(snowAnimation).toBe("none");
  await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
  await expect(snow).toBeVisible();
  await page.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
  await expect(page.getByRole("list", { name: "Joueurs présents" })).toContainText("Flocon");
  await page.getByRole("button", { name: "Lancer la partie" }).click();
  const table = page.locator(".game-table");
  await expect(table).toHaveAttribute("data-theme", "noel");
  await expect(table).toHaveCSS("background-image", /table-noel-1/);
  await expect(snow).toHaveCount(0);
  const back = table.locator(".position-bottom .card-back-pattern").first();
  await expect(back).toHaveCSS("background-image", /110, 32, 52/);
  await expect.poll(() => back.locator("span").evaluate((mark) => getComputedStyle(mark, "::after").content)).toContain("❄");
  await table.getByRole("button", { name: "Carte 1 face cachée" }).click();
  const face = table.locator(".position-bottom .playing-card.face-up").first();
  await expect(face).toHaveCSS("background-image", /255, 241, 234/);
  await expect.poll(() => face.locator(".card-face").evaluate((mark) => getComputedStyle(mark, "::before").content)).toContain("❄");
  await expect(face.locator(".card-face b")).toHaveText(/[A-Z0-9]/);
  await page.screenshot({ path: testInfo.outputPath("table-noel.png") });
});

test("l’hôte peut gérer cinq bots et jouer seul à une table complète", async ({ page }, testInfo) => {
  test.setTimeout(40_000);
  await page.setViewportSize({ width: 360, height: 640 });
  await fixDeckOrder(page);
  await openLobby(page, "SoloBots");
  await chooseHomeTheme(page, "Noël");
  await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
  const add = page.getByRole("button", { name: "Ajouter un bot", exact: true });
  const launch = page.getByRole("button", { name: "Lancer la partie", exact: true });
  const roster = page.getByRole("list", { name: "Joueurs présents" });
  await expect(launch).toBeDisabled();
  for (let number = 1; number <= 5; number++) {
    await add.click();
    await expect(roster.getByRole("listitem")).toHaveCount(number + 1);
  }
  await expect(add).toBeDisabled();
  await expect(roster.getByRole("img", { name: "Bot", exact: true })).toHaveCount(5);
  await expect(roster.locator("[data-avatar-mark='noel']")).toHaveCount(5);
  const management = await openManagement(page);
  await management.getByRole("button", { name: "Retirer Rudolphe", exact: true }).click();
  await page.getByRole("button", { name: "Confirmer le retrait", exact: true }).click();
  await expect(add).toBeEnabled();
  await add.click();
  await expect(add).toBeDisabled();
  await expect(launch).toBeEnabled();
  await expectScreenFits(page);
  await expect(launch).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("01-hub-cinq-bots.png") });
  await launch.click();

  await expect(activeTurn(page)).toHaveText("Rudolphe joue", { timeout: 24_000 });
  await expect(page.locator(".game-table [data-avatar-mark='noel']")).toHaveCount(5);
  const drawn = page.getByRole("img", { name: "Carte tirée par Rudolphe, face cachée" });
  await expect(drawn).toBeVisible();
  await expect(drawn.locator(".card-face")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("02-bot-pioche-face-cachee.png") });
  await expect(discard(page)).toHaveAccessibleName("Défausse, 8 de pique");
  await expect(page.locator('[data-card-animation="bot-discard"] .card-face b')).toHaveText("8");
});

test("un bot utilise le Valet et les deux joueurs humains voient l’échange", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(45_000);
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    await host.addInitScript(() => localStorage.setItem("ficodutch-theme", "noel"));
    const start = await openTwoPlayerHub(host, guest, "AliceBots", "BobBots");
    await host.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
    await expect(guest.getByRole("list", { name: "Joueurs présents" }).getByText("Flocon", { exact: true })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Ajouter un bot", exact: true })).toHaveCount(0);
    await start.click();
    await expect(activeTurn(guest)).toHaveText("Flocon joue", { timeout: 24_000 });
    const drawn = guest.getByRole("img", { name: "Carte tirée par Flocon, face cachée" });
    await expect(drawn).toBeVisible();
    await expect(guest.getByRole("heading", { name: "Pouvoir du Valet" })).toHaveCount(0);
    await expect(discard(guest)).toHaveAccessibleName("Défausse, Valet de pique");
    const selected = guest.locator('.player-cards [data-exchange-selected="true"]');
    await expect(selected).toHaveCount(2);
    await expect(guest.locator(".player-cards .face-up")).toHaveCount(0);
    await guest.screenshot({ path: testInfo.outputPath("03-bot-selection-valet.png") });
    for (const page of [host, guest]) {
      const swapped = page.locator('[data-card-animation="swap"]');
      await expect(swapped).toHaveCount(2);
      await expect(swapped.locator(".card-face")).toHaveCount(0);
    }
    await expectLocalTurn(host);
  } finally {
    await guest.close();
  }
});

const timingScenarios = [
  { level: "facile", sample: 0.5, reactionDelay: 2_250, turnDelay: 1_820 },
  { level: "expert", sample: 0.2, reactionDelay: 1_300, turnDelay: 1_320 },
  { level: "stratégiste", sample: 0.5, reactionDelay: 1_250, turnDelay: 1_070 },
  { level: "débutant", sample: 0.65, reactionDelay: 3_300, turnDelay: 2_820 },
];

const blindSwapScenarios = [
  { level: "standard", viewport: { width: 360, height: 640 }, mobile: true },
  { level: "facile", viewport: { width: 360, height: 640 }, mobile: true },
  { level: "expert", viewport: { width: 360, height: 780 }, mobile: true },
  { level: "stratégiste", viewport: { width: 360, height: 800 }, mobile: true },
  { level: "débutant", viewport: { width: 640, height: 360 }, mobile: true },
  { level: "stratégiste", viewport: { width: 1280, height: 720 }, mobile: false },
];

const jackScenarios = [
  { level: "expert", width: 360, height: 640 }, { level: "stratégiste", width: 360, height: 780 },
  { level: "expert", width: 360, height: 800 }, { level: "stratégiste", width: 640, height: 360 },
  { level: "stratégiste", width: 1280, height: 720 },
];

for (const { level, width, height } of jackScenarios) {
  test(`le Valet du bot ${level} consulte deux cartes personnelles à six places (${width}×${height})`,
    async ({ browser, baseURL }, testInfo) => {
      test.setTimeout(45_000);
      const mobile = width !== 1280;
      const page = await browser.newPage({ baseURL, viewport: { width, height }, deviceScaleFactor: mobile ? 3 : 1,
        hasTouch: mobile, isMobile: mobile });
      try {
        await openLobby(page, `Valet${level}${height}`);
        await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
        const roster = page.getByRole("list", { name: "Joueurs présents" });
        for (let count = 2; count <= 6; count++) {
          await page.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
          await expect(roster.getByRole("listitem")).toHaveCount(count);
        }
        for (const variant of ["6 cartes", "Pose infinie", "+1 / -1", "Joker +"]) {
          const button = page.getByRole("button", { name: variant, exact: true });
          await button.click();
          await expect(button).toHaveAttribute("aria-pressed", "true");
        }
        await showHubOptions(page);
        await selectDifficulty(page, level);

        const deck = createDeck({ sixCards: true, infinitePose: true, plusMinusOne: true, jokerPlus: true }, () => 0.999);
        const fixed = new Map<number, string>([[48, "spades-K"], [42, "hearts-A"], [36, "hearts-2"],
          [30, "clubs-4"], [24, "diamonds-6"], [18, "hearts-7"], [17, "clubs-J"]]);
        const reserved = new Set(fixed.values());
        const draws: number[] = [];
        for (let slot = deck.length - 1; slot >= 1; slot--) {
          const wanted = fixed.get(slot);
          const index = wanted ? deck.findIndex(({ id }) => id === wanted) : deck.findIndex(({ id, rank }, index) =>
            index <= slot && !reserved.has(id) && (slot < 36 || (rank !== "10" && rank !== "Q")));
          const target = index < 0 ? slot : index;
          if (wanted) reserved.delete(wanted);
          [deck[slot], deck[target]] = [deck[target], deck[slot]];
          draws.push((target + 0.5) / (slot + 1));
        }
        await page.evaluate((samples) => { let count = 0; Math.random = () => samples[count++] ?? 0.999; }, draws);
        const bot = await roster.getByRole("listitem").last().locator("strong").innerText();
        await page.getByRole("button", { name: "Lancer la partie", exact: true }).click();
        await expect(activeTurn(page)).toHaveText(`${bot} joue`, { timeout: 28_000 });
        await expect(discard(page)).toHaveAccessibleName("Défausse, Valet de trèfle");
        const table = page.locator(".game-table");
        await expect(table.locator('.is-active-player [data-exchange-selected="true"]')).toHaveCount(2);
        await expect(table.locator('.player-cards [data-exchange-selected="true"]')).toHaveCount(2);
        await expect(table.locator(".player-cards .face-up")).toHaveCount(0);
        await expectScreenFits(page);
        await page.screenshot({ path: testInfo.outputPath("valet-consultation-privee.png") });
        await expectLocalTurn(page, 8_000);
        await expect(table.locator('[data-card-animation="swap"]')).toHaveCount(0);
        await expect(drawDeck(page)).toBeEnabled();
      } finally {
        await page.close();
      }
    });
}

for (const { level, viewport, mobile } of blindSwapScenarios) {
  test(`le 10 du bot ${level} à six places (${viewport.width}×${viewport.height})`,
    async ({ browser, baseURL }, testInfo) => {
      test.setTimeout(45_000);
      const page = await browser.newPage({ baseURL, viewport, deviceScaleFactor: mobile ? 3 : 1, hasTouch: mobile, isMobile: mobile });
      try {
        await openLobby(page, `Échange${level}${viewport.height}`);
        await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
        const roster = page.getByRole("list", { name: "Joueurs présents" });
        for (let count = 2; count <= 6; count++) {
          await page.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
          await expect(roster.getByRole("listitem")).toHaveCount(count);
        }
        await showHubOptions(page);
        await selectDifficulty(page, level);
        await page.evaluate(() => {
          // Bot 5 voit un Roi noir et un As, puis pioche le 10.
          const positions = new Map([[46, 38], [40, 39], [27, 22]]);
          let slot = 51;
          Math.random = () => {
            const current = slot--;
            return current >= 1 ? ((positions.get(current) ?? current) + 0.5) / (current + 1) : 0.999;
          };
        });
        const bot = await roster.getByRole("listitem").last().locator("strong").innerText();
        await page.getByRole("button", { name: "Lancer la partie", exact: true }).click();
        await expect(activeTurn(page)).toHaveText(`${bot} joue`, { timeout: 28_000 });
        await expect(discard(page)).toHaveAccessibleName("Défausse, 10 de carreau");
        const table = page.locator(".game-table");
        if (level === "standard") {
          await expectLocalTurn(page, 8_000);
          await expect(table.locator('[data-card-animation="swap"], [data-exchange-selected="true"]')).toHaveCount(0);
          await expect(drawDeck(page)).toBeEnabled();
          await page.screenshot({ path: testInfo.outputPath("10-standard-passe.png") });
          return;
        }
        const actor = await table.locator(".is-active-player").getAttribute("data-hand-player");
        const selected = table.locator('[data-exchange-selected="true"]');
        await expect.poll(() => selected.evaluateAll((cards, actorId) => {
          const owners = cards.map((card) => card.closest("[data-hand-player]")?.getAttribute("data-hand-player"));
          return owners.length === 2 && new Set(owners).size === 2 && owners.every((id) => id && id !== actorId);
        }, actor), { intervals: [40, 70, 100] }).toBe(true);
        await expectScreenFits(page);
        await page.screenshot({ path: testInfo.outputPath("10-echange-entre-adversaires.png") });
        await expectLocalTurn(page, 8_000);
        await expect(drawDeck(page)).toBeEnabled();
      } finally {
        await page.close();
      }
    });
}

const strategyScenarios = [
  { name: "expert-portrait", expert: false, viewport: { width: 360, height: 640 }, mobile: true },
  { name: "stratégiste-portrait", expert: true, viewport: { width: 360, height: 780 }, mobile: true },
  { name: "expert-ordinateur", expert: false, viewport: { width: 1280, height: 720 }, mobile: false },
];

for (const { name, expert, viewport, mobile } of strategyScenarios) {
  test(`stratégie de chaîne du bot ${name}`, async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(45_000);
    const page = await browser.newPage({ baseURL, viewport, deviceScaleFactor: mobile ? 3 : 1, hasTouch: mobile, isMobile: mobile });
    try {
      await openLobby(page, name);
      await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
      await page.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
      for (const variant of ["6 cartes", "Pose infinie"]) {
        const toggle = page.getByRole("button", { name: variant, exact: true });
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
      }
      await showHubOptions(page);
      await selectDifficulty(page, expert ? "stratégiste" : "expert");
      await page.evaluate(() => {
        // Le bot mémorise deux 6 et une Dame, puis pioche un troisième 6.
        const picks = new Map([[50, 44], [48, 31], [46, 37], [39, 18]]);
        let slot = 51;
        Math.random = () => {
          const current = slot--;
          return current >= 1 ? ((picks.get(current) ?? current) + 0.5) / (current + 1) : 0.999;
        };
      });
      await page.getByRole("button", { name: "Lancer la partie" }).click();
      await expectLocalTurn(page, 30_000);

      const botHand = page.locator(".position-top .playing-card");
      if (expert) {
        await expect(discard(page)).toHaveAccessibleName(/Défausse, 6 de (pique|trèfle)/, { timeout: 10_000 });
        await expect(botHand).toHaveCount(4, { timeout: 10_000 });
      } else {
        await expect(discard(page)).toHaveAccessibleName("Défausse, Dame de trèfle");
        await expect(botHand).toHaveCount(6);
      }
      await expectScreenFits(page);
      await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
      if (expert) {
        for (const [orientation, size] of [
          ["portrait-long", { width: 360, height: 800 }], ["paysage", { width: 640, height: 360 }],
        ] as const) {
          await page.setViewportSize(size);
          await expectScreenFits(page);
          await expect(discard(page)).toBeInViewport();
          await page.screenshot({ path: testInfo.outputPath(`expert-${orientation}.png`) });
        }
      }
    } finally {
      await page.close();
    }
  });
}

for (const [index, { level, sample, reactionDelay, turnDelay }] of timingScenarios.entries()) {
  test(`Bot ${level} joue son tour et réagit dans les délais de son niveau`, async ({ page }, testInfo) => {
    test.setTimeout(40_000);
    await page.setViewportSize({ width: 393, height: 702 });
    await fixDeckOrder(page);
    await openLobby(page, `DelaiBot${index}`);
    await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
    await page.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
    const adjacent = page.getByRole("button", { name: "+1 / -1", exact: true });
    await adjacent.click();
    await expect(adjacent).toHaveAttribute("aria-pressed", "true");
    await showHubOptions(page);
    await selectDifficulty(page, level);
    await page.evaluate(() => {
      const { dataset } = document.documentElement;
      const observer = new MutationObserver(() => {
        if (document.querySelector('[aria-label^="Carte tirée par "]')) {
          dataset.botDrawnAt ??= String(performance.now());
        }
        if (dataset.botDrawnAt && document.querySelector('[data-card-animation="bot-discard"]')) {
          dataset.botPlayedAt = String(performance.now());
          observer.disconnect();
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });
    await page.getByRole("button", { name: "Lancer la partie", exact: true }).click();
    await expect(page.getByRole("img", { name: /^Carte tirée par / })).toBeVisible({ timeout: 26_000 });
    await page.screenshot({ path: testInfo.outputPath(`bot-${level}-joue.png`) });
    await expectLocalTurn(page, 7_000);
    await expect(discard(page)).toHaveAccessibleName(level === "stratégiste" ? "Défausse, 10 de pique" : "Défausse, Dame de pique");
    const elapsedTurn = await page.evaluate(() => {
      const { botDrawnAt, botPlayedAt } = document.documentElement.dataset;
      return Number(botPlayedAt) - Number(botDrawnAt);
    });
    expect(elapsedTurn).toBeGreaterThan(turnDelay - 140);
    expect(elapsedTurn).toBeLessThan(turnDelay + 220);

    const table = page.locator(".game-table");
    const expert = level === "stratégiste";
    await table.evaluate((game, { randomSample, reference, response }) => {
      if (!(game instanceof HTMLElement)) return;
      Math.random = () => randomSample;
      new MutationObserver(() => {
        const rank = game.querySelector(".discard-slot > .card-face b")?.textContent;
        if (rank === reference) game.dataset.reactionReference ??= String(performance.now());
        if (rank === response && game.dataset.reactionReference) {
          game.dataset.reactionAfterDiscard ??= String(performance.now());
        }
      }).observe(game, { childList: true, subtree: true });
    }, { randomSample: sample, reference: expert ? "4" : "J", response: expert ? "5" : "10" });
    await drawDeck(page).click();
    if (expert) {
      await discardDrawn(page);
    } else {
      await page.getByRole("button", { name: "Remplacer la carte 2", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Pouvoir du Valet" })).toBeVisible();
    }
    await expect(discard(page)).toHaveAccessibleName(expert ? "Défausse, 5 de pique" : "Défausse, 10 de pique");
    await expect(page.locator(".position-top .playing-card")).toHaveCount(3);
    const waited = await table.evaluate((game) =>
      Number(game.getAttribute("data-reaction-after-discard")) - Number(game.getAttribute("data-reaction-reference")));
    expect(waited).toBeGreaterThan(reactionDelay - 140);
    expect(waited).toBeLessThan(reactionDelay + 220);
    await page.screenshot({ path: testInfo.outputPath(`bot-${level}-reagit.png`) });
  });
}

test("une réaction valide pendant la pioche du bot laisse le bot terminer son tour", async ({ page }, testInfo) => {
  test.setTimeout(40_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await fixDeckOrder(page);
  await openLobby(page, "ReactionBot");
  await page.getByRole("button", { name: "Créer un Hub", exact: true }).click();
  await page.getByRole("button", { name: "Ajouter un bot", exact: true }).click();
  await page.getByRole("button", { name: "6 cartes", exact: true }).click();
  await expect(page.getByRole("button", { name: "6 cartes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await showHubOptions(page);
  await page.getByRole("button", { name: "Partie anonyme" }).click();
  await expect(page.getByRole("button", { name: "Partie anonyme" })).toHaveAttribute("aria-pressed", "true");
  await selectDifficulty(page, "expert");
  await page.getByRole("button", { name: "Lancer la partie", exact: true }).click();
  await expectLocalTurn(page, 24_000);
  const anonymousRating = /^(?:[45]\d|60)$/;
  await expect(page.locator(".game-table .table-rn")).toHaveText([anonymousRating, anonymousRating]);
  await expect(page.locator(".game-table .avatar-symbol")).toHaveCount(2);
  await expect(page.locator(".game-table [data-avatar-mark=robot]")).toHaveCount(0);

  const bot = await page.locator(".position-top .player-name-text").innerText();
  await drawDeck(page).click();
  await expect(page.getByRole("img", { name: "Carte tirée, Roi de trèfle", exact: true })).toBeVisible();
  await discard(page).click();
  await expect(discard(page)).toHaveAccessibleName("Défausse, Roi de trèfle");
  const hand = page.locator(".position-bottom .playing-card");
  const card = hand.first();
  const [from, to] = await Promise.all([card.boundingBox(), page.locator(".discard-slot").boundingBox()]);
  const x = from!.x + from!.width / 2;
  const y = from!.y + from!.height / 2;
  const endX = to!.x + to!.width / 2;
  const endY = to!.y + to!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move((x + endX) / 2, (y + endY) / 2);
  await expect(card).toHaveClass(/is-dragging/);
  const botDrawnCard = page.getByRole("img", { name: `Carte tirée par ${bot}, face cachée` });
  await expect(botDrawnCard).toBeVisible();
  await expect(card).toHaveClass(/is-dragging/);
  await page.screenshot({ path: testInfo.outputPath("03-reaction-pendant-la-pioche-du-bot.png") });
  await page.mouse.move(endX, endY);
  await page.mouse.up();
  await expect(hand).toHaveCount(5);
  await expect(discard(page)).toHaveAccessibleName("Défausse, Roi de pique");
  await expect(botDrawnCard).toBeVisible();
  await expectLocalTurn(page);
  await expect(discard(page)).toHaveAccessibleName("Défausse, Dame de trèfle");
  await expect(page.locator(".discard-cover")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("04-tour-du-bot-termine.png") });
});
