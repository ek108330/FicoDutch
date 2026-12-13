import { useState } from "react";
import { signInTournamentPilot, tournamentPilotGrant, type AccountSession } from "../network/accountApi";
import HomeLogo from "./HomeLogo";

export function TournamentPilotGrant() {
  const [grant, setGrant] = useState<{ code: string; origin: string }>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  return <details className="home-panel home-offline">
    <summary>Essai Android du tournoi</summary>
    <button type="button" className="primary-button" disabled={busy} onClick={() => {
      setBusy(true);
      setGrant(undefined);
      setNotice("");
      void tournamentPilotGrant().then(setGrant, (failure) => setNotice(failure.message)).finally(() => setBusy(false));
    }}>Générer un code d’essai</button>
    {grant && <>
      <p>Colle ce code dans NokNokDutch Essai. Il est valable dix minutes et utilisable une seule fois.</p>
      <input aria-label="Code d’essai généré" value={grant.code} readOnly onFocus={(event) => event.target.select()} />
      <button type="button" onClick={() => {
        void navigator.clipboard.writeText(grant.code).then(() => setNotice("Code copié."), () => setNotice("Sélectionne le code pour le copier."));
      }}>Copier le code</button>
    </>}
    {notice && <small role="status">{notice}</small>}
  </details>;
}

export function TournamentPilotSignIn({ onSignIn }: { onSignIn: (session: AccountSession) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <main className="home-page" data-home-entry>
    <header className="top-bar home-top-bar"><div className="brand"><HomeLogo /></div></header>
    <div className="home-content"><form className="home-panel home-offline" onSubmit={(event) => {
      event.preventDefault();
      if (busy || !code.trim()) return;
      setBusy(true);
      setError("");
      void signInTournamentPilot(code.trim()).then(onSignIn, (failure) => setError(failure.message)).finally(() => setBusy(false));
    }}>
      <h1>Essai du tournoi hors ligne</h1>
      <p>Utilise un code généré depuis ton compte Kevin ou TestPC.</p>
      <input type="password" aria-label="Code d’essai" placeholder="Code d’essai" value={code} autoComplete="off"
        autoCapitalize="none" spellCheck={false} onChange={(event) => setCode(event.target.value)} />
      <button type="submit" className="primary-button" disabled={busy || !code.trim()}>Ouvrir l’essai</button>
      {error && <p role="alert">{error}</p>}
    </form></div>
  </main>;
}
