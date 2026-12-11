import { createContext, useContext } from "react";
import { accountPrefix, themes } from "../../../shared/botThemes.json";

export const themeLabels = {
  standard: "Standard", pokemon: "Pokémon", "one-piece": "One Piece", noel: "Noël",
  ghibli: "Studio Ghibli", presidentielle: "Politico",
} as const;
export type PersonalTheme = keyof typeof themeLabels;
const defaultPersonalTheme: PersonalTheme = "standard";
export const PersonalThemeContext = createContext<PersonalTheme>(defaultPersonalTheme);
export const usePersonalTheme = () => useContext(PersonalThemeContext);

function themeStorageKey(accountId?: string) {
  return accountId ? `ficodutch-theme:${accountId}` : "ficodutch-theme";
}

export function readPersonalTheme(accountId?: string): PersonalTheme {
  const saved = localStorage.getItem(themeStorageKey(accountId));
  return saved && Object.hasOwn(themeLabels, saved) ? saved as PersonalTheme : defaultPersonalTheme;
}

export function savePersonalTheme(theme: PersonalTheme, accountId?: string) {
  localStorage.setItem(themeStorageKey(accountId), theme);
}

export function botThemeIndex(id: string, genericName?: string) {
  if (id.startsWith(accountPrefix)) {
    const index = Number(id.slice(accountPrefix.length)) - 1;
    if (Number.isInteger(index) && index >= 0 && index < themes.pokemon.length) return index;
  }
  const generic = genericName && /^Bot ([1-5])$/.exec(genericName);
  return generic ? Number(generic[1]) - 1 : undefined;
}

export function botThemeName(theme: PersonalTheme, id: string, name: string, generic = false) {
  const index = botThemeIndex(id, generic ? name : undefined);
  return theme !== "standard" && index !== undefined ? themes[theme][index] ?? name : name;
}

export function hubPlayerName(theme: PersonalTheme, player: { id: string; accountId?: string; pseudo: string; isBot?: boolean; namedInHub?: boolean }) {
  return player.isBot && !player.namedInHub ? botThemeName(theme, player.accountId ?? player.id, player.pseudo, !player.accountId) : player.pseudo;
}
