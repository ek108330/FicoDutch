import { useEffect, useRef, useState } from "react";
import { ArrowLeft, BookOpen, Check, Lightbulb, Play, RotateCcw } from "lucide-react";
import type { HubPlayer } from "../../../shared/hubTypes";
import { createRound } from "../game/createRound";
import { getRoundResultView } from "../game/hands";
import { getMemorizedCards, memorizationLimit, memorizeCard, setMemorizationReady } from "../game/memorization";
import { beginPlay, getTurnView, playTurn, type TurnAction } from "../game/turn";
import { allTutorialDrills, chapterByDrill, isExpectedAction, learnerId, practicePlayers, setupDrill, tickDrill, tutorialChapters, tutorialGroups, type Prompt, type TutorialGesture } from "../game/tutorial";
import type { UpdateHostRound } from "../game/useRoundTurn";
import { DEFAULT_VARIANTS, VARIANT_LABELS, type GameVariants } from "../game/variants";
import GameTable from "./GameTable";
import RoundScreen from "./RoundScreen";
import { TurnPanel, TurnPiles } from "./TurnControls";
import { useCardFeedback, type PlayGameSound } from "./useCardFeedback";
import TutorialGestureDemo from "./TutorialGestureDemo";
import "./Tutorial.css";

export const tutorialPath = "/didacticiel";
type Props = { section?: string; navigate: (path: string) => void; playSound: PlayGameSound;
  completed: string[]; onChapterComplete: (id: string) => void };
type Drill = (typeof allTutorialDrills)[number];
type Run = {
  drill: number;
  step: number;
  state: ReturnType<typeof setupDrill>;
  clock: number;
  entered: number;
  visible: number[];
  notice?: string;
  recaps: { title: string; text: string }[];
};
const members: HubPlayer[] = practicePlayers.map((player) => ({
  ...player, connected: true, connectionVersion: 1, isHost: player.id === learnerId,
}));
const memberById = new Map(members.map((member) => [member.id, member]));
const localPeers = {
  hostConnected: false, connectedPeers: [], relayedPeers: [], send: () => false,
  subscribe: () => () => {},
};
const silent: PlayGameSound = () => {};
const variantKeys = Object.keys(VARIANT_LABELS) as (keyof GameVariants)[];

function startDrill(drills: Drill[], drill: number, recaps: Run["recaps"] = []): Run {
  return { drill, step: 0, state: setupDrill(drills[drill]), clock: 0, entered: performance.now(), visible: [], recaps };
}

function nextStep(current: Run, state: Run["state"], clock: number, visible = current.visible): Run {
  return { ...current, state, clock, visible, step: current.step + 1, entered: performance.now(), notice: undefined };
}

function memoryPosition(run: Run, step: Prompt) {
  const player = run.state.players[0];
  const chosen = player.memorizedPositions ?? [];
  if (step.action === "hide") return run.visible[0];
  if (step.action === "review") return chosen.find((index) => !run.visible.includes(index));
  return player.cards.findIndex((_, index) => !chosen.includes(index));
}

function playMemoryStep(run: Run, drill: Drill, step: Prompt, position: number) {
  const clock = run.clock + 1;
  const alreadyVisible = run.visible.includes(position);
  if (step.action === "hide" && alreadyVisible) {
    const visible = run.visible.filter((index) => index !== position);
    const state = !visible.length && drill.steps[run.step + 1]?.kind === "wait"
      ? beginPlay(setMemorizationReady(run.state, learnerId, true, clock, Infinity), clock) : run.state;
    return nextStep(run, state, clock, visible);
  }
  if (step.action === "review" && !alreadyVisible && run.state.players[0].memorizedPositions?.includes(position)) {
    return nextStep(run, run.state, clock, [...run.visible, position]);
  }
  if (step.action !== "memorize") return run;
  const state = memorizeCard(run.state, learnerId, position, clock, Infinity);
  return state === run.state ? run : nextStep(run, state, clock, [...run.visible, position]);
}

function demoTurnAction(run: Run, { action, target }: Prompt): TurnAction | undefined {
  const handVersion = run.state.players.find(({ id }) => id === (target?.playerId ?? learnerId))?.handVersion ?? 0;
  switch (action) {
    case "draw": return { kind: action, source: "deck" };
    case "dutch-intent": return { kind: action, enabled: true };
    case "replace": return { kind: action, position: target!.position, handVersion };
    case "reaction": return { kind: action, position: target!.position, handVersion, reference: run.state.reaction.reference };
    case "power-card": return { kind: action, target: target!, handVersion };
    case "power-player": return { kind: action, playerId: target!.playerId };
    case "discard":
    case "power-hide":
    case "power-pass":
    case "power-swap": return { kind: action };
    default: return undefined;
  }
}

