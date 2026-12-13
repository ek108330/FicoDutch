import { useId } from "react";
import { ClipboardList, FlagTriangleRight, Medal, Swords, type LucideIcon } from "lucide-react";
import { categories, levels } from "../../../shared/rewards.json";
import tournamentRewards from "../../../shared/tournamentRewards.json";
import type { RewardBadge, RewardKey } from "../../../shared/rewardTypes";
import type { TournamentBadge } from "../network/tournamentApi";
import { getThresholds, rewardNumber, tierLabel } from "./rewardLabels";
import rewardIcons from "../assets/reward-icons.svg?no-inline";
import "./RewardBadge.css";

const ids = Object.keys(categories);
const foilSparkle = "M0-8 2-2 8 0 2 2 0 8-2 2-8 0-2-2Z";
const tournamentIcons: Partial<Record<string, LucideIcon>> = {
  [tournamentRewards.rounds.icon]: ClipboardList,
  [tournamentRewards.semifinals.icon]: FlagTriangleRight,
  [tournamentRewards.finals.icon]: Swords,
  [tournamentRewards.podiums.icon]: Medal,
};

export function RewardCard({ category, tier, locked }: RewardKey & { locked?: boolean }) {
  return <CollectibleCard icon={category} threshold={getThresholds(category)[tier]} tier={tier} locked={locked} />;
}

export function CollectibleCard({ icon, threshold, tier, locked }: { icon: string; threshold: number; tier: number; locked?: boolean }) {
  const { foil } = levels[tier];
  const id = useId();
  const rare = tier >= 5;
  const TournamentIcon = tournamentIcons[icon];
  return <svg className="reward-card" data-locked={locked || undefined} viewBox="0 0 108 138" aria-hidden="true">
    <defs>
      <linearGradient id={`${id}-foil`} x1="5%" y1="0%" x2="95%" y2="100%">
        {foil.map((color, index) => <stop key={index} offset={index / (foil.length - 1)} stopColor={color} />)}
      </linearGradient>
      <clipPath id={`${id}-card`}><rect x="8" y="5" width="92" height="128" rx="10" /></clipPath>
    </defs>
    <rect x="8" y="5" width="92" height="128" rx="10" fill={`url(#${id}-foil)`} />
    <g clipPath={`url(#${id}-card)`}>
      <path d="M-12 99 104-15h14L3 109ZM16 138 122 22v31L43 142Z" fill="#fff" opacity={rare ? .37 : .18} />
      {tier >= 3 && <path d="M0 58 96-3h14L0 76ZM0 94 106 11v9L0 101Z" fill="#fff" opacity=".26" />}
    </g>
    <rect x="8" y="5" width="92" height="128" rx="10" fill="none" stroke={foil[0]} strokeWidth={rare ? 3 : 1.8} />
    <rect x="14" y="11" width="80" height="116" rx="7" fill="none" stroke="#fff" strokeOpacity=".61" />
    <circle cx="54" cy="48" r="27" fill="#fcfcff" fillOpacity=".59" stroke="#fff" strokeOpacity=".8" />
    {TournamentIcon ? <TournamentIcon x="34" y="28" size={40} color="#000" strokeWidth={2.25} />
      : <use href={`${rewardIcons}#${icon}`} x="31" y="25" width="46" height="46" />}
    {rare && <g fill={tier === 6 ? "#fff6ae" : foil[0]}>
      <path d={foilSparkle} transform="translate(85 22)" />
      <path d={foilSparkle} transform="translate(20 73) scale(.6)" />
      {tier === 6 && <path d={foilSparkle} transform="translate(82 73) scale(.72)" />}
    </g>}
    <rect x="18" y="83" width="72" height="34" rx="16" fill="#222439" stroke="#fff" strokeOpacity=".6" />
    <text className="reward-card-number" x="54" y="107" fill="#fffdf8" fontSize={threshold >= 10_000 ? 19 : 23}>
      {rewardNumber.format(threshold)}
    </text>
  </svg>;
}

export function RewardUnlocked({ badge }: { badge: RewardBadge }) {
  return <aside className="reward-toast" role="status" aria-label="Récompense débloquée">
    <RewardCard category={badge.category} tier={badge.tier} />
    <div>
      <strong>Récompense débloquée</strong>
      <span>{categories[badge.category].name} · {tierLabel(badge)}</span>
    </div>
  </aside>;
}

export function RoundRewards({ badges, tournamentBadge }: { badges: RewardBadge[]; tournamentBadge?: TournamentBadge }) {
  const title = badges.length + Number(!!tournamentBadge) === 1 ? "Récompense débloquée" : "Récompenses débloquées";
  const ordered = [...badges].sort((a, b) => ids.indexOf(a.category) - ids.indexOf(b.category) || a.tier - b.tier);
  const tournament = tournamentBadge?.category === "rounds" ? tournamentRewards.rounds : undefined;
  const tournamentTier = tournamentBadge && tournament ? tournament.thresholds.indexOf(tournamentBadge.threshold) : -1;
  return <aside className="round-reward-banner" role="status" aria-label={title}>
    <strong>{title}</strong>
    <ul>{ordered.map((badge) => (
      <li key={`${badge.category}:${badge.tier}`}>
        <RewardCard category={badge.category} tier={badge.tier} />
        <div>
          <strong>{categories[badge.category].name}</strong>
          <span>{tierLabel(badge)}</span>
        </div>
      </li>
    ))}
      {tournament && tournamentTier >= 0 && <li>
        <CollectibleCard icon={tournament.icon} tier={tournamentTier} threshold={tournament.thresholds[tournamentTier]} />
        <div><strong>{tournament.name}</strong>
          <span>{levels[tournamentTier].name} · {rewardNumber.format(tournament.thresholds[tournamentTier])}</span></div>
      </li>}
    </ul>
  </aside>;
}
