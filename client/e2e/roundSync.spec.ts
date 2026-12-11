import { expect, test } from "@playwright/test";
import { activeTurn, discardDrawn, drawDeck, drawnCard, expectLocalTurn, guestName, openTwoPlayerHub } from "./tableFlow";

type SyncProbe = { dropNext: boolean; dropped: number; requests: number };
type ProbeWindow = Window & { roundSyncProbe: SyncProbe };

test("le joueur récupère la vue complète quand il manque une mise à jour de tour", async ({ page: host, browser, baseURL }, testInfo) => {
  test.setTimeout(60_000);
  const guest = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    function installProbe() {
      const state = { dropNext: false, dropped: 0, requests: 0 };
      (window as ProbeWindow).roundSyncProbe = state;
      const send = RTCDataChannel.prototype.send;
      Object.defineProperty(RTCDataChannel.prototype, "send", { value(this: RTCDataChannel, data: unknown) {
        if (this.label === "round" && typeof data === "string") {
          const type = JSON.parse(data)?.type;
          if (type === "round-sync") state.requests++;
          if (type === "round-delta" && state.dropNext) {
            state.dropNext = false;
            state.dropped++;
            return;
          }
        }
        return Reflect.apply(send, this, [data]);
      } });
    }
    await host.addInitScript(() => { Math.random = () => 0; });
    await Promise.all([host.addInitScript(installProbe), guest.addInitScript(installProbe)]);
    const start = await openTwoPlayerHub(host, guest, "HoteDelta", "InviteDelta");
    await start.click();
    await expectLocalTurn(host, 25_000);
    await expect(activeTurn(guest)).toHaveText(`${guestName("HoteDelta")} joue`);
    const requests = await guest.evaluate(() => (window as ProbeWindow).roundSyncProbe.requests);
    await host.evaluate(() => { (window as ProbeWindow).roundSyncProbe.dropNext = true; });
    await drawDeck(host).click();
    await expect(drawnCard(host)).toBeVisible();
    await expect.poll(() => host.evaluate(() => (window as ProbeWindow).roundSyncProbe.dropped)).toBe(1);
    await expect(drawnCard(guest)).toHaveCount(0);
    await discardDrawn(host);
    await expect.poll(() => guest.evaluate(() => (window as ProbeWindow).roundSyncProbe.requests)).toBeGreaterThan(requests);
    await expectLocalTurn(guest);
    await expect(drawDeck(guest)).toBeEnabled();
    await guest.screenshot({ path: testInfo.outputPath("vue-reprise-apres-delta.png") });
  } finally {
    await guest.close();
  }
});
