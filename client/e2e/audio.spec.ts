import { chromium, expect, test } from "@playwright/test";
import { expectMusic, heardTone, musicMix, musicPosition, musicState, observeAudio } from "./audioFlow";
import { guestIdentity, closeSettings, openLobby, openSettings } from "./tableFlow";

const menuTracks = /^menu-(harp|loading)\.mp3$/;

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

test("les musiques et les effets ont des volumes indépendants et persistants", async ({ page }, testInfo) => {
  await observeAudio(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openLobby(page, "AudioMenu");
  const settings = await openSettings(page);
  await expect.poll(() => heardTone(page, 1_280)).toBeGreaterThan(0);
  await expectMusic(page, menuTracks, true);
  const selected = (await musicState(page)).track;
  const music = settings.getByRole("slider", { name: "Volume des musiques" });
  const effects = settings.getByRole("slider", { name: "Volume des effets sonores" });
  await expect(music).toHaveValue("30");
  await expect(effects).toHaveValue("100");
  expect((await musicMix(page)).level).toBeCloseTo(0.15);
  await page.screenshot({ path: testInfo.outputPath("volume-musiques-reduit.png") });
  await music.press("Home");
  await expect.poll(() => musicState(page)).toEqual({ track: selected, loop: true, playing: false });
  await expect(effects).toHaveValue("100");
  await effects.fill("42");
  await expect(music).toHaveValue("0");
  await expect(effects).toHaveValue("42");
  const haptics = settings.getByRole("checkbox", { name: "Vibrations en jeu" });
  await expect(haptics).toBeChecked();
  await haptics.uncheck();
  const theme = settings.getByRole("combobox", { name: "Thème" });
  await theme.selectOption("standard");
  await expect(settings.getByRole("link", { name: "Crédits audio" })).toHaveAttribute("href", "/audio/credits.txt");
  await page.screenshot({ path: testInfo.outputPath("parametres-audio-menu-mobile.png") });
  await music.fill("24");
  await expectMusic(page, selected!, true);
  expect((await musicMix(page)).level).toBeCloseTo(0.12);
  await closeSettings(page);
  await page.reload();
  await openSettings(page);
  await expect(music).toHaveValue("24");
  await expect(effects).toHaveValue("42");
  await expect(haptics).not.toBeChecked();
  await expect(theme).toHaveValue("standard");
  await effects.press("Home");
  const clicks = await heardTone(page, 1_280);
  await closeSettings(page);
  await openSettings(page);
  expect(await heardTone(page, 1_280)).toBe(clicks);
});

test.describe("lecture automatique autorisée", () => {
  test("la musique démarre à l’ouverture et continue du lobby au Hub", async ({ page }, testInfo) => {
    await observeAudio(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      for (const event of ["pointerup", "touchend", "keydown", "click"]) {
        window.addEventListener(event, () => { document.documentElement.dataset.audioInput = "true"; }, true);
      }
    });
    await page.goto("/");
    await expectMusic(page, menuTracks, true);
    await expect(page.locator("html")).not.toHaveAttribute("data-audio-input", "true");
    const menuTrack = (await musicState(page)).track!;
    await page.screenshot({ path: testInfo.outputPath("musique-accueil.png") });
    await expect(guestIdentity(page)).toBeVisible();
    const lobbyPosition = await musicPosition(page);
    await page.getByRole("button", { name: "Créer un Hub" }).click();
    await expect(page.getByRole("list", { name: "Joueurs présents" })).toBeVisible();
    await expectMusic(page, menuTrack, true);
    expect(await musicPosition(page)).toBeGreaterThan(lobbyPosition);
    await page.screenshot({ path: testInfo.outputPath("musique-creation-hub.png") });
    const hubPosition = await musicPosition(page);
    await page.getByRole("button", { name: "Annuler", exact: true }).click();
    await expectMusic(page, menuTrack, true);
    expect(await musicPosition(page)).toBeGreaterThan(hubPosition);
    expect((await musicMix(page)).fadeTargets).toEqual([1]);
  });

  test("la musique se met en pause en arrière-plan et reprend au même endroit", async ({ page }) => {
    await observeAudio(page);
    await page.goto("/");
    await expectMusic(page, menuTracks, true);
    const track = (await musicState(page)).track!;
    for (const useNativeSignal of [false, true]) {
      async function changeVisibility(hidden: boolean) {
        await page.evaluate(({ hidden, useNativeSignal }) => {
          if (useNativeSignal) {
            window.dispatchEvent(new MessageEvent("message", {
              data: hidden ? "ficodutch:background" : "ficodutch:foreground",
            }));
          } else {
            Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        }, { hidden, useNativeSignal });
      }

      await changeVisibility(true);
      await expect.poll(async () => (await musicState(page)).playing).toBe(false);
      const pausedAt = await musicPosition(page);
      await expect.poll(() => musicPosition(page), { timeout: 1_000 }).toBe(pausedAt);
      await changeVisibility(false);
      await expectMusic(page, track, true);
      await expect.poll(() => musicPosition(page)).toBeGreaterThan(pausedAt);
    }

    const settings = await openSettings(page);
    await settings.getByRole("slider", { name: "Volume des musiques" }).press("Home");
    await page.evaluate(() => {
      for (const data of ["ficodutch:background", "ficodutch:foreground"]) {
        window.dispatchEvent(new MessageEvent("message", { data }));
      }
    });
    await expect.poll(async () => (await musicState(page)).playing).toBe(false);
  });
});

test("la première interaction démarre la piste si le navigateur bloque la lecture automatique", async ({ baseURL, channel }) => {
  const browser = await chromium.launch({ channel, args: ["--autoplay-policy=user-gesture-required"] });
  try {
    const page = await browser.newPage({ baseURL });
    await observeAudio(page);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (["fetch", "media"].includes(request.resourceType())) requests.push(new URL(request.url()).pathname);
    });
    await openLobby(page, "AudioBloque");
    expect(await musicState(page)).toMatchObject({ playing: false });
    expect(requests.some((path) => menuTracks.test(path.split("/").at(-1)!))).toBe(false);
    await openSettings(page);
    await expectMusic(page, menuTracks, true);
  } finally { await browser.close(); }
});

test("les quatre sons de manche se préchargent dans le Hub avec la musique coupée", async ({ page }) => {
  const gameSounds = ["countdown-start", "countdown-end", "round-win", "dutch-loss"];
  const loaded = new Set<string>();
  const requested: string[] = [];
  page.on("request", (request) => {
    if (["fetch", "media"].includes(request.resourceType())) requested.push(new URL(request.url()).pathname);
  });
  page.on("response", (response) => {
    if (response.ok()) loaded.add(new URL(response.url()).pathname);
  });
  await page.addInitScript(() => localStorage.setItem("ficodutch-music-volume", "0"));
  await openLobby(page, "AudioSansMusique");
  await openSettings(page);
  await closeSettings(page);
  const matchesSound = (path: string, name: string) => path.endsWith(`/audio/${name}.mp3`);
  await expect.poll(() => [...loaded].some((path) => matchesSound(path, "chat-message"))).toBe(true);
  expect(gameSounds.some((name) => requested.some((path) => matchesSound(path, name)))).toBe(false);
  await page.getByRole("button", { name: "Créer un Hub" }).click();
  await expect(page.getByRole("list", { name: "Joueurs présents" })).toBeVisible();
  await expect.poll(() => gameSounds.filter((name) => [...loaded].some((path) => matchesSound(path, name)))).toEqual(gameSounds);
  expect(requested.some((path) => /\/(?:menu-|game-|score-the-battle)/.test(path))).toBe(false);
});
