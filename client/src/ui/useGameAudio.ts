import { useCallback, useEffect, useRef, useState } from "react";

type FeedbackKind = "draw" | "discard" | "power" | "reaction";
type GameSound = FeedbackKind | "click" | "tap" | "slide" | "flip" | "select" | "swap" | "gift" | "penalty" |
  "deal" | "emoji" | "dutch" | "turn" | "reward";
export type PlayGameSound = (sound: GameSound) => void;
export type MusicScene = "menu" | "game" | "score";

const musicTracks: Record<MusicScene, readonly string[]> = {
  menu: ["menu-loading.mp3", "menu-harp.mp3"],
  game: ["game-where-was-i.mp3", "game-wave.mp3"],
  score: ["score-the-battle.mp3"],
};
const cues = {
  "friend-online": "friend-online.mp3",
  "chat-message": "chat-message.mp3",
  "friend-invitation": "friend-invitation.mp3",
  "countdown-start": "countdown-start.mp3",
  "countdown-end": "countdown-end.mp3",
  "round-win": "round-win.mp3",
  "dutch-loss": "dutch-loss.mp3",
};
type AudioCue = keyof typeof cues;
const socialCues = ["friend-online", "chat-message", "friend-invitation"] satisfies AudioCue[];
const gameCues = ["countdown-start", "countdown-end", "round-win", "dutch-loss"] satisfies AudioCue[];
export type PlayAudioCue = (kind: AudioCue, getOffset?: () => number) => (() => void) | undefined;

const musicKey = "ficodutch-music-volume";
const effectsKey = "ficodutch-effects-volume";
const soundKey = "ficodutch-game-sound";
const audioFiles = import.meta.glob<string>("../assets/audio/*.mp3", {
  eager: true, import: "default", query: "?url&no-inline",
});
const audioSource = (name: string) => audioFiles[`../assets/audio/${name}`];
const scoreOpusType = 'audio/webm; codecs="opus"';
const scoreFallback = audioSource(musicTracks.score[0]);
const silentAudio = "data:audio/wav;base64,UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA";
const musicFadeSeconds = 0.3;
const maximumMusicGain = 0.5;
type Tone = readonly [from: number, to: number, seconds: number, peak: number];
const tones: Record<Exclude<GameSound, "dutch" | "reward">, Tone> = {
  draw: [360, 490, 0.17, 0.16],
  discard: [295, 180, 0.16, 0.17],
  power: [480, 720, 0.21, 0.16],
  reaction: [540, 360, 0.19, 0.18],
  click: [1_280, 940, 0.042, 0.055],
  tap: [670, 540, 0.07, 0.12],
  slide: [280, 510, 0.14, 0.15],
  flip: [610, 420, 0.16, 0.16],
  select: [560, 680, 0.11, 0.12],
  swap: [335, 670, 0.44, 0.17],
  gift: [430, 580, 0.25, 0.17],
  penalty: [260, 115, 0.32, 0.21],
  deal: [550, 300, 0.038, 0.13],
  emoji: [720, 900, 0.12, 0.12],
  turn: [880, 1175, 0.18, 0.065],
};

function readVolume(key: string, defaultValue: number) {
  const saved = localStorage.getItem(key);
  if (saved === null || !Number.isFinite(Number(saved))) return defaultValue;
  return Math.max(0, Math.min(100, Math.round(Number(saved))));
}

function playTrumpet(context: AudioContext, output: GainNode) {
  const notes = [[523.25, 0, 0.15], [659.25, 0.17, 0.15], [783.99, 0.34, 0.36]];
  for (const [pitch, offset, length] of notes) {
    const start = context.currentTime + offset;
    const oscillator = context.createOscillator();
    const brass = context.createBiquadFilter();
    const gain = context.createGain();
    oscillator.type = "sawtooth";
    oscillator.frequency.setValueAtTime(pitch * 0.98, start);
    oscillator.frequency.exponentialRampToValueAtTime(pitch, start + 0.026);
    brass.type = "lowpass";
    brass.Q.value = 2.4;
    brass.frequency.setValueAtTime(1_350, start);
    brass.frequency.linearRampToValueAtTime(2_700, start + 0.04);
    brass.frequency.exponentialRampToValueAtTime(1_600, start + length);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(0.06, start + 0.022);
    gain.gain.setValueAtTime(0.047, start + length * 0.6);
    gain.gain.exponentialRampToValueAtTime(0.001, start + length);
    oscillator.connect(brass).connect(gain).connect(output);
    oscillator.start(start);
    oscillator.stop(start + length + 0.01);
  }
}

