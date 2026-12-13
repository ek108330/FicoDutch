import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const appId = "io.github.ek108330.ficodutch";
const adbPath = process.env.FICODUTCH_ANDROID_ADB ?? "adb";
const device = process.env.ANDROID_SERIAL;
const [apk, output = "android/build/screenshots"] = process.argv.slice(2);
assert.ok(apk, "Usage : node android/smoke.mjs <apk> [captures]");
mkdirSync(output, { recursive: true });

function adb(...args) {
  return execFileSync(adbPath, [...(device ? ["-s", device] : []), ...args],
    { timeout: 25_000, maxBuffer: 8 * 1024 * 1024 });
}

function screen() {
  adb("shell", "uiautomator", "dump", "/sdcard/ficodutch-test-ui.xml");
  return adb("exec-out", "cat", "/sdcard/ficodutch-test-ui.xml").toString("utf8");
}

async function find(label, timeout = 30_000) {
  const end = Date.now() + timeout;
  let lastScreen;
  while (Date.now() < end) {
    try {
      lastScreen = screen();
      for (const node of lastScreen.matchAll(/<node [^>]+>/g)) {
        const name = node[0].match(/\b(?:text|content-desc)="([^"]*)"/g) ?? [];
        if (!name.some((value) => {
          const text = value.slice(value.indexOf('="') + 2, -1);
          return label instanceof RegExp ? label.test(text) : text === label;
        })) continue;
        const bounds = node[0].match(/bounds="\[(\d+),(\d+)]\[(\d+),(\d+)]"/);
        if (bounds) return bounds.slice(1).map(Number);
      }
    } catch {
      // The first Android accessibility snapshot can arrive before the WebView is ready.
    }
    await wait(500);
  }
  if (lastScreen) writeFileSync(join(output, "dernier-ecran.xml"), lastScreen);
  throw new Error(`Élément Android introuvable : ${label}`);
}

async function tap(label) {
  const [left, top, right, bottom] = await find(label);
  adb("shell", "input", "tap", String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2)));
}

function capture(name) {
  const image = adb("exec-out", "screencap", "-p");
  assert.equal(image.subarray(1, 4).toString("ascii"), "PNG");
  writeFileSync(join(output, `${name}.png`), image);
}

try {
  const emulator = adb("shell", "getprop", "ro.kernel.qemu").toString().trim();
  assert.equal(emulator, "1", "Le test de mode avion requiert un émulateur dédié.");
  assert.match(adb("install", "-r", apk).toString(), /Success/);
  adb("shell", "am", "force-stop", appId);
  adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
  adb("shell", "svc", "wifi", "disable");
  adb("shell", "am", "start", "-W", "-n", `${appId}/.MainActivity`);
  await find("Hors ligne", 75_000);
  capture("01-accueil-hors-ligne-android");
  await tap("Créer un hub hors ligne");
  await tap("Ajouter un bot");
  await find("Bot 1");
  capture("02-hub-hors-ligne-android");
  await tap("Lancer la partie");
  await find("Mémorisation");
  capture("03-table-hors-ligne-portrait");
  adb("shell", "am", "force-stop", appId);
  adb("shell", "am", "start", "-W", "-n", `${appId}/.MainActivity`);
  await find("Paramètres du jeu");
  assert.doesNotMatch(screen(), /Créer un hub hors ligne/);
  adb("shell", "settings", "put", "system", "accelerometer_rotation", "0");
  adb("shell", "settings", "put", "system", "user_rotation", "1");
  await wait(1_000);
  await find("Paramètres du jeu");
  capture("04-reprise-hors-ligne-paysage");
  assert.match(adb("shell", "dumpsys", "activity", "activities").toString(), /(?:topResumedActivity|mResumedActivity)[^\n]+ficodutch/);
  console.log("Hub hors ligne sur Android : lancement et reprise de la table en mode avion.");
} catch (error) {
  capture("echec-android");
  throw error;
} finally {
  try {
    adb("shell", "settings", "put", "system", "user_rotation", "0");
    adb("shell", "cmd", "connectivity", "airplane-mode", "disable");
    adb("shell", "svc", "wifi", "enable");
  } catch {
    // The test emulator may already have shut down.
  }
  adb("shell", "am", "force-stop", appId);
}
