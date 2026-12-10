import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowLeftRight, BicepsFlexed, Crown, Dice5, Layers, Magnet, Shield, Spade, Target, Trophy, Users, X, Zap } from "lucide-react";
import { categories, levels, thresholds } from "../../../shared/rewards.json";
import type { RewardBadge, RewardCategory, RewardKey, Rewards } from "../../../shared/rewardTypes";
import { readRewards } from "../network/accountApi";
import type { OwnRewards } from "../network/useRewards";
import "./RewardsPanel.css";

const icons = {
  rounds: Dice5, wins: Trophy, dutch: Zap, counterDutch: Shield, perfect: Target, blackKings: Spade,
  discards: Layers, exchanges: ArrowLeftRight, overTen: null, first: Crown,
  collector: Crown, duo: Zap, domination: BicepsFlexed, invincible: Shield, magnet: Magnet,
};
const ids = Object.keys(categories) as RewardCategory[];
const categoryNameBreaks: Partial<Record<RewardCategory, number>> = { collector: 6, domination: 4 };
const rowSize = 5;
const rows = Array.from({ length: Math.ceil(ids.length / rowSize) }, (_, index) =>
  ids.slice(index * rowSize, (index + 1) * rowSize));
const totalBadges = ids.length * levels.length;
const number = new Intl.NumberFormat("fr");
const date = new Intl.DateTimeFormat("fr", { dateStyle: "long" });
const getThresholds = (id: RewardCategory) => thresholds[categories[id].maximum as keyof typeof thresholds];
const foilSparkle = "M0-8 2-2 8 0 2 2 0 8-2 2-8 0-2-2Z";
const handPositions = [
  [13, 61, -20], [25, 48, -13], [37.5, 38, -7], [50, 34, 0],
  [62.5, 38, 7], [75, 48, 13], [87, 61, 20],
];
const rewardLabel = ({ category, tier }: RewardKey) => `${categories[category].name} · ${levels[tier].name} · ${number.format(getThresholds(category)[tier])}`;

export function RewardDot() {
  return <span className="reward-dot" role="img" aria-label="Nouvelle récompense" />;
}

function RewardCard({ category, tier, locked }: RewardKey & { locked?: boolean }) {
  const { foil } = levels[tier];
  const Icon = icons[category];
  const id = useId();
  const threshold = getThresholds(category)[tier];
  const rare = tier >= 5;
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
    {Icon ? <Icon x="34" y="29" width="40" height="40" color="#17233b" strokeWidth={1.8} />
      : <text className="reward-card-number" x="54" y="57" fill="#17233b" fontSize="24">+10</text>}
    {rare && <g fill={tier === 6 ? "#fff6ae" : foil[0]}>
      <path d={foilSparkle} transform="translate(85 22)" />
      <path d={foilSparkle} transform="translate(20 73) scale(.6)" />
      {tier === 6 && <path d={foilSparkle} transform="translate(82 73) scale(.72)" />}
    </g>}
    <rect x="18" y="83" width="72" height="34" rx="16" fill="#222439" stroke="#fff" strokeOpacity=".6" />
    <text className="reward-card-number" x="54" y="107" fill="#fffdf8" fontSize={threshold >= 10_000 ? 19 : 23}>
      {number.format(threshold)}
    </text>
  </svg>;
}

function Population({ total }: { total: number }) {
  const label = `${number.format(total)} ${total === 1 ? "joueur a obtenu ce badge" : "joueurs ont obtenu ce badge"}`;
  return <span className="reward-population" role="img" aria-label={label} title={label}>
    <Users aria-hidden="true" size={13} /> {number.format(total)}
  </span>;
}

function CategoryProgress({ category, count }: { category: RewardCategory; count: number }) {
  const next = getThresholds(category).find((target) => count < target);
  const max = next ?? getThresholds(category).at(-1)!;
  return <span className="reward-progress">
    <progress aria-label={`Progression · ${categories[category].name}`} value={Math.min(max, count)} max={max} />
    <span>{next ? `${number.format(count)} / ${number.format(next)}` : `${number.format(count)} · Max`}</span>
  </span>;
}