function createAudio() {
  const context = new AudioContext();
  const music = new Audio();
  const fade = context.createGain();
  const musicGain = context.createGain();
  const effectsGain = context.createGain();
  music.preload = "none";
  fade.gain.value = 0;
  context.createMediaElementSource(music).connect(fade).connect(musicGain).connect(context.destination);
  effectsGain.connect(context.destination);
  const state = { context, music, fade, musicGain, effectsGain, foreground: true, musicScene: null as MusicScene | null,
    requestedScene: "menu" as MusicScene, switchTimer: undefined as number | undefined,
    selection: 0, scoreOpus: undefined as string | undefined,
    musicRequest: undefined as AbortController | undefined, objectUrl: undefined as string | undefined,
    mediaPermission: "unknown" as "unknown" | "checking" | "granted" | "blocked",
    previousTracks: new Map<MusicScene, string>(), buffers: new Map<AudioCue, Promise<AudioBuffer | null>>() };
  music.addEventListener("playing", () => {
    if (!state.foreground || document.hidden) music.pause();
    else if (state.switchTimer === undefined) fadeMusic(state, 1);
  });
  music.addEventListener("error", () => {
    if (state.scoreOpus && music.dataset.trackSource === state.scoreOpus) loadMusic(state, scoreFallback, state.selection);
  });
  return state;
}

function playTone(context: AudioContext, output: GainNode, [from, to, seconds, peak]: Tone, delay = 0) {
  const start = context.currentTime + delay;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "triangle";
  oscillator.frequency.setValueAtTime(from, start);
  oscillator.frequency.exponentialRampToValueAtTime(to, start + seconds * 0.72);
  gain.gain.setValueAtTime(0.001, start);
  gain.gain.linearRampToValueAtTime(peak, start + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.001, start + seconds);
  oscillator.connect(gain).connect(output);
  oscillator.start(start);
  oscillator.stop(start + seconds + 0.01);
}

function playEffect(state: ReturnType<typeof createAudio>, kind: GameSound) {
  const { context, effectsGain, foreground } = state;
  if (!foreground || document.hidden || context.state !== "running" || effectsGain.gain.value === 0) return;
  if (kind === "dutch") playTrumpet(context, effectsGain);
  else if (kind === "reward") {
    playTone(context, effectsGain, [698.46, 698.46, 0.18, 0.066]);
    playTone(context, effectsGain, [932.33, 932.33, 0.18, 0.064], 0.09);
    playTone(context, effectsGain, [1_174.66, 1_174.66, 0.31, 0.071], 0.19);
  }
  else playTone(context, effectsGain, tones[kind]);
}

function fadeMusic(state: ReturnType<typeof createAudio>, target: number) {
  const time = state.context.currentTime;
  const gain = state.fade.gain;
  if (typeof gain.cancelAndHoldAtTime === "function") {
    gain.cancelAndHoldAtTime(time);
  } else {
    const currentGain = gain.value;
    gain.cancelScheduledValues(time);
    gain.setValueAtTime(currentGain, time);
  }
  gain.linearRampToValueAtTime(target, time + musicFadeSeconds);
}

function cancelMusicSwitch(state: ReturnType<typeof createAudio>) {
  window.clearTimeout(state.switchTimer);
  state.switchTimer = undefined;
}

function playMusic(state: ReturnType<typeof createAudio>) {
  if (state.foreground && !document.hidden &&
      state.musicGain.gain.value > 0 && state.music.hasAttribute("src") && state.music.paused && !state.music.ended) {
    void state.music.play().catch(() => {});
  }
}

function stopMusicLoad(state: ReturnType<typeof createAudio>) {
  state.musicRequest?.abort();
  state.musicRequest = undefined;
  state.music.pause();
  state.music.removeAttribute("src");
  delete state.music.dataset.trackSource;
  state.music.load();
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = undefined;
}

