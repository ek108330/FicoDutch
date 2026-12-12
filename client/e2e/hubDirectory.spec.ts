import { expect, test, type Page } from "@playwright/test";
import { guestName, openLobby, showHubOptions } from "./tableFlow";

type Frame = [string, { hub?: { id: string }; updates?: Record<string, unknown>[] }];

function watchUpdates(page: Page) {
  const frames: Frame[] = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload === "string" && /^42\["(?:hubs:|hub:(?:state|preview|requests))/.test(payload)) {
        frames.push(JSON.parse(payload.slice(2)));
      }
    });
  });
  return frames;
}

test("le répertoire, l’aperçu en direct et l’état des Hubs sont distribués à leurs destinataires", async ({
  page: host, browser, baseURL,
}, testInfo) => {
  const visitor = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  const otherHost = await browser.newPage({ baseURL });
  const publicFrames = watchUpdates(visitor);
  const hostFrames = watchUpdates(host);
  try {
    await Promise.all([openLobby(host, "HoteCible"), openLobby(visitor, "VisiteurCible"), openLobby(otherHost, "AutreHub")]);
    await host.getByRole("button", { name: "Créer un Hub" }).click();
    const first = visitor.locator(".hub-item").filter({ hasText: guestName("HoteCible") });
    const second = visitor.locator(".hub-item").filter({ hasText: guestName("AutreHub") });
    await expect(first).toContainText("1/6 joueurs");
    const hostMarker = hostFrames.length;
    await otherHost.getByRole("button", { name: "Créer un Hub" }).click();
    await expect(second).toContainText("1/6 joueurs");
    await visitor.screenshot({ path: testInfo.outputPath("01-repertoire-public.png") });

    await first.getByRole("button", { name: /Aperçu/ }).click();
    const preview = visitor.getByRole("dialog");
    await expect(preview.getByRole("list", { name: "Joueurs du Hub" })).toContainText(guestName("HoteCible"));
    await otherHost.getByRole("button", { name: "6 cartes" }).click();
    await expect(otherHost.getByRole("button", { name: "6 cartes" })).toHaveAttribute("aria-pressed", "true");
    await expect(preview.getByText("6 cartes")).toHaveAttribute("data-active", "false");
    await host.getByRole("button", { name: "6 cartes" }).click();
    await expect(preview.getByText("6 cartes")).toHaveAttribute("data-active", "true");
    await visitor.screenshot({ path: testInfo.outputPath("02-apercu-actualise.png") });

    await showHubOptions(host);
    await host.getByRole("button", { name: "Hub Privé" }).click();
    await expect(preview).toHaveCount(0);
    await expect(first).toContainText("Hub Privé");
    await expect(first.getByRole("button", { name: /Aperçu/ })).toHaveCount(0);
    expect(publicFrames.some(([event]) => event === "hub:state" || event === "hub:requests")).toBe(false);
    expect(hostFrames.slice(hostMarker).some(([event]) => event === "hubs:delta")).toBe(false);
    const summaries = publicFrames.flatMap(([event, data]) => event === "hubs:delta" ? data.updates ?? [] : []);
    expect(summaries.length).toBeGreaterThan(0);
    for (const summary of summaries) {
      expect(summary).not.toHaveProperty("variants");
      expect(summary).not.toHaveProperty("players");
      expect(summary).not.toHaveProperty("joinRequests");
    }

    await visitor.getByRole("button", { name: /Didacticiel/ }).click();
    await expect(first).toBeHidden();
    await otherHost.getByRole("button", { name: "Ajouter un bot" }).click();
    await expect(otherHost.getByRole("list", { name: "Joueurs présents" }).getByRole("listitem")).toHaveCount(2);
    await visitor.goBack();
    await expect(second).toContainText("2/6 joueurs");
    await visitor.screenshot({ path: testInfo.outputPath("03-retour-repertoire.png") });
  } finally {
    await Promise.all([visitor.close(), otherHost.close()]);
  }
});
