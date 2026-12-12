import { useEffect, useId, useRef, useState } from "react";
import { Check, Crown, Search, UserRound, WifiOff, X } from "lucide-react";
import type { Hub, HubOptions } from "../../../shared/hubTypes";
import { VARIANT_LABELS } from "../game/variants";
import EndThresholdSetting from "./EndThresholdSetting";
import HubOptionTiles from "./HubOptionTiles";
import LobbyChat from "./LobbyChat";
import PlayerAvatar from "./PlayerAvatar";
import { hubPlayerName, usePersonalTheme } from "../config/personalTheme";
import RatingBadge from "./RatingBadge";
import { TournamentMedal } from "./TournamentTiles";
import FriendsPanel from "./FriendsPanel";
import type { useFriends } from "../network/useFriends";
import { useLobbyLayout } from "./useLobbyLayout";
import "./HubLobby.css";

type Props = {
  hub: Hub;
  connected: boolean;
  awaitingPeers: boolean;
  usingRelay: boolean;
  isHost: boolean;
  canStart: boolean;
  navigate: (path: string) => void;
  friendDirectory?: ReturnType<typeof useFriends>;
  onStart: () => void;
  onAddBot: () => void;
  onLeave: () => void;
  onUpdate: (variants: Hub["variants"], endThreshold: Hub["endThreshold"], options?: HubOptions) => void;
  onCycleBotDifficulty: () => void;
  onRemove: (playerId: string) => void;
  onDecision: (requestId: string, accept: boolean) => void;
};

const variantKeys = Object.keys(VARIANT_LABELS) as (keyof Hub["variants"])[];

function PlayerConnectionNotice() {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);
  return <p role="status">{delayed
    ? "La connexion entre les joueurs prend du temps. Garde les onglets de jeu ouverts."
    : "Connexion aux joueurs en cours…"}</p>;
}

function AdmissionQueue({ requests, connected, onDecision }: {
  requests: NonNullable<Hub["joinRequests"]>;
  connected: boolean;
  onDecision?: Props["onDecision"];
}) {
  const [search, setSearch] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const query = search.trim().toLocaleLowerCase("fr");
  const matches = requests.filter(({ pseudo }) => pseudo.toLocaleLowerCase("fr").includes(query));

  return (
    <section className="lobby-admission" aria-label="File d’attente">
      <div className="admission-heading">
        <h2>Demandes ({requests.length})</h2>
        {(requests.length > 10 || search) && <div className="admission-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Rechercher un pseudo" placeholder="Rechercher un pseudo"
            autoComplete="off" value={search} onChange={(event) => {
              setSearch(event.target.value);
              if (list.current) list.current.scrollTop = 0;
            }} />
        </div>}
      </div>
      {matches.length ? <ul className="admission-queue" ref={list} aria-label="Demandes d’admission" tabIndex={0}>
        {matches.map(({ id, pseudo }) => <li key={id}>
          <strong title={pseudo}>{pseudo}</strong>
          {onDecision && <>
            <button className="admission-accept" type="button" disabled={!connected} aria-label={`Accepter ${pseudo}`}
              title={`Accepter ${pseudo}`} onClick={() => onDecision(id, true)}><Check size={16} aria-hidden="true" /></button>
            <button className="admission-reject" type="button" disabled={!connected} aria-label={`Refuser ${pseudo}`}
              title={`Refuser ${pseudo}`} onClick={() => onDecision(id, false)}><X size={16} aria-hidden="true" /></button>
          </>}
        </li>)}
      </ul> : <p className="admission-empty">{requests.length ? "Aucun pseudo trouvé." : "Aucune demande en attente"}</p>}
    </section>
  );
}

