import { useCallback, useEffect, useRef, useState } from "react";
import { tournamentPath } from "../network/tournamentApi";

type View = "overview" | "rounds" | "rules" | "history" | "notices" | "result";
type Modal = "settings" | "withdraw";
type Location = { view: View; detail?: string; modal?: Modal };
const overview: Location = { view: "overview" };
const readLocation = (): Location => {
  const entry = window.history.state?.tournament;
  return entry && entry.view !== "rewards" ? entry : overview;
};

function writeLocation(location: Location, replace = false) {
  const state = { ficoDutch: true, previous: tournamentPath, tournament: location };
  if (replace) window.history.replaceState(state, "", tournamentPath);
  else window.history.pushState(state, "", tournamentPath);
  return location;
}

export function useTournamentNavigation(navigate: (path: string) => void) {
  const [location, setLocation] = useState(readLocation);
  const nextView = useRef<View | null>(null);

  useEffect(() => {
    function restore() {
      if (window.location.pathname !== tournamentPath) return;
      const current = readLocation();
      const target = nextView.current;
      nextView.current = null;
      setLocation(target && target !== current.view
        ? writeLocation({ view: target }, current.view !== "overview")
        : current);
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const open = useCallback((view: View, detail?: string) => {
    const current = readLocation();
    if (view === current.view && detail === current.detail) return;
    if (current.detail && current.view !== "result" && current.view !== view) {
      if (nextView.current) return;
      nextView.current = view;
      window.history.back();
      return;
    }
    setLocation(writeLocation({ view, detail }, current.view !== "overview" && (view !== current.view || !!current.detail)));
  }, []);

  function toggleDetail(id: string) {
    const { view, detail } = readLocation();
    if (id === detail) window.history.back();
    else open(view, id);
  }

  function openModal(modal: Modal) {
    const current = readLocation();
    if (current.modal === modal) return;
    setLocation(writeLocation({ ...current, modal }, !!current.modal));
  }

  const closeModal = useCallback((modal: Modal) => {
    if (window.location.pathname === tournamentPath && readLocation().modal === modal) window.history.back();
  }, []);

  function back() {
    if (window.history.state?.previous) window.history.back();
    else navigate("/");
  }

  return { ...location, open, toggleDetail, openModal, closeModal, back };
}
