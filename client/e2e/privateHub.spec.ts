import { guestName } from "./tableFlow";
import { expect, test, type Page } from "@playwright/test";
import { io } from "socket.io-client";
import type { HubAdmission, HubDirectorySnapshot, HubMembership } from "../../shared/hubTypes";
import roundTiming from "../../shared/roundTiming.json" with { type: "json" };
import { chooseHomeTheme, discard, drawDeck, drawnCard, expectScreenFits, fixDeckOrder, openLobby, openSettings, openTwoPlayerHub, showHubOptions } from "./tableFlow";

const privateHub = (page: Page) => page.locator(".hub-item").filter({ hasText: `Hub de ${guestName("SalonPrive")}` });
const requestAdmission = (page: Page) => privateHub(page).getByRole("button", { name: "Rejoindre" }).click();

test("le Hub privé réserve les admissions à l’hôte et ferme la file au lancement", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  const viewport = { width: 390, height: 780 };
  await host.setViewportSize(viewport);
  const guest = await browser.newPage({ baseURL, viewport, isMobile: true, hasTouch: true });
  const outsider = await browser.newPage({ baseURL, viewport });
  try {
    await Promise.all([openLobby(host, "SalonPrive"), openLobby(guest, "InvitePrive"), openLobby(outsider, "AttentePrive")]);
    await chooseHomeTheme(host, "Noël");
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    const privateSetting = host.getByRole("button", { name: "Hub Privé" });
    const options = host.getByRole("group", { name: "Options du Hub" });
    const variants = host.getByRole("group", { name: "Variantes", exact: true });
    await expect(options).toBeHidden();
    const variantBox = await variants.boundingBox();
    await host.screenshot({ path: testInfo.outputPath("hub-public-variantes-portrait.png") });
    await showHubOptions(host);
    await expect(variants).toBeHidden();
    expect(await options.boundingBox()).toEqual(variantBox);
    expect((await host.getByRole("button", { name: "Options", exact: true }).boundingBox())!.y).toBe(variantBox!.y);
    const tiles = options.getByRole("button");
    await expect(tiles).toHaveCount(4);
    for (const tile of await options.locator("[aria-pressed]").all()) await expect(tile).toHaveAttribute("aria-pressed", "false");
    await privateSetting.click();
    await expect(privateSetting).toHaveAttribute("aria-pressed", "true");
    await privateSetting.click();
    await expect(privateSetting).toHaveAttribute("aria-pressed", "false");
    await privateSetting.click();
    await expect(privateSetting).toHaveAttribute("aria-pressed", "true");
    for (const [label, capture] of [
      ["Bot facile", "01-bot-facile.png"], ["Bot standard", "02-bot-standard.png"], ["Bot expert", "03-bot-expert.png"],
      ["Bot débutant", "04-bot-debutant.png"],
    ]) {
      const difficulty = options.getByRole("button", { name: label, exact: true });
      await expect(difficulty).toBeVisible();
      await host.screenshot({ path: testInfo.outputPath(capture) });
      await difficulty.click();
    }
    await expect(options.getByRole("button", { name: "Bot facile", exact: true })).toBeVisible();
    await options.getByRole("button", { name: "Bot facile", exact: true }).click();
    await host.screenshot({ path: testInfo.outputPath("tuiles-options-hub.png") });
    await expect(privateHub(guest)).toContainText("Hub Privé · En attente");
    await expect(privateHub(guest)).not.toContainText("/6 joueurs");
    await expect(privateHub(guest).getByRole("button", { name: /Aperçu/ })).toHaveCount(0);
    await requestAdmission(guest);
    await expect(privateHub(guest).getByRole("status")).toHaveText("En attente de validation");
    await expect(privateHub(outsider)).not.toContainText(`${guestName("InvitePrive")}`);
    await expectScreenFits(host);
    await expect(host.getByRole("button", { name: "Émojis du Hub" })).toBeVisible();
    await expect(host.getByRole("button", { name: `Accepter ${guestName("InvitePrive")}` })).toBeVisible();
    const admission = host.getByRole("list", { name: "Demandes d’admission" }).getByRole("listitem");
    await expect(admission).toHaveCSS("height", "28px");
    for (const button of await admission.getByRole("button").all()) {
      const bounds = (await button.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(24);
      expect(bounds.height).toBeGreaterThanOrEqual(24);
    }
    await expect(admission.locator(".player-avatar")).toBeVisible();
    await expect(admission).toHaveCSS("cursor", "auto");
    await admission.click({ position: { x: 2, y: 12 } });
    await expect(host.getByRole("dialog")).toHaveCount(0);
    await expect(admission).toHaveCSS("filter", "none");
    await host.screenshot({ path: testInfo.outputPath("hub-prive-admissions.png") });
    await guest.screenshot({ path: testInfo.outputPath("accueil-hub-prive.png") });
    await host.getByRole("button", { name: `Accepter ${guestName("InvitePrive")}` }).click();
    await expect(guest.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(2);
    await showHubOptions(guest);
    await expect(guest.getByRole("button", { name: "Hub Privé" })).toBeDisabled();
    await expect(guest.getByRole("button", { name: "Bot standard", exact: true })).toBeDisabled();
    await expect(guest.getByText("Aucune demande en attente", { exact: true })).toBeVisible();
    await host.getByRole("button", { name: `Gérer ${guestName("InvitePrive")}`, exact: true }).click();
    await host.getByRole("button", { name: "Éjecter du Hub" }).click();
    await expect(guest.getByText("L’hôte t’a retiré de la table.")).toBeVisible();
    await requestAdmission(guest);
    await host.getByRole("button", { name: `Accepter ${guestName("InvitePrive")}` }).click();

    await requestAdmission(outsider);
    const guestQueue = guest.getByRole("list", { name: "Demandes d’admission" });
    await expect(guestQueue.locator("li strong")).toHaveText([guestName("AttentePrive")]);
    await expect(guest.getByRole("button", { name: `Accepter ${guestName("AttentePrive")}` })).toHaveCount(0);
    await expect(guestQueue.getByRole("button")).toHaveCount(0);
    await guestQueue.getByRole("listitem").tap({ position: { x: 2, y: 12 } });
    await expect(guest.getByRole("dialog")).toHaveCount(0);
    await guest.screenshot({ path: testInfo.outputPath("demandes-sans-commandes-sur-mobile.png") });
    await host.getByRole("button", { name: `Refuser ${guestName("AttentePrive")}` }).click();
    await expect(outsider.getByText("L’hôte a refusé la demande d’admission.")).toBeVisible();
    await expect(guestQueue).toHaveCount(0);
    await expect(guest.getByText("Aucune demande en attente", { exact: true })).toBeVisible();
    await expect(guest.locator(".chat-system strong").filter({ hasText: "Demand" }))
      .toContainText([`Demande d’accès de ${guestName("AttentePrive")} refusée.`]);
    await requestAdmission(outsider);
    for (let count = 3; count <= 6; count++) {
      await host.getByRole("button", { name: "Ajouter un bot" }).click();
      await expect(host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(count);
    }
    await expect(host.getByRole("button", { name: `Accepter ${guestName("AttentePrive")}` })).toBeVisible();
    await host.getByRole("button", { name: "Lancer la partie" }).click();
    await expect(privateHub(outsider)).toContainText("Hub Privé · En partie");
    await expect(outsider.getByText("La demande d’admission a été clôturée.")).toBeVisible();
    await expect(privateHub(outsider).getByRole("button", { name: "Rejoindre" })).toBeDisabled();
  } finally {
    await Promise.all([guest.close(), outsider.close()]);
  }
});

test("une longue file privée affiche les demandes récentes en premier et les admet dans l’ordre inverse à l’ouverture", async ({
  page: host,
}, testInfo) => {
  await host.setViewportSize({ width: 390, height: 800 });
  const [request] = await Promise.all([
    host.waitForRequest((request) => new URL(request.url()).pathname === "/socket.io/"),
    openLobby(host, "FilePrivee"),
  ]);
  const server = new URL(request.url()).origin;
  const applicants = Array.from({ length: 12 }, () => io(server, {
    autoConnect: false, reconnection: false,
    auth: { buildRevision: "abcdef0123456789abcdef0123456789abcdef01" },
  }));
  const names: string[] = [];
  const memberships: (HubMembership | undefined)[] = [];
  const admissions: (HubAdmission | undefined)[] = [];
  for (const [index, applicant] of applicants.entries()) {
    applicant.on("hub:joined", (membership: HubMembership) => { memberships[index] = membership; });
    applicant.on("hub:admission", (admission: HubAdmission) => { admissions[index] = admission; });
  }
  try {
    await chooseHomeTheme(host, "Noël");
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    await showHubOptions(host);
    const privateSetting = host.getByRole("button", { name: "Hub Privé" });
    const start = host.getByRole("button", { name: "Lancer la partie" });
    const cancel = host.getByRole("button", { name: "Annuler", exact: true });
    await expect(start).toBeDisabled();
    await expect(start).toHaveCSS("background-color", "rgb(213, 225, 215)");
    await host.screenshot({ path: testInfo.outputPath("lancement-hub-desactive.png") });
    await privateSetting.click();
    await expect(privateSetting).toHaveAttribute("aria-pressed", "true");
    await host.getByRole("button", { name: "Ajouter un bot" }).click();
    const botCard = host.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem").filter({ hasText: "Flocon" });
    await botCard.click({ position: { x: 2, y: 12 } });
    await expect(host.getByRole("dialog")).toHaveCount(0);
    await expect(botCard).toHaveCSS("filter", "none");
    await botCard.getByRole("button", { name: "Gérer Flocon", exact: true }).click();
    await expect(host.getByRole("dialog", { name: "Flocon" })).toBeVisible();
    await host.keyboard.press("Escape");

    await expect(start).toBeEnabled();
    await host.mouse.move(0, 0);
    await expect(start).toHaveCSS("background-color", "rgb(37, 76, 57)");
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 800 }]) {
      await host.setViewportSize(viewport);
      const [launch, leave] = await Promise.all([start.boundingBox(), cancel.boundingBox()]);
      expect(launch!.x - leave!.x - leave!.width).toBeCloseTo(6, 0);
      expect(launch!.width).toBeGreaterThan(2 * leave!.width);
      expect(launch!.height).toBe(leave!.height);
      expect(launch!.y).toBe(leave!.y);
      await host.screenshot({ path: testInfo.outputPath(`lancement-hub-${viewport.width}.png`) });
    }
    const before = await start.boundingBox();
    const search = host.getByRole("searchbox", { name: "Rechercher un pseudo" });
    const queue = host.getByRole("list", { name: "Demandes d’admission" });
    for (const [index, client] of applicants.entries()) {
      const hubId = await new Promise<string>((resolve, reject) => {
        client.once("connect_error", reject);
        client.once("hubs:snapshot", ({ hubs }: HubDirectorySnapshot) => {
          const hub = hubs.find(({ name }) => name === `Hub de ${guestName("FilePrivee")}`);
          if (hub) resolve(hub.id);
          else reject(new Error("Hub privé absent"));
        });
        client.once("connect", () => client.emit("hubs:watch", true));
        client.connect();
      });
      const guestToken = randomBytes(32).toString("hex");
      const response = await host.request.post(`${server}/api/guest`, {
        headers: { Origin: new URL(host.url()).origin }, data: { token: guestToken },
      });
      expect(response.ok()).toBe(true);
      names.push((await response.json()).name);
      client.emit("hub:join", { hubId, guestToken });
      await expect(queue.getByRole("listitem")).toHaveCount(index + 1);
      expect(await start.boundingBox()).toEqual(before);
      if (index === 9) await expect(search).toHaveCount(0);
    }
    await expect(search).toBeVisible();
    await expect(queue.locator("li strong")).toHaveText([...names].reverse());
    const boxes = await Promise.all([0, 1, 2].map((index) => queue.getByRole("listitem").nth(index).boundingBox()));
    expect(boxes[0]!.y).toEqual(boxes[1]!.y);
    expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x);
    expect(boxes[0]!.y).toBeLessThan(boxes[2]!.y);
    await expectScreenFits(host);
    await host.screenshot({ path: testInfo.outputPath("file-privee-portrait.png") });

    await host.setViewportSize({ width: 390, height: 1040 });
    const rows = queue.getByRole("listitem");
    await expect(rows.nth(3)).toBeInViewport({ ratio: 1 });
    await expect(rows.nth(5)).toBeInViewport({ ratio: 0.45 });
    await expect(rows.nth(5)).not.toBeInViewport({ ratio: 0.55 });
    await expect(rows.nth(6)).not.toBeInViewport();
    await queue.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(rows.last()).toBeInViewport({ ratio: 1 });
    await host.screenshot({ path: testInfo.outputPath("file-privee-defilement.png") });

    await host.setViewportSize({ width: 360, height: 640 });
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect(start).toBeInViewport({ ratio: 1 });
    await expectScreenFits(host);
    await host.setViewportSize({ width: 390, height: 800 });
    const beforeSearch = await start.boundingBox();
    const applicant = names.at(-1)!;
    await search.fill(applicant.toLowerCase());
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(applicant);
    await expect(rows.first().getByRole("button", { name: `Accepter ${applicant}` })).toHaveText("");
    await expect(rows.first().getByRole("button", { name: `Refuser ${applicant}` })).toHaveText("");
    expect(await start.boundingBox()).toEqual(beforeSearch);
    await host.screenshot({ path: testInfo.outputPath("file-privee-recherche.png") });
    await rows.first().getByRole("button", { name: `Refuser ${applicant}` }).click();
    await expect(host.getByText("Aucun pseudo trouvé.")).toBeVisible();
    expect(await start.boundingBox()).toEqual(beforeSearch);

    await privateSetting.click();
    await expect(host.getByRole("region", { name: "File d’attente" })).toHaveCount(0);
    await expect.poll(() => memberships.filter(Boolean).length).toBe(5);
    await expect.poll(() => admissions[5]?.status).toBe("capacity");
    expect(memberships.slice(0, 5).every(Boolean)).toBe(true);
    expect(admissions[6]?.status).toBe("capacity");
    const roster = host.getByRole("list", { name: "Joueurs présents" });
    await expect(roster.getByRole("listitem")).toHaveCount(6);
    await expect(roster.getByRole("img", { name: "Bot" })).toHaveCount(0);
    const chat = host.getByRole("log", { name: "Messages du Hub" }).locator(".chat-system strong").filter({ hasText: "rejoint le Hub." });
    await expect(chat).toHaveText(names.slice(0, 5).map((name) => `${name} rejoint le Hub.`));
    await host.screenshot({ path: testInfo.outputPath("hub-public-apres-admissions.png") });

    const hub = memberships[4]!.hub;
    const cardCounts = Object.fromEntries(hub.players.map(({ id }) => [id, 4]));
    const startRequest = { hubId: hub.id, cardCounts, variants: hub.variants, endThreshold: hub.endThreshold };
    expect(await host.evaluate(async (request) => {
      // Start on the server without a WebRTC game driver for these socket-only applicants.
      const modulePath = "/src/network/socket.ts";
      const { socket } = await import(/* @vite-ignore */ modulePath);
      return socket.timeout(5_000).emitWithAck("hub:start", request) as Promise<boolean>;
    }, startRequest)).toBe(true);
    applicants[0].emit("hub:leave", {});
    await expect.poll(() => memberships[5]?.hub.gameStarted).toBe(true);
    expect(memberships[5]?.hub.initialCardCounts).toEqual(cardCounts);
    expect(memberships[5]?.hub.initialCardCounts).not.toHaveProperty(memberships[5]!.session.playerId);
    expect(memberships[6]).toBeUndefined();
    expect(admissions[6]?.status).toBe("capacity");
  } finally {
    applicants.forEach((client) => client.disconnect());
  }
});

