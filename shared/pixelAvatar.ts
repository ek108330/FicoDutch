export const avatarSide = 12;
export const avatarLength = avatarSide * avatarSide;
export const avatarPaletteVersion = 1;

export const pixelPalette = [
  ["Blanc", "#FFFFFF"], ["Gris clair", "#D1D5DB"], ["Gris moyen", "#808080"], ["Gris foncé", "#333333"], ["Noir", "#111111"],
  ["Rouge", "#EF4444"], ["Rouge foncé", "#991B1B"], ["Orange", "#F97316"], ["Jaune", "#FACC15"], ["Jaune clair", "#FEF08A"],
  ["Vert clair", "#84CC16"], ["Vert", "#22C55E"], ["Vert foncé", "#166534"], ["Turquoise", "#14B8A6"], ["Cyan", "#22D3EE"],
  ["Bleu", "#3B82F6"], ["Bleu foncé", "#1E3A8A"], ["Violet", "#8B5CF6"], ["Rose", "#EC4899"], ["Marron", "#92400E"],
  ["Bleu pétrole", "#155E75"],
] as const;

export type PixelAvatar = { palette: number; revision: string; pixels: string };

export function decodeAvatar(pixels: unknown, palette: unknown = avatarPaletteVersion): Uint8Array | undefined {
  if (palette !== avatarPaletteVersion || typeof pixels !== "string" || !/^[A-Za-z0-9_-]{192}$/.test(pixels)) return;
  const raw = atob(pixels.replace(/-/g, "+").replace(/_/g, "/"));
  const indices = Uint8Array.from(raw, (value) => value.charCodeAt(0));
  if (indices.every((index) => index < pixelPalette.length)) return indices;
}

export function encodeAvatar(pixels: Uint8Array) {
  return btoa(String.fromCharCode(...pixels)).replace(/\+/g, "-").replace(/\//g, "_");
}

const schemes = [
  [16, 13, 9, 0], [4, 8, 7, 9], [12, 10, 9, 1], [6, 0, 9, 5], [3, 14, 15, 0],
  [16, 9, 17, 18], [19, 9, 7, 0], [4, 18, 17, 1], [20, 14, 9, 0], [3, 11, 10, 9],
];

const mirror = (axis: number) => Math.min(axis, 11 - axis);
const families: ((x: number, y: number, phase: number) => number)[] = [
  (x, y, phase) => (x + (mirror(y) >> 1) + phase) % 7 < 4 ? 1 + x + 2 * mirror(y) : 0,
  (x, y, phase) => (y + 2 * mirror(x) + phase) % 9 < 4 ? 1 + y + mirror(x) : 0,
  (x, y, phase) => mirror(x) + mirror(y) > 4 ? 1 + mirror(x) + mirror(y) + phase : 0,
  (x, y, phase) => (Math.abs(x - y) + phase) % 5 < 3 ? 1 + Math.min(x, y) : 0,
  (x, y, phase) => {
    const column = y < 6 ? x : 11 - x;
    const row = mirror(y);
    return (column + 3 * row + phase) % 10 < 6 ? 1 + column + row : 0;
  },
  (x, y, phase) => (Math.min(mirror(x), mirror(y)) + phase) % 2 ? 1 + Math.min(mirror(x), mirror(y)) : 0,
  (x, y, phase) => (x % 4 + y % 4 + phase) % 4 < 2 ? 1 + x % 4 : 0,
  (x, y, phase) => ((x >> 2) + (y >> 2) + phase) % 2 === (x % 4 <= y % 4 ? 1 : 0) ? 1 + (x >> 2) + 2 * (y >> 2) : 0,
  (x, y, phase) => mirror(x) + mirror(y) < 5 ? 0 : 1 + Math.min(mirror(x), mirror(y)) + phase,
];

export function generatePixelAvatar(seed: string): Uint8Array {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 10;
  };
  const family = families[next() % families.length];
  const colors = schemes[next() % schemes.length].slice(0, 2 + next() % 3);
  const phase = next() % 12;
  const tones = Array.from({ length: avatarLength }, (_, index) => family(index % avatarSide, Math.floor(index / avatarSide), phase));
  const foreground = [...new Set(tones)].filter(Boolean).sort((a, b) => a - b);
  return Uint8Array.from(tones, (tone) => tone ? colors[1 + foreground.indexOf(tone) % (colors.length - 1)] : colors[0]);
}

export const avatarReportReasons = ["Offensant", "Haineux", "Sexuellement explicite", "Symbole inapproprié", "Autre motif"];