function TutorialMenu({ navigate, completed, unknown }: Pick<Props, "navigate" | "completed"> & { unknown?: boolean }) {
  const [variants, setVariants] = useState(DEFAULT_VARIANTS);
  const activeVariants = variantKeys.filter((name) => variants[name]);
  const practicePath = `${tutorialPath}/libre${activeVariants.length ? `-${activeVariants.join("-")}` : ""}`;
  return <main className="archive-screen tutorial-menu">
    <a className="archive-back" href="/" onClick={(event) => { event.preventDefault(); navigate("/"); }}>
      <ArrowLeft size={17} aria-hidden="true" /> Accueil
    </a>
    <h1><BookOpen size={24} aria-hidden="true" /> Apprendre à jouer</h1>
    <p>Regarde les gestes, puis entraîne-toi avec Nora et Milo.</p>
    {unknown && <p role="status">Cet exercice n’est pas disponible.</p>}
    <button className="tutorial-primary" type="button" onClick={() => navigate(`${tutorialPath}/complet`)}>
      <Play size={17} aria-hidden="true" /> Parcours complet
    </button>
    {tutorialGroups.map(({ title, description, chapters }, index) => <section key={title} className="tutorial-group" aria-labelledby={`tutorial-group-${index}`}>
      <h2 id={`tutorial-group-${index}`}>{title}</h2>
      <p>{description}</p>
      <div className="tutorial-chapters">
        {chapters.map(({ id, title: name, description: summary }) => <button type="button" key={id}
          onClick={() => navigate(`${tutorialPath}/${id}`)}>
          <strong>{name}{completed.includes(id) && <Check className="tutorial-completed" size={16} role="img" aria-label="Chapitre terminé" />}</strong>
          <span>{summary}</span>
        </button>)}
      </div>
    </section>)}
    <div className="tutorial-chapters">
      <button type="button" onClick={() => navigate(practicePath)}>
        <strong>Partie libre contre les bots</strong>
        <span>Joue une vraie manche d’entraînement contre deux bots.</span>
      </button>
    </div>
    <details className="tutorial-practice-options">
      <summary>Variantes de l’entraînement</summary>
      <div>{variantKeys.map((name) => <label key={name}>
        <input type="checkbox" checked={variants[name]} onChange={(event) => setVariants({ ...variants, [name]: event.target.checked })} />
        {VARIANT_LABELS[name]}
      </label>)}</div>
    </details>
  </main>;
}

function PracticeRound({ navigate, playSound, variants }: Pick<Props, "navigate" | "playSound"> & { variants: GameVariants }) {
  const newRound = () => createRound(practicePlayers, variants, null);
  const [round, setRound] = useState(newRound);
  const [session, setSession] = useState(1);
  const updateRound: UpdateHostRound = (_id, update) => setRound((state) => {
    const next = update(state, members);
    if (next === state) return state;
    if ((next.phase === "memorization" || next.phase === "results") && next.phaseDeadline !== null) {
      return { ...next, phaseDeadline: Infinity };
    }
    const turn = next.turn;
    return next.currentPlayerId === learnerId && turn && !turn.completed && !turn.finalReaction && !turn.power?.pendingSwap
      ? { ...next, turn: { ...turn, deadline: Infinity } } : next;
  });
  return <div className="tutorial-practice"><RoundScreen key={session} hubId="entrainement-local" playerId={learnerId} hostId={learnerId}
    deadline={Infinity} hostRound={round} peers={localPeers} members={members} updateHostRound={updateRound}
    extraBotDiscardDelay={false} roundRating={undefined} gameFinished={!!round.result?.gameWinnerIds.length}
    connected clockVersion={0} pause={null} restarting={false} playSound={playSound} practice
    settings={<button className="tutorial-exit" type="button" onClick={() => navigate(tutorialPath)}>Quitter l’entraînement</button>}
    onLeave={() => navigate(tutorialPath)} onRestart={() => {
      setRound(newRound());
      setSession((number) => number + 1);
    }} /></div>;
}

