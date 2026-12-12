import { createContext } from "react";
import type { Placement, TournamentStatus } from "../network/tournamentApi";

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
export const medalNames = ["Or", "Argent", "Bronze"] as const;
export const TournamentMedalContext = createContext<Readonly<Record<string, Placement>>>({});
