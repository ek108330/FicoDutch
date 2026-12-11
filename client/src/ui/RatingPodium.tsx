import { useEffect, useState } from "react";
import { profilePath, readPodium } from "../network/accountApi";
import { botThemeName, usePersonalTheme } from "../config/personalTheme";
import PlayerAvatar from "./PlayerAvatar";
import RatingBadge from "./RatingBadge";
import Link from "./ScreenLink";

function PodiumLaurels() {
  return <svg className="podium-laurels" viewBox="0 0 46 36" aria-hidden="true">
    {[false, true].map((mirrored) => <g key={String(mirrored)} transform={mirrored ? "translate(46 0) scale(-1 1)" : undefined}>
      <path d="M17 33C7 29 3 19 9 5" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <path d="M8 11Q5 6 11 2Q13 7 8 11ZM6 16Q1 13 3 8Q7 10 6 16ZM6 18Q6 13 12 11Q12 16 6 18ZM7 23Q1 22 1 17Q6 17 7 23ZM9 26Q7 20 12 17Q14 22 9 26ZM13 30Q7 31 4 25Q10 25 13 30ZM15 32Q11 27 15 23Q18 27 15 32Z" />
    </g>)}
  </svg>;
}

export default function RatingPodium({ navigate }: { navigate: (path: string) => void }) {
  const theme = usePersonalTheme();
  const [players, setPlayers] = useState<Awaited<ReturnType<typeof readPodium>>>([]);
  useEffect(() => {
    const controller = new AbortController();
    void readPodium(controller.signal).then(setPlayers, () => {});
    return () => controller.abort();
  }, []);
  if (!players.length) return null;
  return <section className="rating-podium" aria-label="Podium RN">
    <ol>{players.slice(0, 3).map(({ id, name, avatarStyle, avatarPhotoId, rating, demoBot }, index) => {
      const label = demoBot ? botThemeName(theme, id, name) : name;
      return (
      <li className="podium-step" key={id} data-place={index + 1}>
        <Link path={profilePath(id)} navigate={navigate}>
          <span className="podium-rank">
            {index === 0 && <PodiumLaurels />}
            <span className="sr-only">Rang </span>{index + 1}
          </span>
          <PlayerAvatar id={id} name={name} style={avatarStyle} photoId={avatarPhotoId} isBot={demoBot} mini />
          <span className="podium-player">
            <span className="podium-name" title={label}>{label}</span>
            <RatingBadge className="podium-rating" rating={rating} showLabel />
          </span>
        </Link>
      </li>);
    })}</ol>
  </section>;
}