function GuidedRound({ drills, navigate, playSound, onChapterComplete }: Pick<Props, "navigate" | "playSound" | "onChapterComplete"> & { drills: Drill[] }) {
  const [run, setRun] = useState(() => startDrill(drills, 0));
  const [presenting, setPresenting] = useState(true);
  const [hint, setHint] = useState(false);
  const [reading, setReading] = useState(false);
  const explanations = useRef<HTMLDialogElement>(null);
  const table = useRef<HTMLElement>(null);
  const playedDutch = useRef<number>(-1);
  const drill = drills[run.drill];
  const step = drill.steps[run.step];
  const chapter = chapterByDrill.get(drill)!;
  const chapterDone = !presenting && !step && chapter.drills.at(-1) === drill;
  const showRecap = !presenting && (chapterDone || !!run.state.result);
  const view = getTurnView(run.state, learnerId, run.clock);
  const result = getRoundResultView(run.state);
  const announcement = !!view?.dutch?.announcementMs;
  const feedback = useCardFeedback(view, run.drill * 2 + Number(!presenting), 0, presenting ? silent : playSound);
  const canPlay = !!view && view.playerId === learnerId && !view.ending && !view.finalReaction && !announcement;
  const showGuide = hint && step?.kind === "prompt";
  const learner = view?.players.find(({ id }) => id === learnerId);
  const isMemory = run.state.phase === "memorization";
  const remembered = getMemorizedCards(run.state, learnerId);
  const memoryTarget = isMemory && step?.kind === "prompt" ? {
    playerId: learnerId, position: memoryPosition(run, step) ?? 0,
  } : undefined;
  const demoDuration = step?.kind === "prompt" &&
    (step.gesture === "drag" || step.gesture === "triple-tap" || step.action === "reaction") ? 1350 : 900;
  const memorization = isMemory ? {
    chosen: remembered.map(({ position }) => position),
    revealed: remembered.filter(({ position }) => run.visible.includes(position)),
    limit: memorizationLimit(run.state.variants.sixCards),
    toggle: changeMemory,
  } : undefined;

  useEffect(() => {
    if (chapterDone) onChapterComplete(chapter.id);
  }, [chapter.id, chapterDone, onChapterComplete]);

  useEffect(() => {
    if (presenting || !announcement || playedDutch.current === run.drill) return;
    playedDutch.current = run.drill;
    playSound("dutch");
  }, [announcement, playSound, presenting, run.drill]);

  useEffect(() => {
    if (reading || !step || (step.kind === "prompt" && !presenting)) return;
    const delay = step.kind === "prompt" ? demoDuration : step.delay;
    const timer = window.setTimeout(() => {
      if (step.kind === "prompt") {
        const position = isMemory ? memoryPosition(run, step) : undefined;
        if (position !== undefined) {
          setRun(playMemoryStep(run, drill, step, position));
          return;
        }
        const action = demoTurnAction(run, step);
        const clock = run.clock + 1;
        if (action) setRun(nextStep(run, playTurn(run.state, learnerId, run.state.turn?.number, action, clock), clock));
        return;
      }
      const clock = run.clock + step.delay;
      const state = tickDrill(run.state, step, clock);
      const completed = run.step + 1 === drill.steps.length;
      const recaps = completed && !presenting ? [...run.recaps, { title: drill.title, text: step.text }] : run.recaps;
      if (completed && !presenting && !state.result && chapter.drills.at(-1) !== drill) {
        setPresenting(true);
        setRun(startDrill(drills, run.drill + 1, recaps));
      } else setRun(nextStep({ ...run, recaps }, state, clock));
    }, presenting ? delay : Math.max(0, delay - (performance.now() - run.entered)));
    return () => window.clearTimeout(timer);
  }, [chapter, demoDuration, drill, drills, isMemory, presenting, reading, run, step]);

  function changeMemory(position: number) {
    if (presenting || step?.kind !== "prompt") return;
    const next = playMemoryStep(run, drill, step, position);
    if (next === run) return;
    setRun(next);
    setHint(false);
    playSound("flip");
  }

  function act(action: TurnAction, gesture?: TutorialGesture) {
    if (presenting || step?.kind !== "prompt") return;
    if (!isExpectedAction(step, action, gesture)) {
      setRun({ ...run, notice: "Essaie le geste indiqué dans la consigne." });
      return;
    }
    const clock = run.clock + 1;
    const state = playTurn(run.state, learnerId, run.state.turn?.number, action, clock);
    if (state === run.state) return;
    setHint(false);
    setRun(nextStep(run, state, clock));
  }

  function restart(presentation: boolean, index = run.drill) {
    setHint(false);
    playedDutch.current = -1;
    setPresenting(presentation);
    setRun(startDrill(drills, index, index === run.drill && showRecap ? run.recaps.slice(0, -1) : run.recaps));
  }

  if (showRecap) {
    const complete = run.drill + 1 === drills.length;
    return <main className="archive-screen tutorial-menu">
      <h1>{complete ? "Exercices terminés" : "Manche terminée"}</h1>
      <TutorialRecaps recaps={run.recaps} />
      {result && <section className="tutorial-score" aria-label="Résultat de la manche d’entraînement">
        <h2>Le score le plus bas gagne</h2>
        <ul>{result.players.map(({ id, pseudo, roundScore }) =>
          <li key={id}><strong>{pseudo}</strong> <span>{roundScore} points</span></li>)}</ul>
        <p>Si tu poses ta dernière carte, la manche se termine immédiatement. Si un autre joueur a aussi 0 point, tu prends 10 points de pénalité. À la fin de la partie, le plus petit total cumulé gagne.</p>
      </section>}
      {complete ? <p>Tu peux refaire un exercice ou essayer les gestes dans une partie libre.</p> : null}
      <div className="tutorial-end-actions">
        {!complete && <button className="tutorial-primary" type="button" onClick={() => restart(true, run.drill + 1)}>Continuer</button>}
        <button type="button" onClick={() => restart(true)}>Rejouer</button>
        <button className="tutorial-primary" type="button" onClick={() => navigate(`${tutorialPath}/libre`)}>Jouer une partie libre</button>
        <button type="button" onClick={() => navigate(tutorialPath)}>Choisir un exercice</button>
      </div>
    </main>;
  }

  const power = view?.power;
  const canTry = step?.kind === "prompt" && canPlay;
  const players = view?.players ?? run.state.players.map(({ id, pseudo, cards }) => ({ id, pseudo, cardCount: cards.length }));
  const reaction = view && learner && step?.kind === "prompt" && step.action === "reaction"
    ? { scope: `${run.drill}:${view.reaction.reference}:${learner.handVersion}`, play: (position: number, gesture: TutorialGesture) => {
      const action = { kind: "reaction", position, reference: view.reaction.reference, handVersion: learner.handVersion } as const;
      act(action, gesture);
    } } : undefined;
  const control = view ? { view, canPlay: canTry, act } : null;
  const guideTarget = showGuide ? step.target ?? memoryTarget : undefined;

  return <main className="game-screen table-screen tutorial-game" ref={table} data-hint={showGuide ? step.hint : undefined}>
    <section className="tutorial-coach" aria-label="Consigne du didacticiel">
      <header>
        <button type="button" aria-label="Choisir un exercice" title="Choisir un exercice" onClick={() => navigate(tutorialPath)}>
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <h1>{chapter.title} <small>· {chapter.drills.indexOf(drill) + 1}/{chapter.drills.length}</small></h1>
        <button type="button" aria-label="Relire les explications" title="Relire les explications"
          disabled={presenting} onClick={() => { explanations.current?.showModal(); setReading(true); }}><BookOpen size={17} aria-hidden="true" /></button>
        <button type="button" aria-label={presenting ? "Revoir la démonstration" : "Recommencer cet exercice"}
          title={presenting ? "Revoir la démonstration" : "Recommencer cet exercice"}
          onClick={() => restart(true)}><RotateCcw size={17} aria-hidden="true" /></button>
        <button type="button" aria-label="Indice" title="Indice" aria-pressed={hint} onClick={() => setHint(!hint)}
          disabled={presenting || step?.kind !== "prompt"}><Lightbulb size={18} aria-hidden="true" /></button>
      </header>
      <strong>{drill.title}</strong>
      {presenting && <div className="tutorial-intro">
        <button className="tutorial-read" type="button" onClick={() => { explanations.current?.showModal(); setReading(true); }}>Présentation du chapitre</button>
        <button className="tutorial-try" type="button" onClick={() => restart(false)}><Play size={13} aria-hidden="true" /> Essayer</button>
      </div>}
      <p className="tutorial-instruction" role={presenting ? undefined : "status"}>{step?.text ?? drill.steps.at(-1)?.text}{run.notice && <span className="tutorial-notice">{run.notice}</span>}</p>
    </section>
    <dialog ref={explanations} className="hub-management tutorial-explanations" aria-labelledby="tutorial-explanations-title"
      onClose={() => setReading(false)}>
      <h2 id="tutorial-explanations-title">Explications du didacticiel</h2>
      <p>{chapter.introduction}</p>
      {drill.steps[0] !== step && <p>{drill.steps[0].text}</p>}
      <p>{step?.text}</p>
      <TutorialRecaps recaps={run.recaps} />
      <form method="dialog"><button type="submit">{presenting ? "Revenir à la démonstration" : "Reprendre l’exercice"}</button></form>
    </dialog>
    <GameTable key={`${run.drill}:${presenting}`} localPlayerId={learnerId} players={players} members={memberById} memorization={memorization}
      activePlayerId={view?.playerId} playSound={presenting ? silent : playSound} guideTarget={guideTarget} reaction={reaction} inert={presenting}
      cardMotion={view?.cardMotion} drawnCard={view?.drawnCard ?? undefined}
      opponentDrawingId={view?.hasDrawn && view.playerId !== learnerId ? view.playerId : undefined}
      protectedPlayerId={view?.dutch?.announcerId} exchangeTargets={power?.exchangeTargets}
      dutchControl={view?.canAnnounceDutch && !announcement && step?.kind === "prompt" ? {
        armed: view.dutchArmed, toggle: () => act({ kind: "dutch-intent", enabled: !view.dutchArmed }),
      } : undefined}
      onReplace={canTry && learner && view?.hasDrawn ? (position, gesture) =>
        act({ kind: "replace", position, handVersion: learner.handVersion }, gesture) : undefined}
      onDiscardDrawn={canTry && view?.hasDrawn ? () => act({ kind: "discard" }, "drag") : undefined}
      look={power?.lookTarget ? { target: power.lookTarget, remaining: view?.remainingMs ?? 0 } : undefined}
      power={power?.selection && canTry ? {
        kind: power.kind, selection: power.selection,
        chooseCard: (target) => {
          const hand = view?.players.find(({ id }) => id === target.playerId);
          if (hand) act({ kind: "power-card", target, handVersion: hand.handVersion });
        },
        choosePlayer: (id) => act({ kind: "power-player", playerId: id }, "keyboard"),
        hideCard: () => act({ kind: "power-hide" }),
      } : undefined}
      piles={control ? null : undefined}
      controls={control ? <TurnPanel {...control} remaining={view?.remainingMs ?? 0}
        displayName={(_id, name) => name} dutchAnnouncement={announcement ? "Toi" : undefined}
        piles={<TurnPiles {...control} act={(action) => act(action, action.kind === "power-player" ? "drag" : "tap")}
          feedback={feedback} onGiftSlide={() => playSound("slide")} />} />
        : <strong className="round-panel">Mémorisation</strong>}
    />
    {presenting && !reading && step?.kind === "prompt" &&
      <TutorialGestureDemo key={`${run.drill}:${run.step}`} table={table} step={step} memoryTarget={memoryTarget} duration={demoDuration} />}
  </main>;
}

