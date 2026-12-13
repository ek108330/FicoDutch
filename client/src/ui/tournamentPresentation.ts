import { createContext } from "react";
import type { Placement, TournamentAttempt, TournamentRnGain, TournamentStatus } from "../network/tournamentApi";

export const tournamentBonusLabels: Record<string, string> = { dutch: "Dutch réussi", perfect: "Perfect-0", domination: "Domination" };
export const tournamentAttemptLabels: Record<TournamentAttempt["status"], string> = {
  active: "En cours", normal: "Terminée", abandoned: "Abandon", disconnected: "Déconnexion",
  closing: "Interrompue à la clôture", incident: "Incident serveur",
};

export const tournamentStatus: Record<TournamentStatus, string> = {
  cancelled: "Tournoi annulé", withdrawn: "Désisté", eliminated: "Éliminé", unranked: "Non classé",
  winner: "Vainqueur", finished: "Tournoi terminé", "not-registered": "Non inscrit", "not-qualified": "Phase verrouillée",
  maximum: "Quota atteint", eligible: "Minimum atteint", registered: "Minimum à atteindre", rescued: "Repêché",
  finalist: "Finaliste", qualified: "Qualifié",
};
export const tournamentDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
export const tournamentPhaseDates = (formatter: Intl.DateTimeFormat, start: number | null, end: number | null) => {
  if (start == null) return "Ouverture à annoncer";
  if (end == null) return `Depuis le ${formatter.format(start)}`;
  return `${formatter.format(start)} – ${formatter.format(end)}`;
};
export const points = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rnNumber = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
export const tournamentRnLabel = ({ credited }: TournamentRnGain) =>
  credited > 0 && credited < .001 ? "< 0,001 RN" : `${credited > 0 ? "+" : ""}${rnNumber.format(credited)} RN`;
export const tournamentRnNotice = (gain: TournamentRnGain) => {
  const amount = tournamentRnLabel(gain);
  const credit = gain.credited > 1 ? "crédités" : "crédité";
  if (gain.credited === gain.promised) return `Tournoi · ${amount} ${credit}.`;
  if (gain.credited === 0) return `Tournoi · 0 RN crédité sur +${gain.promised}. Tu es déjà au plafond de 100 RN.`;
  return `Tournoi · ${amount} ${credit} sur +${gain.promised}. Le plafond de 100 RN est atteint.`;
};
export const medalNames = ["Or", "Argent", "Bronze"] as const;
export const TournamentMedalContext = createContext<Readonly<Record<string, Placement>>>({});