test("les joueurs lancent la manche en remasquant leurs cartes et peuvent toucher la défausse", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  await fixDeckOrder(host);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 780 } });
  const hand = (page: Page) => page.locator(".position-bottom");
  const memory = (page: Page) => page.getByRole("region", { name: "Mémorisation" });
  const uncover = async (page: Page) => {
    for (const position of [1, 2]) {
      await hand(page).getByRole("button", { name: `Carte ${position} face cachée`, exact: true }).click();
      await expect(hand(page).getByRole("button", { name: new RegExp(`^Carte ${position} (?!face cachée)`) })).toBeVisible();
    }
  };
  const cover = async (page: Page, position: number) => {
    await hand(page).getByRole("button", { name: new RegExp(`^Carte ${position} (?!face cachée)`) }).click();
  };
  try {
    const start = await openTwoPlayerHub(host, guest, "HoteCartes", "InviteCartes");
    await start.click();
    await expect(memory(host)).toBeVisible({ timeout: roundTiming.roundStartMs + roundTiming.dealingMs + 5_000 });
    await Promise.all([uncover(host), uncover(guest)]);
    await cover(host, 1);
    await cover(host, 2);
    await cover(guest, 1);
    await expect(memory(host)).toBeVisible();
    await expect(guest.locator(".position-top .face-up")).toHaveCount(0);
    await cover(guest, 2);
    await expect(drawDeck(guest)).toBeEnabled({ timeout: 3_000 });
    await drawDeck(guest).click();
    await expect(drawnCard(guest)).toBeVisible();
    await drawnCard(guest).evaluate(async (element) => {
      await Promise.all(element.getAnimations({ subtree: true }).map(({ finished }) => finished));
    });
    await guest.screenshot({ path: testInfo.outputPath("carte-tiree-defausse.png") });
    await discard(guest).click();
    await expect(drawnCard(guest)).toHaveCount(0);
    await expect(discard(host).locator(".face-up")).toBeVisible();
    await expect(guest.getByRole("button", { name: "Quitter la table" })).toHaveCount(0);
    await expect((await openSettings(guest)).getByRole("button", { name: "Quitter la table" })).toBeVisible();
    await guest.screenshot({ path: testInfo.outputPath("quitter-dans-parametres.png") });
  } finally {
    await guest.close();
  }
});
import { randomBytes } from "node:crypto";