function loadMusic(state: ReturnType<typeof createAudio>, source: string, selection: number) {
  if (state.selection !== selection) return;
  stopMusicLoad(state);
  const controller = new AbortController();
  state.musicRequest = controller;
  function ready(blob?: Blob) {
    if (controller.signal.aborted || state.selection !== selection) return;
    state.musicRequest = undefined;
    state.objectUrl = blob && URL.createObjectURL(blob);
    state.music.dataset.trackSource = source;
    state.music.src = state.objectUrl ?? source;
    playMusic(state);
  }
  // A complete response can be reused on the next launch, including by Chrome's media player.
  void fetch(source, { cache: import.meta.env.PROD ? "force-cache" : "default", signal: controller.signal })
    .then((response) => {
      if (!response.ok) throw new Error("Musique indisponible");
      return response.blob();
    }).then(ready, () => ready());
}

function switchMusic(state: ReturnType<typeof createAudio>) {
  const { music, requestedScene, previousTracks } = state;
  const selection = ++state.selection;
  const tracks = musicTracks[requestedScene];
  const choices = tracks.length > 1 ? tracks.filter((track) => track !== previousTracks.get(requestedScene)) : tracks;
  const track = choices[Math.floor(Math.random() * choices.length)];
  previousTracks.set(requestedScene, track);
  state.musicScene = requestedScene;
  state.fade.gain.cancelScheduledValues(state.context.currentTime);
  state.fade.gain.setValueAtTime(0, state.context.currentTime);
  music.loop = requestedScene !== "score";
  if (requestedScene === "score" && music.canPlayType(scoreOpusType)) {
    stopMusicLoad(state);
    void import("../assets/score-the-battle.webm?url").then(({ default: source }) => {
      state.scoreOpus = source;
      loadMusic(state, source, selection);
    }, () => loadMusic(state, scoreFallback, selection));
    return;
  }
  loadMusic(state, requestedScene === "score" ? scoreFallback : audioSource(track), selection);
}

function syncMusic(state: ReturnType<typeof createAudio>, scene: MusicScene, volume: number, gesture = false) {
  const { music, context } = state;
  state.requestedScene = scene;
  state.musicGain.gain.value = volume / 100 * maximumMusicGain;
  if (!state.foreground || volume === 0) {
    cancelMusicSwitch(state);
    music.pause();
    return;
  }
  if (!gesture && context.state !== "running") return;
  if (gesture || navigator.userActivation?.hasBeenActive) state.mediaPermission = "granted";
  if (state.mediaPermission !== "granted") {
    if (state.mediaPermission === "unknown") {
      state.mediaPermission = "checking";
      // Some browsers allow AudioContext but block media playback until a gesture.
      // Check with a silent frame so a blocked launch does not download the music.
      const probe = new Audio(silentAudio);
      void probe.play().then(() => {
        probe.pause();
        if (state.mediaPermission !== "checking") return;
        state.mediaPermission = "granted";
        if (context.state === "running" && state.foreground && !document.hidden && state.musicGain.gain.value > 0) switchMusic(state);
      }, () => {
        if (state.mediaPermission === "checking") state.mediaPermission = "blocked";
      });
    }
    return;
  }

  if (scene === state.musicScene) {
    if (state.switchTimer !== undefined) {
      cancelMusicSwitch(state);
      fadeMusic(state, 1);
    }
    playMusic(state);
  } else if (music.paused || music.ended || context.state !== "running") {
    cancelMusicSwitch(state);
    switchMusic(state);
  } else if (state.switchTimer === undefined) {
    fadeMusic(state, 0);
    state.switchTimer = window.setTimeout(() => {
      state.switchTimer = undefined;
      switchMusic(state);
    }, musicFadeSeconds * 1_000);
  }
}

function prepareCue(audio: ReturnType<typeof createAudio>, kind: AudioCue) {
  const existing = audio.buffers.get(kind);
  if (existing) return existing;
  const request = fetch(audioSource(cues[kind])).then((response) => {
    if (!response.ok) throw new Error("Audio indisponible");
    return response.arrayBuffer();
  }).then((bytes) => audio.context.decodeAudioData(bytes)).catch(() => {
    audio.buffers.delete(kind);
    return null;
  });
  audio.buffers.set(kind, request);
  return request;
}

