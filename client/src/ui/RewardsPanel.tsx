import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { X } from "lucide-react";
import { categories, levels } from "../../../shared/rewards.json";
import type { RewardCategory, Rewards } from "../../../shared/rewardTypes";
import { readRewards } from "../network/accountApi";
import type { OwnRewards } from "../network/useRewards";
import { RewardDot } from "./RewardDot";
import { CollectibleCard } from "./RewardBadge";
import { getThresholds, rewardNumber as number } from "./rewardLabels";
import "./RewardsPanel.css";

const ids = Object.keys(categories) as RewardCategory[];
const categoryNameBreaks: Partial<Record<RewardCategory, number>> = { collector: 6, domination: 4 };
const rowSize = 5;
const chanceIds = new Set<RewardCategory>(["collector", "blackKings", "first", "overTen", "counterDutch"]);
const groups = [
  { title: "Jeu", categories: ids.filter((id) => !chanceIds.has(id)) },
  { title: "Chance", categories: ids.filter((id) => chanceIds.has(id)) },
];
const totalBadges = ids.reduce((count, id) => count + getThresholds(id).length, 0);
const percentFormat = new Intl.NumberFormat("fr", { style: "percent", maximumFractionDigits: 2 });
const compactNumber = new Intl.NumberFormat("fr", { useGrouping: false });
const date = new Intl.DateTimeFormat("fr", { dateStyle: "medium" });
const handPositions = [
  [13, 61, -20], [25, 48, -13], [37.5, 38, -7], [50, 34, 0],
  [62.5, 38, 7], [75, 48, 13], [87, 61, 20],
];

type Tier = { tier: number; unseen?: boolean; unlockedAt?: number; historical?: boolean };
type Collection = { name: string; icon: string; description: string; thresholds: readonly number[]; count: number; badges: Tier[]; population?: number[] };
type MarkTiers = (tiers: number[]) => Promise<unknown>;
const collectionTierLabel = (tier: number, thresholds: readonly number[]) => `${levels[tier].name} · ${number.format(thresholds[tier])}`;

function CategoryProgress({ name, thresholds, count, compact = false }: Pick<Collection, "name" | "thresholds" | "count"> & { compact?: boolean }) {
  const next = thresholds.find((target) => count < target);
  const max = next ?? thresholds.at(-1)!;
  const format = compact ? compactNumber : number;
  const separator = compact ? "/" : " / ";
  const value = Math.min(max, count);
  const counter = next ? `${format.format(count)}${separator}${format.format(next)}` : `${format.format(count)} · Max`;
  const meter = <progress aria-label={`Progression · ${name}`} value={value} max={max} />;

  if (!compact) return <div className="reward-progress reward-detail-progress">
    <div className="reward-detail-progress-caption">
      <div>
        <span>Progression</span>
        <strong className="reward-detail-progress-count">{counter}</strong>
      </div>
      <strong className="reward-detail-progress-percent">{percentFormat.format(value / max)}</strong>
    </div>
    {meter}
  </div>;

  return <span className="reward-progress">
    {meter}
    <span>{counter}</span>
  </span>;
}

