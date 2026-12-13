import { useContext } from "react";
import { Anchor, Bell, Bird, Candy, CandyCane, Carrot, Cat, Cloud, Coffee, Compass, CookingPot, Cookie, Cross,
  Dog, Droplets, Fish, Flame, FlameKindling, Flag, Flower2, Footprints, Gem, Ghost, Gift, Heart, Leaf, Mountain,
  Music, Orbit, PawPrint, Sailboat, Skull, Snowflake, Sparkles, Star, Stethoscope, Sunrise, Swords, Target,
  TreePine, Waves, Wrench, Zap } from "lucide-react";
import { usePixelAvatar } from "../network/pixelAvatarDirectory";
import { AvatarOwnerContext, useLocalAvatar } from "../network/offlineAvatars";
import { PixelAvatarImage } from "./PixelAvatarImage";
import { botThemeIndex, botThemeName, usePersonalTheme } from "../config/personalTheme";
import { getAvatarStyle } from "./playerAvatarConfig";
import { accountPrefix } from "../../../shared/botThemes.json";

const shapes = {
  clubs: "M10 22h4l-1-5a5 5 0 1 0 3-7.5 5 5 0 1 0-8 0 5 5 0 1 0 3 7.5Z",
  diamonds: "M12 2 21 12 12 22 3 12Z",
  spades: "M12 2c-4.4 4.6-9 7.9-9 12a5 5 0 0 0 8 4L9 22h6l-2-4a5 5 0 0 0 8-4c0-4.1-4.6-7.4-9-12Z",
  hearts: "M12 21 4.1 13.3C-2 7.4 6 0 12 6.5 18 0 26 7.4 19.9 13.3Z",
  robot: "M9 6h2V2h2v4h2a4 4 0 0 1 4 4v1h2v6h-2a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4H3v-6h2v-1a4 4 0 0 1 4-4Z",
};

const themeIcons = {
  pokemon: [Zap, Flame, Droplets, Leaf, Music, PawPrint, Cloud, Ghost, Waves, FlameKindling,
    Fish, Cat, Dog, Sparkles, Waves, Orbit, Droplets, Footprints, Flower2, Bird],
  "one-piece": [Sailboat, Swords, Compass, Target, CookingPot, Cross, Flower2, Wrench, Skull, Anchor,
    Flag, Gem, Flame, Sunrise, Heart, Stethoscope, Ghost, PawPrint, Mountain, Carrot],
  noel: [Snowflake, Cookie, TreePine, Star, Footprints, Coffee, Candy, Cloud, Heart, Bell,
    Leaf, Music, PawPrint, Gift, CandyCane, Gem, Flame, Sparkles, Sunrise, Zap],
  ghibli: [Leaf, Sparkles, Droplets, Fish, Star, Cat, Flower2, Waves, PawPrint, Flame,
    Heart, Mountain, Gem, Compass, Cloud, Leaf, TreePine, Footprints, Ghost, Bird],
};

export default function PlayerAvatar({ id, name, style, accountId, initials: guestInitials, mini = false, isBot = false, botIndex: profileIndex }: {
  id: string; name: string; style?: number | null; accountId?: string; initials?: string; mini?: boolean; isBot?: boolean; botIndex?: number;
}) {
  const owner = useContext(AvatarOwnerContext);
  const remote = usePixelAvatar(!isBot && !guestInitials ? accountId : undefined);
  const local = useLocalAvatar(owner, !isBot && !guestInitials ? accountId : undefined);
  const pixel = local?.conflict ? remote ?? local.conflict : local?.pending?.avatar ?? remote ?? local?.server;
  const theme = usePersonalTheme();
  const avatarKey = isBot && profileIndex !== undefined ? accountPrefix + String(profileIndex + 1).padStart(12, "0") : id;
  const choice = getAvatarStyle(guestInitials ?? avatarKey, style);
  const mark = isBot ? "robot" : choice.symbol;
  const botIndex = isBot ? profileIndex ?? botThemeIndex(avatarKey, name) : undefined;
  const ThemeIcon = theme !== "standard" && theme !== "presidentielle" && botIndex !== undefined ? themeIcons[theme][botIndex] : undefined;
  const initials = Array.from(isBot ? botThemeName(theme, avatarKey, name, true) : name).slice(0, 2).join("").toLocaleUpperCase("fr");
  if (accountId && !isBot && !guestInitials) return <span className={`player-avatar player-avatar-pixel${mini ? " player-avatar-mini" : ""}`} aria-hidden="true">
    {pixel ? <PixelAvatarImage avatar={pixel} /> : initials}
  </span>;
  return <span className={`player-avatar${mini ? " player-avatar-mini" : ""}`} aria-hidden="true"
    data-bot-theme={ThemeIcon ? theme : undefined}
    style={ThemeIcon ? undefined : { backgroundColor: choice.background, color: choice.ink }}>
    {guestInitials ? <span className="guest-avatar-initials">{guestInitials}</span>
      : <>
        {ThemeIcon ? <ThemeIcon className="avatar-symbol" data-avatar-mark={theme} strokeWidth={2.25} />
          : <svg className="avatar-symbol" viewBox="0 0 24 24" data-avatar-mark={mark} aria-hidden="true">
            <path d={shapes[mark]} fill="currentColor" stroke="#000" strokeWidth="1.5" strokeLinejoin="round" />
            {isBot && <g fill="#fff" stroke="#000" strokeWidth="0.65">
              <circle cx="9" cy="12" r="1.55" /><circle cx="15" cy="12" r="1.55" />
              <rect x="9" y="16" width="6" height="1.5" rx="0.65" />
            </g>}
          </svg>}
        {!mini && <span style={ThemeIcon ? undefined : { color: choice.initials }}>{initials}</span>}
      </>}
  </span>;
}