function ExpandedRewards({ category, badges, data, mark, onInspect, onClose, id }: {
  category: RewardCategory; badges: RewardBadge[]; data: Rewards; mark?: OwnRewards["mark"];
  onInspect: () => void; onClose: () => void; id: string;
}) {
  const [selected, setSelected] = useState(() => Math.max(0, ...badges.map(({ tier }) => tier)));
  const [inspected, setInspected] = useState<number[]>([]);
  const recorded = useRef(new Set<number>());
  const tiles = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const selectedBadge = badges.find(({ tier }) => tier === selected);
  const selectedNew = !!mark && (selectedBadge?.unseen || inspected.includes(selected));
  const unlockedBy = data.population[category]?.[selected] ?? 0;
  const goal = getThresholds(category)[selected];

  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  useEffect(() => {
    if (!mark || !tiles.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (document.hidden) return;
      const displayed = entries.flatMap((entry) => {
        const tier = Number((entry.target as HTMLElement).dataset.unseenTier);
        if (entry.intersectionRatio < .4 || !Number.isInteger(tier) || recorded.current.has(tier)) return [];
        recorded.current.add(tier);
        return [tier];
      });
      if (!displayed.length) return;
      setInspected((current) => [...current, ...displayed]);
      onInspect();
      void mark(displayed.map((tier) => ({ category, tier }))).catch(() => {
        for (const tier of displayed) recorded.current.delete(tier);
      });
    }, { threshold: .4 });
    for (const badge of tiles.current.querySelectorAll("[data-unseen-tier]")) observer.observe(badge);
    return () => observer.disconnect();
  }, [badges, category, mark, onInspect]);

  return <dialog className="reward-detail" id={id} ref={dialog} aria-labelledby={titleId} onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="reward-dialog-content">
      <header className="reward-detail-heading">
        <h2 id={titleId} className="reward-dialog-title">{categories[category].name}</h2>
        <p>{categories[category].description}.</p>
        <button type="button" className="reward-dialog-close" aria-label="Fermer les paliers" onClick={() => dialog.current?.close()}>
          <X size={19} aria-hidden="true" />
        </button>
      </header>
      <div className="reward-stage">
        <div className="reward-featured" aria-hidden="true">
          <RewardCard category={category} tier={selected} locked={!selectedBadge} />
        </div>
        <div className="reward-hand" role="group" aria-label="Sept paliers" ref={tiles}>
          {getThresholds(category).map((threshold, tier) => {
            const badge = badges.find((entry) => entry.tier === tier);
            const isNew = !!mark && (badge?.unseen || inspected.includes(tier));
            const [x, y, angle] = handPositions[tier];
            const label = `${levels[tier].name} · ${number.format(threshold)} · ${badge ? "Débloqué" : "Verrouillé"}`;
            return <button type="button" className="reward-hand-card" key={tier}
              style={{ "--hand-x": `${x}%`, "--hand-y": `${y}%`, "--hand-angle": `${angle}deg` } as CSSProperties}
              aria-label={label} aria-pressed={selected === tier} aria-description={isNew ? "Nouvelle récompense" : undefined}
              data-unseen-tier={mark && badge?.unseen ? tier : undefined} onClick={() => setSelected(tier)} title={label}>
              {isNew && <RewardDot />}
              <RewardCard category={category} tier={tier} locked={!badge} />
            </button>;
          })}
        </div>
      </div>
      <div className="reward-detail-info" aria-live="polite">
        <div>
          <strong>{levels[selected].name} · {number.format(goal)}</strong>
          <p>{selectedBadge ? `${selectedBadge.historical ? "Attribué rétroactivement" : "Débloqué"} le ${date.format(selectedBadge.unlockedAt)}` : "Verrouillé"}
            {selectedNew && " · Nouveau"}</p>
        </div>
        <div className="reward-detail-population">
          <strong>{number.format(unlockedBy)}</strong>
          <p>{unlockedBy === 1 ? "joueur a obtenu ce badge" : "joueurs ont obtenu ce badge"}</p>
        </div>
      </div>
      <CategoryProgress category={category} count={data.counters[category] ?? 0} />
    </div>
  </dialog>;
}

