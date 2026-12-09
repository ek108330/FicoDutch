import { expect, type Page } from "@playwright/test";

type AudioObservation = { music?: HTMLMediaElement; cues: string[] };
type AudioTestWindow = Window & { audioObservation: AudioObservation };

export async function observeAudio(page: Page) {
  await page.addInitScript(() => {
    const observation: AudioObservation = { cues: [] };
    (window as AudioTestWindow).audioObservation = observation;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      observation.music = this;
      return play.call(this);
    };

    const downloaded = new WeakMap<ArrayBuffer, string>();
    const decoded = new WeakMap<AudioBuffer, string>();
    const fetchResource = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetchResource(...args);
      if (!new URL(response.url).pathname.startsWith("/audio/")) return response;
      const read = response.arrayBuffer.bind(response);
      response.arrayBuffer = async () => {
        const bytes = await read();
        downloaded.set(bytes, new URL(response.url).pathname.split("/").at(-1)!);
        return bytes;
      };
      return response;
    };
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      const name = downloaded.get(bytes);
      const buffer = await decode.call(this, bytes);
      if (name) decoded.set(buffer, name);
      return buffer;
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args);
      const name = this.buffer && decoded.get(this.buffer);
      if (name) observation.cues.push(name);
    };
  });
}

export function musicState(page: Page) {
  return page.evaluate(() => {
    const music = (window as AudioTestWindow).audioObservation.music;
    return {
      track: music?.currentSrc.split("/").at(-1),
      loop: music?.loop,
      playing: !!music && !music.paused && music.currentTime > 0,
    };
  });
}

export async function expectMusic(page: Page, track: string | RegExp, loop: boolean) {
  await expect.poll(() => musicState(page)).toEqual({
    track: typeof track === "string" ? track : expect.stringMatching(track), loop, playing: true,
  });
}

export function heardCues(page: Page) {
  return page.evaluate(() => (window as AudioTestWindow).audioObservation.cues);
}