function TutorialRecaps({ recaps }: { recaps: Run["recaps"] }) {
  if (!recaps.length) return null;
  const latest = recaps.at(-1)!;
  return <section className="tutorial-recaps" aria-label="Récapitulatif des exercices">
    <h2>{latest.title}</h2>
    <p>{latest.text}</p>
    {recaps.length > 1 && <details>
      <summary>Relire les exercices précédents</summary>
      {recaps.slice(0, -1).map(({ title, text }, index) => <p key={`${index}:${title}`}><strong>{title}. </strong>{text}</p>)}
    </details>}
  </section>;
}

export default function TutorialScreen({ section, navigate, playSound, completed, onChapterComplete }: Props) {
  if (section === "libre" || section?.startsWith("libre-")) {
    const enabled = section.split("-").slice(1);
    const variants = { ...DEFAULT_VARIANTS };
    for (const name of variantKeys) variants[name] = enabled.includes(name);
    return <PracticeRound navigate={navigate} playSound={playSound} variants={variants} />;
  }
  const chapter = tutorialChapters.find(({ id }) => id === (section === "variantes" ? "plus-minus-one" : section));
  const drills = section === "complet" ? allTutorialDrills : chapter?.drills;
  return drills ? <GuidedRound key={section} drills={drills} navigate={navigate} playSound={playSound}
    onChapterComplete={onChapterComplete} /> : <TutorialMenu navigate={navigate} completed={completed} unknown={!!section} />;
}