function RewardsGrid({ data, mark }: { data: Rewards; mark?: OwnRewards["mark"] }) {
  const [expanded, setExpanded] = useState<RewardCategory>();
  const [openedDot, setOpenedDot] = useState(false);
  const detailId = useId();
  const flagInspected = useCallback(() => setOpenedDot(true), []);
  const unlocked = data.badges.length;
  const percent = Math.round(unlocked * 100 / totalBadges);
  const byCategory = useMemo(() => new Map(ids.map((id) => [id, data.badges.filter(({ category }) => category === id)])), [data.badges]);

  return <>
    <div className="reward-global">
      <strong>{unlocked} / {totalBadges} récompenses débloquées</strong><strong>{percent} %</strong>
      <progress aria-label="Progression globale des récompenses" value={unlocked} max={totalBadges} />
    </div>
    {rows.map((row, index) => (
        <div className="reward-grid" key={row[0]} role="group" aria-label={`Catégories de récompenses · rangée ${index + 1}`}>
          {row.map((category) => {
            const badges = byCategory.get(category)!;
            const { name } = categories[category];
            const nameBreak = categoryNameBreaks[category];
            const tier = Math.max(...badges.map((badge) => badge.tier), 0);
            const isOpen = expanded === category;
            const unread = !!mark && (badges.some(({ unseen }) => unseen) || (isOpen && openedDot));
            const goal = getThresholds(category)[tier];
            return <button type="button" className="reward-tile reward-category" key={category}
              aria-label={categories[category].name} aria-haspopup="dialog" aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined}
              aria-description={`${levels[tier].name} · ${number.format(goal)}${badges.length ? "" : " · Verrouillé"}${unread ? " · Nouvelles récompenses à consulter" : ""}`}
              onClick={() => { setExpanded(category); setOpenedDot(unread); }}>
              {unread && <RewardDot />}
              <RewardCard category={category} tier={tier} locked={!badges.length} />
              <strong className="reward-category-name">
                {nameBreak ? <>{name.slice(0, nameBreak)}<wbr />{name.slice(nameBreak)}</> : name}
              </strong>
              <span>{badges.length ? levels[tier].name : "Verrouillé"}</span>
              <CategoryProgress category={category} count={data.counters[category] ?? 0} />
              <Population total={data.population[category]?.[tier] ?? 0} />
            </button>;
          })}
        </div>
    ))}
    {expanded && <ExpandedRewards key={expanded} id={detailId} category={expanded}
      badges={byCategory.get(expanded)!} data={data} mark={mark} onInspect={flagInspected}
      onClose={() => { setExpanded(undefined); setOpenedDot(false); }} />}
  </>;
}

export default function RewardsPanel({ id, own, standalone }: { id: string; own?: OwnRewards; standalone?: boolean }) {
  const [publicData, setPublicData] = useState<Rewards>();
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);
  const privateView = !!own;

  useEffect(() => {
    if (privateView) return;
    const controller = new AbortController();
    void readRewards(id, controller.signal).then((data) => {
      if (!controller.signal.aborted) { setPublicData(data); setError(undefined); }
    }, (caught: Error) => {
      if (!controller.signal.aborted) setError(caught.message);
    });
    return () => controller.abort();
  }, [attempt, id, privateView]);

  const data = own ? own.data : publicData;
  const message = own ? own.error : error;
  return <section className="archive-card rewards-panel" aria-label="Récompenses">
    {!standalone && <h2>Récompenses</h2>}
    {message ? <div role="alert">
      <p>{message}</p>
      <button type="button" onClick={own ? own.refresh : () => retry((value) => value + 1)}>Réessayer</button>
    </div> : data ? <RewardsGrid data={data} mark={own?.mark} /> : <p role="status">Chargement des récompenses…</p>}
  </section>;
}

export function RewardUnlocked({ badge }: { badge: RewardBadge }) {
  return <aside className="reward-toast" role="status" aria-label="Récompense débloquée">
    <RewardCard category={badge.category} tier={badge.tier} />
    <div>
      <strong>Récompense débloquée</strong>
      <span>{rewardLabel(badge)}</span>
    </div>
  </aside>;
}

export function RoundRewards({ badges }: { badges: RewardBadge[] }) {
  const title = badges.length === 1 ? "Récompense débloquée" : "Récompenses débloquées";
  const ordered = [...badges].sort((a, b) => ids.indexOf(a.category) - ids.indexOf(b.category) || a.tier - b.tier);
  return <aside className="round-reward-banner" role="status" aria-label={title}>
    <strong>{title}</strong>
    <ul>{ordered.map((badge) => (
      <li key={`${badge.category}:${badge.tier}`}>
        <RewardCard category={badge.category} tier={badge.tier} />
        <div>
          <strong>{categories[badge.category].name}</strong>
          <span>{levels[badge.tier].name} · {number.format(getThresholds(badge.category)[badge.tier])}</span>
        </div>
      </li>
    ))}</ul>
  </aside>;
}
