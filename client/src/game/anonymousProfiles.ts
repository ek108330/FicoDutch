import anonymousNames from "../../../shared/anonymousNames.json" with { type: "json" };
import avatarPalette from "../../../shared/avatarPalette.json" with { type: "json" };
import type { AnonymousProfiles, GamePlayer } from "./gameTypes";

const { colors, legacyStyleCount } = avatarPalette;
const avatarStyles = Array.from({ length: 4 * colors.length * (colors.length - 1) }, (_, index) => legacyStyleCount + index);
const ratings = Array.from({ length: 21 }, (_, index) => 40 + index);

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