export default function HubLobby({ hub, connected, awaitingPeers, usingRelay, isHost, canStart, navigate, friendDirectory,
  onStart, onAddBot, onLeave, onUpdate, onCycleBotDifficulty, onRemove, onDecision }: Props) {
  const theme = usePersonalTheme();
  const playerActionsTitle = useId();
  const optionsId = useId();
  const playerActions = useRef<HTMLDialogElement>(null);
  const [selectedPlayerId, setSelectedPlayerId] = useState<string>();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const layout = useLobbyLayout();
  const selectedPlayer = isHost
    ? hub.players.find((player) => player.id === selectedPlayerId && !player.isHost)
    : undefined;
  const hostHasAccount = !!hub.players.find((player) => player.isHost)?.accountId;
  const settingsDisabled = !isHost || !connected;

  useEffect(() => {
    const dialog = playerActions.current;
    if (selectedPlayer && dialog && !dialog.open) dialog.showModal();
    if (!selectedPlayer && dialog?.open) dialog.close();
  }, [selectedPlayer]);

  useEffect(() => {
    const closePlayerActions = () => playerActions.current?.close();
    window.addEventListener("ficodutch:back", closePlayerActions);
    return () => window.removeEventListener("ficodutch:back", closePlayerActions);
  }, []);

  return <div className="lobby-layout" ref={layout}>
    <section className="home-panel lobby-panel" aria-labelledby="lobby-title">
      <header className="lobby-heading">
        <h1 id="lobby-title">{hub.name}</h1>
        <button type="button" className="lobby-ranking-mode" disabled={!isHost || !connected || hub.gameStarted}
          aria-pressed={!!hub.isUnranked} aria-label={hub.isUnranked ? "Mode de classement : Non classé" : "Mode de classement : Classé"}
          onClick={() => onUpdate(hub.variants, hub.endThreshold, { isUnranked: !hub.isUnranked })}>
          {hub.isUnranked ? "Non classé" : "Classé"}
        </button>
      </header>
      <fieldset className="hub-settings" aria-label="Paramètres de la partie">
        <EndThresholdSetting value={hub.endThreshold} disabled={settingsDisabled}
          onChange={(endThreshold) => onUpdate(hub.variants, endThreshold)} />
        <div className="variant-grid lobby-choice-row">
          <div className="variant-grid" role="group" aria-label="Variantes" hidden={optionsOpen}>
            {variantKeys.map((key) => (
              <button key={key} type="button" aria-pressed={hub.variants[key]} disabled={settingsDisabled}
                onClick={() => onUpdate({ ...hub.variants, [key]: !hub.variants[key] }, hub.endThreshold)}>
                {VARIANT_LABELS[key]}
              </button>
            ))}
          </div>
          <HubOptionTiles id={optionsId} hidden={!optionsOpen} disabled={settingsDisabled}
            options={hub} hostHasAccount={hostHasAccount} label="Options du Hub"
            onToggle={(option) => {
              if (option === "botDifficulty") onCycleBotDifficulty();
              else onUpdate(hub.variants, hub.endThreshold, { [option]: !hub[option] });
            }} />
          <button type="button" className="result-options-toggle" aria-expanded={optionsOpen} aria-controls={optionsId}
            onClick={() => setOptionsOpen((open) => !open)}>Options</button>
        </div>
      </fieldset>
      <div className="lobby-body">
        <div className="lobby-roster">
          <ul className="lobby-players" aria-label="Joueurs présents">
            {hub.players.map((player) => {
              const name = hubPlayerName(theme, player);
              const status = player.isBot ? "Bot" : player.connected ? "Connecté" : "Déconnecté";
              return (
                <li key={player.id}>
                  <span className="lobby-player-avatar" role="img"
                    aria-label={status} title={status}>
                    {!player.connected ? <WifiOff className="lobby-disconnected" size={22} aria-hidden="true" />
                      : player.accountId || player.isBot || player.initials
                      ? <PlayerAvatar id={player.accountId ?? player.id} name={player.canonicalName ?? player.pseudo}
                        style={player.avatarStyle} photoId={player.avatarPhotoId} initials={player.initials} isBot={player.isBot} mini />
                      : <UserRound className="lobby-guest-icon" size={22} aria-hidden="true" />}
                  </span>
                  {isHost && !player.isHost
                    ? <button className="lobby-player-name" type="button" title={name}
                      aria-haspopup="dialog" disabled={!connected}
                      onClick={() => setSelectedPlayerId(player.id)}>{name}</button>
                    : <strong title={name}>{name}</strong>}
                  <TournamentMedal accountId={player.accountId} />
                  {player.isHost && <Crown className="player-host" size={14} role="img" aria-label="Hôte"><title>Hôte</title></Crown>}
                  {player.connected && player.rating !== undefined && <RatingBadge className="lobby-rn" rating={player.rating} ratingAt={player.ratingAt} />}
                </li>
              );
            })}
          </ul>
        </div>
        {hub.isPrivate && <AdmissionQueue requests={hub.joinRequests ?? []} connected={connected}
          onDecision={isHost ? onDecision : undefined} />}
        <LobbyChat key={hub.id} hubId={hub.id} connected={connected} players={hub.players} followLatestOnResize />
      </div>
      <footer className="lobby-footer">
        {awaitingPeers && <PlayerConnectionNotice />}
        {!awaitingPeers && usingRelay && <p role="status">Le relais chiffré est actif.</p>}
        {!isHost && <p className="lobby-waiting" role="status">En attente du lancement</p>}
        <div className="lobby-actions">
          {isHost && <button type="button" onClick={onAddBot} disabled={!connected || hub.players.length >= hub.maxPlayers}>
            Ajouter un bot
          </button>}
          <button type="button" className="lobby-leave" onClick={onLeave}>{isHost ? "Annuler" : "Quitter le hub"}</button>
          {isHost && <button type="button" className="start-game-button" disabled={!canStart} onClick={onStart}>
            Lancer la partie
          </button>}
        </div>
      </footer>
      {isHost && <dialog className="hub-management lobby-player-actions" ref={playerActions} aria-labelledby={playerActionsTitle}
        onClose={() => setSelectedPlayerId(undefined)}>
        <h2 id={playerActionsTitle}>{selectedPlayer && hubPlayerName(theme, selectedPlayer)}</h2>
        <div className="hub-management-actions">
          <button type="button" autoFocus onClick={() => playerActions.current?.close()}>Annuler</button>
          <button type="button" className="hub-danger" disabled={!connected || !selectedPlayer} onClick={() => {
            if (!selectedPlayer) return;
            playerActions.current?.close();
            onRemove(selectedPlayer.id);
          }}>Éjecter du Hub</button>
        </div>
      </dialog>}
    </section>
    {isHost && friendDirectory && <FriendsPanel directory={friendDirectory} navigate={navigate} connected={connected} hub={hub} />}
  </div>;
}