export function RewardTierDialog({ collection, mark, onInspect, onClose, id }: {
  collection: Collection; mark?: MarkTiers;
  onInspect: () => void; onClose: () => void; id: string;
}) {
  const { badges, name, icon, description, thresholds, population } = collection;
  const [selected, setSelected] = useState(() => Math.max(0, ...badges.map(({ tier }) => tier)));
  const [inspected, setInspected] = useState<number[]>([]);
  const recorded = useRef(new Set<number>());
  const tiles = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const selectedBadge = badges.find(({ tier }) => tier === selected);
  const selectedNew = !!mark && (selectedBadge?.unseen || inspected.includes(selected));
  const unlockedBy = population?.[selected] ?? 0;
  const playerCount = `${number.format(unlockedBy)} ${unlockedBy <= 1 ? "joueur" : "joueurs"}`;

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
      void mark(displayed).catch(() => {
        for (const tier of displayed) recorded.current.delete(tier);
      });
    }, { threshold: .4 });
    for (const badge of tiles.current.querySelectorAll("[data-unseen-tier]")) observer.observe(badge);
    return () => observer.disconnect();
  }, [badges, mark, onInspect]);

  return <dialog className="reward-detail" id={id} ref={dialog} aria-labelledby={titleId} onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="reward-dialog-content">
      <header className="reward-detail-heading">
        <h2 id={titleId} className="reward-dialog-title">{name}</h2>
        <p>{description}.</p>
        <button type="button" className="reward-dialog-close" aria-label="Fermer les paliers" onClick={() => dialog.current?.close()}>
          <X size={19} aria-hidden="true" />
        </button>
      </header>
      <div className="reward-stage">
        <div className="reward-featured" aria-hidden="true">
          <CollectibleCard icon={icon} threshold={thresholds[selected]} tier={selected} locked={!selectedBadge} />
        </div>
        <div className="reward-hand" role="group" aria-label="Sept paliers" ref={tiles}>
          {thresholds.map((target, tier) => {
            const badge = badges.find((entry) => entry.tier === tier);
            const isNew = !!mark && (badge?.unseen || inspected.includes(tier));
            const [x, y, angle] = handPositions[tier];
            const label = `${collectionTierLabel(tier, thresholds)} · ${badge ? "Débloqué" : "Verrouillé"}`;
            return <button type="button" className="reward-hand-card" key={tier}
              style={{ "--hand-x": `${x}%`, "--hand-y": `${y}%`, "--hand-angle": `${angle}deg` } as CSSProperties}
              aria-label={label} aria-pressed={selected === tier} aria-description={isNew ? "Nouvelle médaille" : undefined}
              data-unseen-tier={mark && badge?.unseen ? tier : undefined} onClick={() => setSelected(tier)} title={label}>
              {isNew && <RewardDot />}
              <CollectibleCard icon={icon} threshold={target} tier={tier} locked={!badge} />
            </button>;
          })}
        </div>
      </div>
      <div className="reward-detail-info" aria-live="polite">
        <strong>{levels[selected].name}{selectedNew && " · Nouveau"}</strong>
        <span className="reward-detail-population"
          title={`${playerCount} ${unlockedBy <= 1 ? "a obtenu ce badge" : "ont obtenu ce badge"}`}>{playerCount}</span>
        <p>{selectedBadge?.unlockedAt !== undefined
          ? `${selectedBadge.historical ? "Repris le" : "Débloqué le"} ${date.format(selectedBadge.unlockedAt)}`
          : selectedBadge ? "Débloqué" : "Verrouillé"}</p>
      </div>
      <CategoryProgress {...collection} />
    </div>
  </dialog>;
}

export function RewardCategoryTile({ collection, isOpen, unread, detailId, label, onOpen }: {
  collection: Collection; isOpen: boolean; unread: boolean; detailId: string; label?: ReactNode; onOpen: () => void;
}) {
  const { badges, icon, thresholds, name } = collection;
  const tier = Math.max(0, ...badges.map((badge) => badge.tier));
  const unlocked = badges.length > 0;
  return <button type="button" className="reward-tile reward-category" aria-label={name} aria-haspopup="dialog"
    aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined}
    aria-description={`${collectionTierLabel(tier, thresholds)}${unlocked ? "" : " · Verrouillé"}${unread ? " · Nouvelles médailles à consulter" : ""}`}
    onClick={onOpen}>
    {unread && <RewardDot />}
    <CollectibleCard icon={icon} threshold={thresholds[tier]} tier={tier} locked={!unlocked} />
    <strong className="reward-category-name">{label ?? name}</strong>
    <CategoryProgress {...collection} compact />
  </button>;
}

