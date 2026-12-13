import { useEffect, useState, type FormEvent, type RefObject } from "react";
import { ArrowLeft, Check, Circle, UserRound } from "lucide-react";
import type { Account } from "../../../shared/statistics";
import accountRules from "../../../shared/accountRules.json";
import { AccountRequestError, checkNameAvailability, profilePath, rememberedAccountHandle, rename, signIn, type AccountSession } from "../network/accountApi";
import HomeLogo from "./HomeLogo";
import PlayerAvatar from "./PlayerAvatar";
import AvatarEditor, { type AvatarLeaveGuard } from "./AvatarEditor";
import AvatarModeration from "./AvatarModeration";
import "./AccountScreen.css";

type Props = {
  account: Account | null;
  onChange: (session: AccountSession) => void;
  navigate: (path: string) => void;
  forStats?: boolean;
  forRewards?: boolean;
  startRegistration?: boolean;
  entry?: boolean;
  onGuest?: () => void;
  registrationPath?: string;
  online: boolean;
  avatarGuard: RefObject<AvatarLeaveGuard | null>;
  onAvatarSync: () => void;
  onSignOut: () => Promise<AccountSession>;
};

const { handle: handleRules, password: passwordRules } = accountRules;
const namePattern = new RegExp(`^${handleRules.pattern}$`);
const emptyRegistration = { handle: "", passwordLength: 0 };
const lengthHint = ({ minLength, maxLength }: typeof passwordRules) => `${minLength} à ${maxLength} caractères.`;
const validLength = (length: number, { minLength, maxLength }: typeof passwordRules) =>
  length >= minLength && length <= maxLength;

function registrationErrors(handle: string, passwordLength: number) {
  return {
    handle: !validLength(handle.length, handleRules) ? `Ton pseudo doit faire ${lengthHint(handleRules)}`
      : !namePattern.test(handle) ? "Commence ton pseudo par une lettre et utilise seulement des lettres A–Z et des chiffres." : "",
    password: !validLength(passwordLength, passwordRules) ? `Ton mot de passe doit faire ${lengthHint(passwordRules)}` : "",
  };
}

function RegistrationRule({ valid, children }: { valid: boolean; children: string }) {
  const Mark = valid ? Check : Circle;
  return <li data-valid={valid}><Mark size={12} aria-hidden="true" />{children}</li>;
}

