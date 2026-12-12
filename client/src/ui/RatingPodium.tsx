import type { ReactNode } from "react";
import type { DirectoryPlayer } from "../../../shared/statistics";
import PlayerAvatar from "./PlayerAvatar";
import RatingBadge from "./RatingBadge";
import { ProfileLink } from "./ScreenLink";
import PlayerTile from "./PlayerTile";

function PodiumLaurels() {
  return <svg className="podium-laurels" viewBox="0 0 46 36" aria-hidden="true">
    {[false, true].map((mirrored) => <g key={String(mirrored)} transform={mirrored ? "translate(46 0) scale(-1 1)" : undefined}>
      <path d="M17 33C7 29 3 19 9 5" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <path d="M8 11Q5 6 11 2Q13 7 8 11ZM6 16Q1 13 3 8Q7 10 6 16ZM6 18Q6 13 12 11Q12 16 6 18ZM7 23Q1 22 1 17Q6 17 7 23ZM9 26Q7 20 12 17Q14 22 9 26ZM13 30Q7 31 4 25Q10 25 13 30ZM15 32Q11 27 15 23Q18 27 15 32Z" />
    </g>)}
  </svg>;
}

export function PlayerPodium<Player extends {
  id: string; name: string; avatarStyle?: number | null; avatarPhotoId?: string | null;
}>({ players, navigate, label, renderScore }: {
  players: readonly Player[]; navigate: (path: string) => void; label: string; renderScore: (player: Player) => ReactNode;
}) {
  if (!players.length) return null;
  return <section className="rating-podium" aria-label={label}>
    <ol>{players.map((player, index) => {
      const { id, name, avatarStyle, avatarPhotoId } = player;
      return (
      <PlayerTile className="podium-step" key={id} data-place={index + 1}>
        <ProfileLink accountId={id} navigate={navigate} className="player-tile-action">
          <span className="podium-rank">
            {index === 0 && <PodiumLaurels />}
            <span className="sr-only">Rang </span>{index + 1}
          </span>
          <PlayerAvatar id={id} name={name} style={avatarStyle} photoId={avatarPhotoId} mini />
          <span className="podium-player">
            <span className="podium-name" title={name}>{name}</span>
            {renderScore(player)}
          </span>
        </ProfileLink>
      </PlayerTile>
    ); })}</ol>
  </section>;
}

export default function RatingPodium({ players, navigate }: { players: DirectoryPlayer[]; navigate: (path: string) => void }) {
  return <PlayerPodium players={players.filter(({ demoBot }) => !demoBot)} navigate={navigate} label="Podium RN"
    renderScore={({ rating }) => <RatingBadge className="podium-rating" rating={rating} showLabel />} />;
}
