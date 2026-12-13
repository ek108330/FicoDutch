import { expect, type Page } from "@playwright/test";

type AudioObservation = {
  music?: HTMLMediaElement;
  source?: MediaElementAudioSourceNode;
  fade?: GainNode;
  volume?: GainNode;
  fadeTargets: number[];
  cues: string[];
  cueLevels: Record<string, number>;
  frequencies: number[];
};
type AudioTestWindow = Window & { audioObservation: AudioObservation };

export async function observeAudio(page: Page) {
  await page.addInitScript(() => {
    const observation: AudioObservation = { cues: [], cueLevels: {}, fadeTargets: [], frequencies: [] };
    (window as AudioTestWindow).audioObservation = observation;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.src.startsWith("data:audio/wav;")) observation.music = this;
      return play.call(this);
    };
    const createMediaSource = AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource = function (element) {
      observation.source = createMediaSource.call(this, element);
      return observation.source;
    };
    const connect = AudioNode.prototype.connect;
    const cueGains = new WeakMap<AudioBufferSourceNode, GainNode>();
    AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode | AudioParam, ...args: number[]) {
      if (destination instanceof GainNode) {
        if (this === observation.source) observation.fade = destination;
        if (this === observation.fade) observation.volume = destination;
        if (this instanceof AudioBufferSourceNode) cueGains.set(this, destination);
      }
      return Reflect.apply(connect, this, [destination, ...args]);
    } as typeof connect;
    const ramp = AudioParam.prototype.linearRampToValueAtTime;
    AudioParam.prototype.linearRampToValueAtTime = function (value, time) {
      if (this === observation.fade?.gain) observation.fadeTargets.push(value);
      return ramp.call(this, value, time);
    };

    const downloaded = new WeakMap<ArrayBuffer, string>();
    const decoded = new WeakMap<AudioBuffer, string>();
    const fetchResource = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetchResource(...args);
      if (!/\/audio\/[^/]+\.mp3$/.test(new URL(response.url).pathname)) return response;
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
      if (name) {
        observation.cues.push(name);
        observation.cueLevels[name] = cueGains.get(this)?.gain.value ?? 1;
      }
    };
    const setValueAtTime = AudioParam.prototype.setValueAtTime;
    AudioParam.prototype.setValueAtTime = function (value, time) {
      observation.frequencies.push(value);
      return setValueAtTime.call(this, value, time);
    };
  });
}

export function musicState(page: Page) {
  return page.evaluate(() => {
    const music = (window as AudioTestWindow).audioObservation.music;
    return {
      track: music?.dataset.trackSource ? new URL(music.dataset.trackSource, location.href).pathname.split("/").at(-1) : undefined,
      loop: music?.loop,
      playing: !!music && !music.paused && music.currentTime > 0,
    };
  });
}

export function musicPosition(page: Page) {
  return page.evaluate(() => (window as AudioTestWindow).audioObservation.music?.currentTime ?? 0);
}

export function musicDuration(page: Page) {
  return page.evaluate(() => (window as AudioTestWindow).audioObservation.music?.duration ?? 0);
}

export async function expectMusic(page: Page, track: string | RegExp, loop: boolean) {
  await expect.poll(() => musicState(page)).toEqual({
    track: typeof track === "string" ? track : expect.stringMatching(track), loop, playing: true,
  });
}

export function heardCues(page: Page) {
  return page.evaluate(() => (window as AudioTestWindow).audioObservation.cues);
}

export function cueLevels(page: Page) {
  return page.evaluate(() => (window as AudioTestWindow).audioObservation.cueLevels);
}

export function heardTone(page: Page, frequency: number) {
  return page.evaluate((note) => (window as AudioTestWindow).audioObservation.frequencies.filter((value) => value === note).length, frequency);
}

export async function observeVibration(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "vibrate", { value: (duration: number) => {
      const { dataset } = document.documentElement;
      if (duration > 0) dataset.vibrations = `${dataset.vibrations ?? ""}${duration},`;
      return true;
    } });
  });
}

export function musicMix(page: Page) {
  return page.evaluate(() => {
    const { volume, fadeTargets } = (window as AudioTestWindow).audioObservation;
    return { level: volume?.gain.value, fadeTargets };
  });
}
