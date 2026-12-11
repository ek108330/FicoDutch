import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Check, Circle, UserRound } from "lucide-react";
import type { Account } from "../../../shared/statistics";
import accountRules from "../../../shared/accountRules.json";
import { AccountRequestError, checkNameAvailability, profilePath, rememberedAccountHandle, rename, saveAvatar, saveAvatarPhoto, signIn, signOut, type AccountSession } from "../network/accountApi";
import HomeLogo from "./HomeLogo";
import PlayerAvatar from "./PlayerAvatar";
import { generateAvatarStyle, prepareAvatarPhoto } from "./playerAvatarConfig";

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
  entry, onGuest, registrationPath }: Props) {
  const [creating, setCreating] = useState(startRegistration);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [registration, setRegistration] = useState(emptyRegistration);
  const [registrationAvatar, setRegistrationAvatar] = useState(() => generateAvatarStyle("inscription"));
  const [submitted, setSubmitted] = useState(false);
  const [handleError, setHandleError] = useState("");
  const registrationCheck = registrationErrors(registration.handle, registration.passwordLength);
  const pseudoError = handleError || (submitted ? registrationCheck.handle : "");
  const passwordError = submitted ? registrationCheck.password : "";
  const [pseudo, setPseudo] = useState<string>();
  const [availability, setAvailability] = useState<{ name: string; available: boolean }>();
  const [photo, setPhoto] = useState<File>();
  const name = pseudo ?? account?.name ?? "";
  const normalizedName = name.charAt(0).toUpperCase() + name.slice(1);
  const candidate = account && normalizedName !== account.name &&
    validLength(name.length, handleRules) && namePattern.test(name) ? normalizedName : "";
  const canRename = !!candidate && availability?.name === candidate && availability.available;
  const signingIn = !account && !creating;

  useEffect(() => {
    if (!candidate) return;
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
  }, [candidate, name]);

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
    void run(() => signIn(handle, password, creating, registrationAvatar),
      () => { if (!forStats && !forRewards && !/^\/(parties|bilans|mes-parties)(\/|$)/.test(location.pathname)) navigate("/"); });
  }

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
        <h1><UserRound aria-hidden="true" /> {account ? "Mon compte" : creating ? "Créer un compte" : "Connexion"}</h1>
        {forStats && <p>Connecte-toi pour retrouver tes statistiques personnelles.</p>}
        {forRewards && <p>Connecte-toi pour retrouver tes récompenses.</p>}
        {account && <section className="account-avatar-form" aria-label="Icône du profil">
          <PlayerAvatar id={account.id} name={account.name} style={account.avatarStyle} photoId={account.avatarPhotoId} />
          <button type="button" disabled={busy} onClick={() =>
            void run(() => saveAvatar(generateAvatarStyle(account.id, account.avatarStyle)), () => {
              setPhoto(undefined);
              setNotice("Icône enregistrée.");
            })}>
            Générer une icône
          </button>
        </section>}
        {account && <section className="account-photo-form">
          <p id="photo-format">La photo publique est recadrée en cercle et réduite à 128 × 128 px.</p>
          <div className="archive-actions">
            <label className="account-photo-picker">
              <span>Choisir une photo</span>
              <input name="photo" type="file" accept="image/*" disabled={busy} aria-label="Photo de profil"
                aria-describedby="photo-format" onChange={(event) => {
                  if (event.currentTarget.files?.[0]) setPhoto(event.currentTarget.files[0]);
                  event.currentTarget.value = "";
                }} />
            </label>
            {photo && <button type="button" disabled={busy} onClick={() =>
              void run(async () => saveAvatarPhoto(await prepareAvatarPhoto(photo)), () => {
                setPhoto(undefined);
                setNotice("Photo enregistrée.");
              })}>Enregistrer la photo</button>}
            {account.avatarPhotoId && <button type="button" disabled={busy}
              onClick={() => void run(() => saveAvatarPhoto(null), () => setNotice("Photo retirée."))}>Retirer la photo</button>}
          </div>
          {photo && <p className="account-photo-name">{photo.name}</p>}
        </section>}
        <form onSubmit={submit} noValidate={!account && creating} key={account?.id ?? String(creating)}>
          {account ? <>
            <p>Identifiant de connexion <strong>{account.handle}</strong></p>
            <label htmlFor="account-pseudo">Pseudo</label>
            <div className="account-pseudo-row">
              <input id="account-pseudo" name="name" required pattern={handleRules.pattern} value={name} autoCapitalize="off"
                aria-describedby="pseudo-format" onChange={(event) => {
                  setPseudo(event.target.value);
                  setAvailability(undefined);
                  setNotice("");
                }} />
              <button className="archive-primary" type="submit" disabled={busy || !canRename}>Changer</button>
            </div>
          </> : creating ? <>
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
            <div className="archive-actions registration-avatar" aria-label="Icône du nouveau compte">
              <PlayerAvatar id="inscription" name={registration.handle} style={registrationAvatar} mini />
              <button type="button" disabled={busy} onClick={() =>
                setRegistrationAvatar((previous) => generateAvatarStyle("inscription", previous))}>Changer d’icône</button>
            </div>
          </> : <>
            <input name="handle" aria-label="Identifiant" placeholder="Identifiant" required pattern={handleRules.pattern}
              minLength={handleRules.minLength} maxLength={handleRules.maxLength} autoComplete="username" autoCapitalize="off"
              defaultValue={rememberedAccountHandle()} />
            <input name="password" aria-label="Mot de passe" placeholder="Mot de passe" type="password" required
              minLength={passwordRules.minLength} maxLength={passwordRules.maxLength} autoComplete="current-password" />
          </>}
          {account && <p id="pseudo-format">
            {candidate && availability?.name === candidate && !availability.available
              ? "Ce pseudo est déjà utilisé." : `${handleRules.minLength} à ${handleRules.maxLength} lettres ou chiffres, avec une lettre au début.`}
          </p>}
          {notice && <p role="status">{notice}</p>}
          {error && <p className="archive-error" role="alert">{error}</p>}
          {!account && <button className="archive-primary" type="submit" disabled={busy}>
            {creating ? (busy ? "Création en cours…" : "Créer mon compte") : "Se connecter"}
          </button>}
        </form>
        {account ? <div className="archive-actions">
          <a href={profilePath(account.id)} onClick={(event) => { event.preventDefault(); navigate(profilePath(account.id)); }}>Mon profil public</a>
          <button className="account-danger" type="button" disabled={busy}
            onClick={() => void run(signOut, () => navigate("/"))}>Se déconnecter</button>
        </div> : <div className="account-access-actions">
          <button type="button" disabled={busy} onClick={switchAccountForm}>
            {creating ? "J’ai déjà un compte" : "S’inscrire"}
          </button>
          {signingIn && onGuest && <button type="button" disabled={busy} onClick={onGuest}>Jouer en invité</button>}
        </div>}
      </section>
    </main>
  );
}
