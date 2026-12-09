import anonymousNames from "../../../shared/anonymousNames.json" with { type: "json" };
import avatarPalette from "../../../shared/avatarPalette.json" with { type: "json" };
import botThemes from "../../../shared/botThemes.json" with { type: "json" };
import type { PersonalTheme } from "../config/personalTheme";
import type { AnonymousProfiles, GamePlayer } from "./gameTypes";

const { colors, legacyStyleCount } = avatarPalette;
const { themes } = botThemes;
const avatarStyles = Array.from({ length: 4 * colors.length * (colors.length - 1) }, (_, index) => legacyStyleCount + index);
const ratings = Array.from({ length: 21 }, (_, index) => 40 + index);

const extraAnonymousNames = {
  pokemon: ["Chenipan", "Aspicot", "Rattata", "Piafabec", "Abo", "Raichu",
    "Sabelette", "Nidorina", "Mélofée", "Goupix", "Mystherbe", "Ramoloss"],
  "one-piece": ["Koby", "Tashigi", "Smoker", "Mihawk", "Rebecca", "Bon Clay",
    "Kinémon", "Crocodile", "Katakuri", "Reiju", "Kuma", "Bartolomeo"],
  noel: ["Père Noël", "Mère Noël", "Lutin Farceur", "Renarde des neiges", "Bonhomme de neige", "Mandarine",
    "Écharpe", "Cloche", "Pomme de pin", "Praline", "Noisette", "Truffe"],
  ghibli: ["Catbus", "Kanta", "Lin", "Boh", "Kamaji", "Ursula",
    "Fio", "Gina", "Dola", "Baron", "Haru", "Shizuku"],
} satisfies Record<Exclude<PersonalTheme, "standard" | "presidentielle">, readonly string[]>;

export function anonymousThemeName(theme: PersonalTheme, pseudo: string): string {
  if (theme === "standard" || theme === "presidentielle") return pseudo;
  // The shared profile holds the original alias. Its position also identifies the local themed alias.
  const index = anonymousNames.indexOf(pseudo);
  return themes[theme][index] ?? extraAnonymousNames[theme][index - themes[theme].length] ?? pseudo;
}

function draw<T>(choices: readonly T[]): T {
  const [bits] = crypto.getRandomValues(new Uint32Array(1));
  return choices[Math.floor(bits * choices.length / 2 ** 32)];
}

export function dealAnonymousProfiles(players: readonly Pick<GamePlayer, "id">[], previous?: AnonymousProfiles): AnonymousProfiles {
  const usedNames = new Set<string>();
  const usedStyles = new Set<number>();

  return Object.fromEntries(players.map(({ id }) => {
    const last = previous?.[id];
    const pseudo = draw(anonymousNames.filter((name) => name !== last?.pseudo && !usedNames.has(name)));
    const avatarStyle = draw(avatarStyles.filter((style) => style !== last?.avatarStyle && !usedStyles.has(style)));
    const rating = draw(ratings.filter((value) => value !== last?.rating));
    usedNames.add(pseudo);
    usedStyles.add(avatarStyle);
    return [id, { pseudo, avatarStyle, rating }];
  }));
}
