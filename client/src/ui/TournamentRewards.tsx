import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { X } from "lucide-react";
import { levels } from "../../../shared/rewards.json";
import type { BadgeCategory, TournamentData, TournamentEvent } from "../network/tournamentApi";
import { CollectibleCard } from "./RewardBadge";
import { RewardDot } from "./RewardDot";
import "./RewardsPanel.css";

const categories: Record<BadgeCategory, { name: string; icon: string }> = {
  tournaments: { name: "Tournois terminés", icon: "rounds" },
  quarters: { name: "Quarts terminés", icon: "discards" },
  semifinals: { name: "Demies atteintes", icon: "duo" },
  finals: { name: "Finales atteintes", icon: "domination" },
  podiums: { name: "Podiums", icon: "invincible" },
  victories: { name: "Victoires", icon: "wins" },
};
const handPositions = [[13,61,-20], [25,48,-13], [37.5,38,-7], [50,34,0], [62.5,38,7], [75,48,13], [87,61,20]];

export default function TournamentRewards({ data, onSeen, category, onOpen, onClose }: {
  data: TournamentData; onSeen: (events: TournamentEvent[]) => void;
  category?: BadgeCategory; onOpen: (category: BadgeCategory) => void; onClose: (category: BadgeCategory) => void;
}) {
  const [selected, setSelected] = useState(0);
  const detail = useRef<HTMLDialogElement>(null);
  const title = useId();
  const reward = data.rewards.find((row) => row.category === category);
  const relevant = (key: BadgeCategory, threshold?: number) => data.events.filter(({ kind, payload }) =>
    kind === "badge" && payload.category === key && (threshold === undefined || payload.threshold === threshold));
  const total = data.rewards.reduce((sum, { total }) => sum + data.thresholds.filter((threshold) => threshold <= total).length, 0);
  useEffect(() => {
    const dialog = detail.current;
    if (!category || !dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, [category]);
  return <section className="tournament-panel tournament-rewards">
    <h2>Récompenses de tournoi</h2>
    <div className="reward-global"><strong>{total} / 42 récompenses débloquées</strong>
      <progress aria-label="Progression des récompenses de tournoi" value={total} max={42} /></div>
    <div className="reward-grid">
      {data.rewards.map(({ category: key, total }) => {
        const definition = categories[key];
        const tier = Math.max(0, data.thresholds.findLastIndex((threshold) => threshold <= total));
        const next = data.thresholds.find((threshold) => threshold > total) ?? data.thresholds.at(-1)!;
        return <button type="button" className="reward-tile reward-category" key={key} aria-haspopup="dialog"
          onClick={() => { setSelected(tier); onOpen(key); onSeen(relevant(key, data.thresholds[tier])); }}>
          {relevant(key).length > 0 && <RewardDot />}
          <CollectibleCard icon={definition.icon} threshold={data.thresholds[tier]} tier={tier} locked={total === 0} />
          <strong className="reward-category-name">{definition.name}</strong>
          <span className="reward-progress"><progress aria-label={`Progression · ${definition.name}`} value={Math.min(total, next)} max={next} />
            <span>{total}/{next}</span></span>
        </button>;
      })}
    </div>
    {reward && <dialog ref={detail} className="reward-detail" aria-labelledby={title} onClose={() => onClose(reward.category)}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="reward-dialog-content">
        <header className="reward-detail-heading"><h2 id={title} className="reward-dialog-title">{categories[reward.category].name}</h2>
          <button type="button" className="reward-dialog-close" aria-label="Fermer les paliers" onClick={() => detail.current?.close()}><X size={19} /></button></header>
        <div className="reward-stage">
          <div className="reward-featured"><CollectibleCard icon={categories[reward.category].icon}
            tier={selected} threshold={data.thresholds[selected]} locked={reward.total < data.thresholds[selected]} /></div>
          <div className="reward-hand" role="group" aria-label="Sept paliers">
            {data.thresholds.map((target, tier) => {
              const [x,y,angle] = handPositions[tier];
              return <button type="button" className="reward-hand-card" key={target}
                style={{ "--hand-x": `${x}%`, "--hand-y": `${y}%`, "--hand-angle": `${angle}deg` } as CSSProperties}
                aria-pressed={tier === selected} aria-label={`${levels[tier].name}, ${target}`}
                onClick={() => { setSelected(tier); onSeen(relevant(reward.category, target)); }}>
                {relevant(reward.category, target).length > 0 && <RewardDot />}
                <CollectibleCard icon={categories[reward.category].icon} threshold={target} tier={tier} locked={reward.total < target} />
              </button>;
            })}
          </div>
        </div>
        <div className="reward-detail-info" aria-live="polite">
          <strong>{levels[selected].name}</strong><span>{reward.population[selected]} joueur(s)</span>
          <p>{reward.total >= data.thresholds[selected] ? "Débloqué" : "Verrouillé"}</p>
        </div>
      </div>
    </dialog>}
  </section>;
}
