import { expect, test } from "@playwright/test";
import type { CardBlockReport } from "../../shared/cardBlockReport";
import { discard, drawnCard, drawDeck, expectLocalTurn, expectScreenFits, fixDeckOrder, openTwoPlayerHub } from "./tableFlow";

test("un joueur signale un blocage de carte et reçoit la confirmation du serveur", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(45_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 320, height: 568 }, hasTouch: true });
  const reports: CardBlockReport[] = [];
  guest.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      const eventStart = payload.indexOf('["hub:card-blocked",');
      if (eventStart !== -1) reports.push(JSON.parse(payload.slice(eventStart))[1]);
    });
  });
  try {
    await fixDeckOrder(host);
    const launch = await openTwoPlayerHub(host, guest, "HoteSignal", "InviteSignal");
    const reportButton = guest.getByRole("button", { name: "Signaler un blocage de carte" });
    await expect(reportButton).toHaveCount(0);
    await launch.click();
    await expectLocalTurn(guest, 25_000);
    await drawDeck(guest).click();
    await expect(drawnCard(guest)).toHaveAccessibleName("Carte tirée, 5 de pique");

    await expect(guest.locator(".table-toolbar-center").getByRole("button")).toHaveCount(2);
    const emoji = guest.getByRole("button", { name: "Émojis de la table" });
    const [reportBox, emojiBox] = await Promise.all([reportButton.boundingBox(), emoji.boundingBox()]);
    expect(reportBox!.x).toBeGreaterThan(emojiBox!.x + emojiBox!.width);
    expect(reportBox!.y).toBeCloseTo(emojiBox!.y, 0);
    await expectScreenFits(guest);
    await reportButton.tap();
    await expect(guest.getByRole("status").filter({ hasText: "Signalement enregistré" })).toBeVisible();
    await expect(reportButton).toHaveAttribute("data-report-status", "saved");
    expect(reports).toEqual([expect.objectContaining({ round: 1, turn: 1, hasDrawn: true, canPlay: true, reactionSpent: false, power: null })]);
    expect(reports[0]).not.toHaveProperty("drawnCard");
    await expect(drawnCard(guest)).toBeVisible();
    await guest.screenshot({ path: testInfo.outputPath("signalement-enregistre.png") });

    await discard(guest).click();
    await expect(discard(host)).toHaveAccessibleName("Défausse, 5 de pique");
    await expectLocalTurn(host);
  } finally {
    await guest.close();
  }
});
