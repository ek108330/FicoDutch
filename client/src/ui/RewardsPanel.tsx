import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Crown, Dice5, Layers, Shield, Spade, Target, Trophy, Users, Zap } from "lucide-react";
import { categories, levels, thresholds } from "../../../shared/rewards.json";
import type { RewardBadge, RewardCategory, RewardKey, Rewards } from "../../../shared/rewardTypes";
import { readRewards } from "../network/accountApi";
import type { OwnRewards } from "../network/useRewards";
import "./RewardsPanel.css";

const icons = {
  rounds: Dice5, wins: Trophy, dutch: Zap, counterDutch: Shield, perfect: Target, blackKings: Spade,
  discards: Layers, exchanges: ArrowLeftRight, overTen: null, first: Crown,
};
const ids = Object.keys(categories) as RewardCategory[];
const rowSize = 5;
const totalBadges = ids.length * levels.length;
const number = new Intl.NumberFormat("fr");
const date = new Intl.DateTimeFormat("fr", { dateStyle: "long" });
const getThresholds = (id: RewardCategory) => thresholds[categories[id].maximum as keyof typeof thresholds];
const medalOutline = "M40 3 65 13 76 38 65 63 40 74 15 63 4 38 15 13Z";
const starOutline = "M40 2 52 12H68V27L78 38 68 50V65H52L40 76 28 65H12V50L2 38 12 27V12H28Z";

export function RewardDot() {
  return <span className="reward-dot" role="img" aria-label="Nouvelle récompense" />;
}

function Medal({ category, tier, locked }: RewardKey & { locked?: boolean }) {
  const { color } = levels[tier];
  const Icon = icons[category];
  const ornate = tier >= 5;
  return <svg className="reward-medal" data-locked={locked || undefined} viewBox="0 0 80 90" aria-hidden="true">
    <path d="M25 57 19 85 39 74 58 85 54 57Z" fill={color} opacity=".7" />
    <path d={ornate ? starOutline : medalOutline} fill={color} fillOpacity=".18" stroke={color} strokeWidth={ornate ? 2 : 3} />
    <circle cx="40" cy="38" r={ornate ? 26 : 25} fill={color} fillOpacity=".25" stroke={color} />
    {ornate && <path d="M40 7 50 16H63V29L72 38 63 48V61H50L40 70 30 61H17V48L8 38 17 29V16H30Z"
      fill="none" stroke={color} strokeOpacity=".7" />}
    {Icon ? <Icon x="24" y="22" width="32" height="32" color={color} strokeWidth={2.25} />
      : <text x="40" y="45" textAnchor="middle" fill={color} fontSize="21" fontWeight="800">+10</text>}
    {ornate && <path d="M18 61 24 55 27 59M62 61 56 55 53 59M36 58 40 55 44 58 40 62Z"
      stroke={color} strokeWidth="2" fill={tier === 6 ? color : "none"} />}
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

function ExpandedRewards({ category, badges, data, mark, onInspect, id }: {
  category: RewardCategory; badges: RewardBadge[]; data: Rewards; mark?: OwnRewards["mark"];
  onInspect: () => void; id: string;
}) {
  const [inspected, setInspected] = useState<number[]>([]);
  const recorded = useRef(new Set<number>());
  const tiles = useRef<HTMLDivElement>(null);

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

  return <section className="reward-detail" id={id} aria-label={`Paliers · ${categories[category].name}`}>
    <p>{categories[category].description}.</p>
    <CategoryProgress category={category} count={data.counters[category] ?? 0} />
    <div className="reward-grid" ref={tiles}>
      {getThresholds(category).map((threshold, tier) => {
        const badge = badges.find((entry) => entry.tier === tier);
        const isNew = !!mark && (badge?.unseen || inspected.includes(tier));
        const level = levels[tier].name;
        const tooltip = badge ? `${level} · ${badge.historical ? "Attribué rétroactivement" : "Débloqué"} le ${date.format(badge.unlockedAt)}` : level;
        return <article className="reward-level reward-tile" key={tier} data-unseen-tier={mark && badge?.unseen ? tier : undefined}
          data-unlocked={!!badge} aria-label={`${level} · ${number.format(threshold)} · ${badge ? "Débloqué" : "Verrouillé"}`} title={tooltip}>
          {isNew && <RewardDot />}
          <Medal category={category} tier={tier} locked={!badge} />
          <span className="reward-level-name">{level}</span>
          <strong>{number.format(threshold)}</strong>
          <Population total={data.population[category]?.[tier] ?? 0} />
        </article>;
      })}
    </div>
  </section>;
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
    {[ids.slice(0, rowSize), ids.slice(rowSize)].map((row, index) => (
      <Fragment key={row[0]}>
        <div className="reward-grid" role="group" aria-label={`Catégories de récompenses · rangée ${index + 1}`}>
          {row.map((category) => {
            const badges = byCategory.get(category)!;
            const tier = Math.max(...badges.map((badge) => badge.tier), 0);
            const isOpen = expanded === category;
            const unread = !!mark && (badges.some(({ unseen }) => unseen) || (isOpen && openedDot));
            const current = badges.length ? getThresholds(category)[tier] : 0;
            return <button type="button" className="reward-tile reward-category" key={category}
              aria-label={categories[category].name} aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined}
              aria-description={unread ? "Nouvelles récompenses à consulter" : undefined}
              onClick={() => { setExpanded(isOpen ? undefined : category); setOpenedDot(unread && !isOpen); }}>
              {unread && <RewardDot />}
              <Medal category={category} tier={tier} locked={!badges.length} />
              <strong className="reward-category-name">{categories[category].name}</strong>
              <span>Palier <strong>{number.format(current)}</strong></span>
              <CategoryProgress category={category} count={data.counters[category] ?? 0} />
              <Population total={data.population[category]?.[tier] ?? 0} />
            </button>;
          })}
        </div>
        {expanded && row.includes(expanded) && <ExpandedRewards key={expanded} id={detailId} category={expanded}
          badges={byCategory.get(expanded)!} data={data} mark={mark} onInspect={flagInspected} />}
      </Fragment>
    ))}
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
    <Medal category={badge.category} tier={badge.tier} />
    <div>
      <strong>Récompense débloquée</strong>
      <span>{categories[badge.category].name} · {levels[badge.tier].name} · {number.format(getThresholds(badge.category)[badge.tier])}</span>
    </div>
  </aside>;
}