export default function AccountScreen({ account, onChange, navigate, forStats, forRewards, startRegistration = false,
  entry, onGuest, registrationPath, online, avatarGuard, onAvatarSync, onSignOut }: Props) {
  const [creating, setCreating] = useState(startRegistration);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [registration, setRegistration] = useState(emptyRegistration);
  const [submitted, setSubmitted] = useState(false);
  const [handleError, setHandleError] = useState("");
  const registrationCheck = registrationErrors(registration.handle, registration.passwordLength);
  const pseudoError = handleError || (submitted ? registrationCheck.handle : "");
  const passwordError = submitted ? registrationCheck.password : "";
  const [pseudo, setPseudo] = useState<string>();
  const [availability, setAvailability] = useState<{ name: string; available: boolean }>();
  const name = pseudo ?? account?.name ?? "";
  const normalizedName = name.charAt(0).toUpperCase() + name.slice(1);
  const candidate = account && normalizedName !== account.name &&
    validLength(name.length, handleRules) && namePattern.test(name) ? normalizedName : "";
  const canRename = online && !!candidate && availability?.name === candidate && availability.available;
  const signingIn = !account && !creating;

  useEffect(() => {
    if (!candidate || !online) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void checkNameAvailability(candidate, controller.signal).then(({ available }) => {
        if (!controller.signal.aborted) setAvailability({ name: candidate, available });
      }, () => {});
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [candidate, name, online]);

  async function run(work: () => Promise<AccountSession>, changed?: () => void) {
    setBusy(true);
    setNotice("");
    setError("");
    setHandleError("");
    try {
      onChange(await work());
      changed?.();
    } catch (caught) {
      if (!account && creating && caught instanceof AccountRequestError && caught.status === 409) {
        setHandleError(caught.message);
      } else {
        setError(caught instanceof Error ? caught.message : "Le compte est momentanément indisponible.");
      }
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (account) {
      if (canRename) void run(() => rename(normalizedName), () => {
        setPseudo(undefined);
        setNotice("Pseudo enregistré.");
      });
      return;
    }

    const form = event.currentTarget;
    const data = new FormData(form);
    const handle = String(data.get("handle") ?? "");
    const password = String(data.get("password") ?? "");
    if (creating) {
      setRegistration({ handle, passwordLength: password.length });
      setSubmitted(true);
      setError("");
      setHandleError("");
      const errors = registrationErrors(handle, password.length);
      if (errors.handle || errors.password) {
        const invalid = form.elements.namedItem(errors.handle ? "handle" : "password");
        if (invalid instanceof HTMLInputElement) invalid.focus();
        return;
      }
    }
    void run(() => signIn(handle, password, creating),
      () => { if (!forStats && !forRewards && !/^\/(parties|bilans|mes-parties)(\/|$)/.test(location.pathname)) navigate("/"); });
  }

  if (account) return <main className="archive-screen account-custom">
    <div className="account-custom-body">
      <header className="account-custom-header">
        <a className="archive-back" href="/" onClick={(event) => { event.preventDefault(); navigate("/"); }}>
          <ArrowLeft size={17} aria-hidden="true" /> Accueil
        </a>
        <span className="account-wordmark">NokNok<span>Dutch</span></span>
      </header>
      <div className="account-custom-title"><h1>Mon compte</h1>{!online && <span>Hors ligne</span>}</div>
      <section className="account-custom-identity" aria-label="Identité du joueur">
        <PlayerAvatar id={account.id} accountId={account.id} name={account.name} />
        <div><strong>{account.name}</strong><span>Avatar actuel</span></div>
        {online ? <a href={profilePath(account.id)} onClick={(event) => { event.preventDefault(); navigate(profilePath(account.id)); }}>Mon profil public</a>
          : <button type="button" disabled>Mon profil public</button>}
      </section>
      <AvatarEditor key={account.id} account={account} guardRef={avatarGuard} onSync={onAvatarSync} />
      <section className="account-custom-details" aria-labelledby="account-identity-heading">
        <h2 id="account-identity-heading">Identité et connexion</h2>
        <div className="account-custom-login"><span>Identifiant de connexion</span><strong>{account.handle}</strong></div>
        <form onSubmit={submit}>
          <label htmlFor="account-pseudo">Pseudo</label>
          <div className="account-pseudo-row">
            <input id="account-pseudo" name="name" required pattern={handleRules.pattern} value={name} autoCapitalize="off"
              disabled={!online || busy} aria-describedby="pseudo-format" onChange={(event) => {
                setPseudo(event.target.value); setAvailability(undefined); setNotice("");
              }} />
            <button type="submit" disabled={busy || !canRename}>Changer</button>
          </div>
          <p id="pseudo-format">{candidate && availability?.name === candidate && !availability.available
            ? "Ce pseudo est déjà utilisé." : `${handleRules.minLength} à ${handleRules.maxLength} lettres ou chiffres, avec une lettre au début.`}</p>
        </form>
        <button className="account-danger" type="button" disabled={busy} onClick={() => {
          const leave = () => void run(onSignOut, () => navigate("/"));
          if (!avatarGuard.current?.(leave)) leave();
        }}>Se déconnecter</button>
        {notice && <p role="status">{notice}</p>}
        {error && <p className="archive-error" role="alert">{error}</p>}
      </section>
      {account.avatarModerator && <AvatarModeration online={online} />}
    </div>
  </main>;

  function switchAccountForm() {
    if (registrationPath) {
      navigate(creating ? "/compte" : registrationPath);
      return;
    }
    setCreating(!creating);
    setError("");
    setRegistration(emptyRegistration);
    setSubmitted(false);
    setHandleError("");
  }

  return (
    <main className={entry ? "archive-screen access-screen" : "archive-screen"}>
      {entry && <HomeLogo />}
      <section className={signingIn ? "account-card account-sign-in" : "account-card"}>
        {!entry && <a className="archive-back" href="/" onClick={(event) => { event.preventDefault(); navigate("/"); }}>
          <ArrowLeft size={17} aria-hidden="true" /> Accueil
        </a>}
        <h1><UserRound aria-hidden="true" /> {creating ? "Créer un compte" : "Connexion"}</h1>
        {forStats && <p>Connecte-toi pour retrouver tes statistiques personnelles.</p>}
        {forRewards && <p>Connecte-toi pour retrouver tes récompenses.</p>}
        <form onSubmit={submit} noValidate={creating} key={String(creating)}>
          {creating ? <>
            <div className="registration-field">
              <label htmlFor="registration-handle">Pseudo</label>
              <input id="registration-handle" name="handle" required autoComplete="username" autoCapitalize="off" disabled={busy}
                aria-invalid={!!pseudoError} aria-describedby={pseudoError ? "registration-handle-rules registration-handle-error" : "registration-handle-rules"}
                onChange={(event) => {
                  const handle = event.currentTarget.value;
                  setRegistration((previous) => ({ ...previous, handle }));
                  setHandleError("");
                }} />
              <ul id="registration-handle-rules" className="registration-rules">
                <RegistrationRule valid={validLength(registration.handle.length, handleRules)}>{lengthHint(handleRules)}</RegistrationRule>
                <RegistrationRule valid={namePattern.test(registration.handle)}>
                  {"Lettres A–Z et chiffres, avec une lettre au début."}
                </RegistrationRule>
              </ul>
              {pseudoError && <p id="registration-handle-error" className="archive-error" role="alert">{pseudoError}</p>}
            </div>
            <div className="registration-field">
              <label htmlFor="registration-password">Mot de passe</label>
              <input id="registration-password" name="password" type="password" required autoComplete="new-password" disabled={busy}
                aria-invalid={!!passwordError} aria-describedby={passwordError ? "registration-password-rules registration-password-error" : "registration-password-rules"}
                onChange={(event) => {
                  const passwordLength = event.currentTarget.value.length;
                  setRegistration((previous) => ({ ...previous, passwordLength }));
                }} />
              <ul id="registration-password-rules" className="registration-rules">
                <RegistrationRule valid={validLength(registration.passwordLength, passwordRules)}>{lengthHint(passwordRules)}</RegistrationRule>
              </ul>
              {passwordError && <p id="registration-password-error" className="archive-error" role="alert">{passwordError}</p>}
            </div>
          </> : <>
            <input name="handle" aria-label="Identifiant" placeholder="Identifiant" required pattern={handleRules.pattern}
              minLength={handleRules.minLength} maxLength={handleRules.maxLength} autoComplete="username" autoCapitalize="off"
              defaultValue={rememberedAccountHandle()} />
            <input name="password" aria-label="Mot de passe" placeholder="Mot de passe" type="password" required
              minLength={passwordRules.minLength} maxLength={passwordRules.maxLength} autoComplete="current-password" />
          </>}
          {notice && <p role="status">{notice}</p>}
          {error && <p className="archive-error" role="alert">{error}</p>}
          <button className="archive-primary" type="submit" disabled={busy}>
            {creating ? (busy ? "Création en cours…" : "Créer mon compte") : "Se connecter"}
          </button>
        </form>
        <div className="account-access-actions">
          <button type="button" disabled={busy} onClick={switchAccountForm}>
            {creating ? "J’ai déjà un compte" : "S’inscrire"}
          </button>
          {signingIn && onGuest && <button type="button" disabled={busy} onClick={onGuest}>Jouer en invité</button>}
        </div>
      </section>
    </main>
  );
}
