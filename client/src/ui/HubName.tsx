import type { Hub } from "../../../shared/hubTypes";
import PlayerAvatar from "./PlayerAvatar";
import { TournamentMedal } from "./TournamentTiles";

export default function HubName({ hub }: { hub: Pick<Hub, "name" | "creatorAvatar"> }) {
  const avatar = hub.creatorAvatar;
  return <span className="hub-name">
    {avatar && <PlayerAvatar id={avatar.id} name={hub.name.slice("Hub de ".length)} style={avatar.style}
      accountId={avatar.initials ? undefined : avatar.id} initials={avatar.initials} mini />}
    <span>{hub.name}<TournamentMedal accountId={avatar?.id} /></span>
  </span>;
}
