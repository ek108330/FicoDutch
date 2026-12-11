import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { X } from "lucide-react";
import { categories, levels } from "../../../shared/rewards.json";
import type { RewardBadge, RewardCategory, Rewards } from "../../../shared/rewardTypes";
import { readRewards } from "../network/accountApi";
import type { OwnRewards } from "../network/useRewards";
import { RewardDot } from "./RewardDot";
import { RewardCard } from "./RewardBadge";
import { getThresholds, rewardNumber as number, tierLabel } from "./rewardLabels";
import "./RewardsPanel.css";

const ids = Object.keys(categories) as RewardCategory[];
const categoryNameBreaks: Partial<Record<RewardCategory, number>> = { collector: 6, domination: 4 };
const rowSize = 5;
const rows = Array.from({ length: Math.ceil(ids.length / rowSize) }, (_, index) =>
  ids.slice(index * rowSize, (index + 1) * rowSize));
const totalBadges = ids.length * levels.length;
const compactNumber = new Intl.NumberFormat("fr", { useGrouping: false });
const date = new Intl.DateTimeFormat("fr", { dateStyle: "medium" });
const handPositions = [
  [13, 61, -20], [25, 48, -13], [37.5, 38, -7], [50, 34, 0],
  [62.5, 38, 7], [75, 48, 13], [87, 61, 20],
];

function CategoryProgress({ category, count, compact = false }: { category: RewardCategory; count: number; compact?: boolean }) {
  const next = getThresholds(category).find((target) => count < target);
  const max = next ?? getThresholds(category).at(-1)!;
  const format = compact ? compactNumber : number;
  const separator = compact ? "/" : " / ";
  return <span className="reward-progress">
    <progress aria-label={`Progression · ${categories[category].name}`} value={Math.min(max, count)} max={max} />
    <span>{next ? `${format.format(count)}${separator}${format.format(next)}` : `${format.format(count)} · Max`}</span>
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
          {getThresholds(category).map((_, tier) => {
            const badge = badges.find((entry) => entry.tier === tier);
            const isNew = !!mark && (badge?.unseen || inspected.includes(tier));
            const [x, y, angle] = handPositions[tier];
            const label = `${tierLabel({ category, tier })} · ${badge ? "Débloqué" : "Verrouillé"}`;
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
        <strong>{levels[selected].name}{selectedNew && " · Nouveau"}</strong>
        <span className="reward-detail-population"
          title={`${playerCount} ${unlockedBy <= 1 ? "a obtenu ce badge" : "ont obtenu ce badge"}`}>{playerCount}</span>
        <p>{selectedBadge
          ? `${selectedBadge.historical ? "Repris le" : "Débloqué le"} ${date.format(selectedBadge.unlockedAt)}`
          : "Verrouillé"}</p>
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
            const badge = badges.find((entry) => entry.tier === tier);
            const isOpen = expanded === category;
            const unread = !!mark && (badges.some(({ unseen }) => unseen) || (isOpen && openedDot));
            return <button type="button" className="reward-tile reward-category" key={category}
              aria-label={categories[category].name} aria-haspopup="dialog" aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined}
              aria-description={`${tierLabel({ category, tier })}${badge ? "" : " · Verrouillé"}${unread ? " · Nouvelles récompenses à consulter" : ""}`}
              onClick={() => { setExpanded(category); setOpenedDot(unread); }}>
              {unread && <RewardDot />}
              <RewardCard category={category} tier={tier} locked={!badge} />
              <strong className="reward-category-name">
                {nameBreak ? <>{name.slice(0, nameBreak)}<wbr />{name.slice(nameBreak)}</> : name}
              </strong>
              <CategoryProgress category={category} count={data.counters[category] ?? 0} compact />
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