function RewardsGrid({ data, mark, tournamentProgress }: {
  data: Rewards; mark?: OwnRewards["mark"]; tournamentProgress?: { unlocked: number; total: number };
}) {
  const [expanded, setExpanded] = useState<RewardCategory>();
  const [openedDot, setOpenedDot] = useState(false);
  const detailId = useId();
  const flagInspected = useCallback(() => setOpenedDot(true), []);
  const byCategory = useMemo(() => {
    const badgesById = new Map(ids.map((id) => [id, new Map<number, Tier>()]));
    for (const badge of data.badges) {
      const badges = badgesById.get(badge.category);
      if (badges && Number.isInteger(badge.tier) && badge.tier >= 0 && badge.tier < getThresholds(badge.category).length) {
        badges.set(badge.tier, badge);
      }
    }
    return new Map([...badgesById].map(([id, badges]) => [id, [...badges.values()]]));
  }, [data.badges]);
  const subtotal = (group: RewardCategory[]) => group.reduce((sum, id) => sum + byCategory.get(id)!.length, 0);
  const unlocked = subtotal(ids) + (tournamentProgress?.unlocked ?? 0);
  const total = totalBadges + (tournamentProgress?.total ?? 0);
  const collection = (category: RewardCategory): Collection => ({
    ...categories[category], icon: category, thresholds: getThresholds(category), count: data.counters[category] ?? 0,
    badges: byCategory.get(category)!, population: data.population[category],
  });
  const markExpanded = useCallback((tiers: number[]) =>
    mark && expanded ? mark(tiers.map((tier) => ({ category: expanded, tier }))) : Promise.resolve(), [expanded, mark]);

  function renderRows(group: RewardCategory[]) {
    const rows = Array.from({ length: Math.ceil(group.length / rowSize) }, (_, index) =>
      group.slice(index * rowSize, (index + 1) * rowSize));
    return rows.map((row, index) => (
        <div className="reward-grid" key={row[0]} role="group" aria-label={`Catégories de médailles · rangée ${index + 1}`}>
          {row.map((category) => {
            const badges = byCategory.get(category)!;
            const { name } = categories[category];
            const nameBreak = categoryNameBreaks[category];
            const isOpen = expanded === category;
            const unread = !!mark && (badges.some(({ unseen }) => unseen) || (isOpen && openedDot));
            return <RewardCategoryTile key={category} collection={collection(category)} isOpen={isOpen} unread={unread} detailId={detailId}
              label={nameBreak ? <>{name.slice(0, nameBreak)}<wbr />{name.slice(nameBreak)}</> : name}
              onOpen={() => { setExpanded(category); setOpenedDot(unread); }} />;
          })}
        </div>
    ));
  }

  return <>
    <div className="reward-global">
      <strong>{unlocked} / {total} médailles débloquées{tournamentProgress ? " — " : ""}
        {tournamentProgress && percentFormat.format(total ? unlocked / total : 0)}</strong>
      {!tournamentProgress && <strong>{Math.round(total ? 100 * unlocked / total : 0)} %</strong>}
      <progress aria-label="Progression globale des médailles" value={unlocked} max={total || 1} />
    </div>
    {tournamentProgress ? groups.map(({ title, categories: group }) =>
      <section key={title} className="archive-card rewards-panel reward-group" aria-labelledby={`${detailId}-${title}`}>
        <div className="tournament-collection-heading">
          <h2 id={`${detailId}-${title}`}>{title}</h2><strong>{subtotal(group)} médailles débloquées</strong>
        </div>
        {renderRows(group)}
      </section>) : renderRows(ids)}
    {expanded && <RewardTierDialog key={expanded} id={detailId} collection={collection(expanded)}
      mark={mark && markExpanded} onInspect={flagInspected}
      onClose={() => { setExpanded(undefined); setOpenedDot(false); }} />}
  </>;
}

export default function RewardsPanel({ id, own, standalone, children, tournamentProgress }: {
  id: string; own?: OwnRewards; standalone?: boolean; children?: ReactNode; tournamentProgress?: { unlocked: number; total: number };
}) {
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
  return <><section className={standalone ? "rewards-overview" : "archive-card rewards-panel"} aria-label="Médailles">
    {!standalone && <h2>Médailles</h2>}
    {message ? <div role="alert">
      <p>{message}</p>
      <button type="button" onClick={own ? own.refresh : () => retry((value) => value + 1)}>Réessayer</button>
    </div> : data ? <RewardsGrid data={data} mark={own?.mark} tournamentProgress={tournamentProgress} /> : <p role="status">Chargement des médailles…</p>}
  </section>{children}</>;
}
