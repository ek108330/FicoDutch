import { Crown } from "lucide-react";
import type { ReactNode } from "react";
import type { DirectoryPlayer } from "../../../shared/statistics";
import PlayerAvatar from "./PlayerAvatar";
import RatingBadge from "./RatingBadge";
import { ProfileLink } from "./ScreenLink";
import PlayerTile from "./PlayerTile";

export function PlayerPodium<Player extends {
  id: string; name: string; avatarStyle?: number | null;
}>({ players, navigate, label, renderScore }: {
  players: readonly Player[]; navigate: (path: string) => void; label: string; renderScore: (player: Player) => ReactNode;
}) {
  if (!players.length) return null;
  return <section className="rating-podium" aria-label={label}>
    <ol>{players.slice(0, 3).map((player, index) => {
      const { id, name } = player;
      return (
      <PlayerTile className="podium-step" key={id} data-place={index + 1}>
        <ProfileLink accountId={id} navigate={navigate} className="player-tile-action">
          <span className="podium-rank">
            <span className="sr-only">Rang </span><b>{index + 1}</b>
          </span>
          {index === 0 && <Crown className="podium-crown" aria-hidden="true" />}
          <PlayerAvatar id={id} name={name} accountId={id} mini />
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
  return <PlayerPodium players={players} navigate={navigate} label="Podium RN"
    renderScore={({ rating }) => <RatingBadge className="podium-rating" rating={rating} showLabel />} />;
}