export function useGameAudio(scene: MusicScene, inHub: boolean) {
  const [musicVolume, setMusicVolume] = useState(() => readVolume(musicKey, 30));
  const [effectsVolume, setEffectsVolume] = useState(() => readVolume(effectsKey, localStorage.getItem(soundKey) === "off" ? 0 : 100));
  const audio = useRef<ReturnType<typeof createAudio> | null>(null);
  const visibility = useRef({ pageShown: true, nativeForeground: true });

  useEffect(() => {
    let active = true;
    function updateAudio(gesture = false) {
      if (!window.AudioContext) return;
      const { pageShown, nativeForeground } = visibility.current;
      const foreground = !document.hidden && pageShown && nativeForeground;
      if (!foreground && !audio.current) return;

      const state = audio.current ??= createAudio();
      state.foreground = foreground;
      state.effectsGain.gain.value = effectsVolume / 100;
      if (foreground && inHub && effectsVolume > 0) {
        for (const kind of gameCues) void prepareCue(state, kind);
      }
      if (foreground && state.context.state !== "running") {
        void state.context.resume().then(() => {
          if (active && audio.current === state) syncMusic(state, scene, musicVolume);
        }, () => {});
      }
      syncMusic(state, scene, musicVolume, gesture);
    }

    function unlock(event: Event) {
      updateAudio(event.isTrusted);
      const state = audio.current;
      if (!state?.foreground || effectsVolume === 0) return;
      for (const kind of socialCues) void prepareCue(state, kind);
      if (event.type !== "click" || !event.isTrusted || !(event.target instanceof Element)) return;
      const button = event.target.closest('button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"]');
      if (!button || button.matches(':disabled, [aria-disabled="true"]')) return;
      if (state.context.state === "running") playEffect(state, "click");
      else void state.context.resume().then(() => playEffect(state, "click")).catch(() => {});
    }

    function pageHidden() {
      visibility.current.pageShown = false;
      updateAudio();
    }

    function pageShown() {
      visibility.current.pageShown = true;
      updateAudio();
    }

    function nativeVisibility(event: MessageEvent) {
      if (event.source !== null ||
          (event.data !== "ficodutch:foreground" && event.data !== "ficodutch:background")) return;
      visibility.current.nativeForeground = event.data === "ficodutch:foreground";
      updateAudio();
    }

    const events = ["pointerup", "touchend", "keydown", "click"];
    const changeVisibility = () => updateAudio();
    for (const event of events) window.addEventListener(event, unlock, true);
    document.addEventListener("visibilitychange", changeVisibility);
    window.addEventListener("pagehide", pageHidden);
    window.addEventListener("pageshow", pageShown);
    window.addEventListener("message", nativeVisibility);
    updateAudio();

    return () => {
      active = false;
      for (const event of events) window.removeEventListener(event, unlock, true);
      document.removeEventListener("visibilitychange", changeVisibility);
      window.removeEventListener("pagehide", pageHidden);
      window.removeEventListener("pageshow", pageShown);
      window.removeEventListener("message", nativeVisibility);
    };
  }, [effectsVolume, inHub, musicVolume, scene]);

  useEffect(() => () => {
    const state = audio.current;
    if (!state) return;
    state.selection++;
    cancelMusicSwitch(state);
    stopMusicLoad(state);
    void state.context.close().catch(() => {});
    audio.current = null;
  }, []);

  const playSound = useCallback<PlayGameSound>((kind) => {
    const state = audio.current;
    if (state) playEffect(state, kind);
  }, []);

  const playCue = useCallback<PlayAudioCue>((kind, getOffset) => {
    const state = audio.current;
    if (!state?.foreground || state.context.state !== "running" || state.effectsGain.gain.value === 0) return;
    const received = performance.now();
    let active = true;
    let source: AudioBufferSourceNode | undefined;
    void prepareCue(state, kind).then((buffer) => {
      if (!active || !buffer || !state.foreground || document.hidden ||
          state.context.state !== "running" || state.effectsGain.gain.value === 0) return;
      const offset = getOffset?.() ?? 0;
      if (offset >= buffer.duration || (!getOffset && performance.now() - received > 1_000)) return;
      source = state.context.createBufferSource();
      source.buffer = buffer;
      const cueGain = state.context.createGain();
      cueGain.gain.value = kind === "countdown-start" ? 0.5 : 1;
      source.connect(cueGain).connect(state.effectsGain);
      source.onended = () => { source?.disconnect(); cueGain.disconnect(); source = undefined; };
      source.start(0, offset);
    });
    return () => {
      active = false;
      source?.stop();
    };
  }, []);

  function changeMusicVolume(value: number) {
    localStorage.setItem(musicKey, String(value));
    setMusicVolume(value);
  }

  function changeEffectsVolume(value: number) {
    localStorage.setItem(effectsKey, String(value));
    setEffectsVolume(value);
  }

  return { musicVolume, effectsVolume, changeMusicVolume, changeEffectsVolume, playSound, playCue };
}
