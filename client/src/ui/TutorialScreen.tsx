import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Lightbulb, Play, RotateCcw } from "lucide-react";
import type { HubPlayer } from "../../../shared/hubTypes";
import { DEFAULT_BOT_DIFFICULTY } from "../../../shared/botDifficulty";
import { GAME_CONFIG } from "../config/gameConfig";
import { tutorialPath } from "../config/tutorialRoutes";
import { createRound } from "../game/createRound";
import { getRoundResultView } from "../game/hands";
import { getMemorizedCards, memorizationLimit, memorizeCard, setMemorizationReady } from "../game/memorization";
import { beginPlay, getCardMotionView, getTurnView, playTurn, SWAP_SETTLE_MS, type TurnAction } from "../game/turn";
import { allTutorialDrills, chapterByDrill, isExpectedAction, learnerId, practicePlayers, setupDrill, tickDrill, tutorialChapters, tutorialGroups, type Prompt, type TutorialGesture } from "../game/tutorial";
import type { UpdateHostRound } from "../game/useRoundTurn";
import { DEFAULT_VARIANTS, type GameVariants } from "../game/variants";
import GameTable from "./GameTable";
import { BotDifficultyBadge } from "./BotDifficultyBadge";
import { CardBackMark } from "./PlayingCard";
import RoundScreen from "./RoundScreen";
import { TurnPanel, TurnPiles } from "./TurnControls";
import { useCardFeedback, type PlayGameSound } from "./useCardFeedback";
import TutorialGestureDemo from "./TutorialGestureDemo";
import { flyCard, flyToDiscard } from "./cardAnimations";
import "./Tutorial.css";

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
  dealingUntil?: number;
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
const variantKeys = Object.keys(DEFAULT_VARIANTS) as (keyof GameVariants)[];
const scoreReviewMs = 5_500;
type DemoPhase = "gesture" | "settling" | "ready";

function startDrill(drill: number, recaps: Run["recaps"] = []): Run {
  const exercise = allTutorialDrills[drill];
  const entered = performance.now();
  return {
    drill, step: 0, state: setupDrill(exercise), clock: 0, entered, visible: [], recaps,
    dealingUntil: exercise.memory ? entered + GAME_CONFIG.round.dealingMs : undefined,
  };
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

function demoTurnAction(run: Run, prompt: Prompt): TurnAction | undefined {
  const { action } = prompt;
  const target = prompt.demoTarget ?? prompt.target;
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

function animateTutorialAction(root: HTMLElement | null, action: TurnAction, dragged: boolean) {
  if (action.kind !== "replace" && (action.kind !== "discard" || dragged)) return;
  const drawn = root?.querySelector(".position-bottom .drawn-card");
  const discard = root?.querySelector(".discard-slot");
  if (!drawn || !discard) return;
  if (action.kind === "discard") {
    flyToDiscard(drawn.getBoundingClientRect(), discard, "discard", drawn.querySelector(".card-face"));
    return;
  }
  const replaced = root?.querySelector(`.position-bottom [data-card-position="${action.position}"]`);
  if (!replaced) return;
  const slot = replaced.getBoundingClientRect();
  flyToDiscard(slot, discard, "discard");
  if (!dragged) flyCard(drawn.getBoundingClientRect(), slot, "discard");
}

function TutorialMenu({ navigate, completed, unknown }: Pick<Props, "navigate" | "completed"> & { unknown?: boolean }) {
  return <main className="archive-screen tutorial-menu">
    <a className="archive-back" href="/" onClick={(event) => { event.preventDefault(); navigate("/"); }}>
      <ArrowLeft size={17} aria-hidden="true" /> Accueil
    </a>
    <h1>Didacticiel</h1>
    {unknown && <p role="status">Cet exercice n’est pas disponible.</p>}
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
      <button type="button" onClick={() => navigate(`${tutorialPath}/libre`)}>
        <strong>Partie libre contre les bots</strong>
        <span>Joue une manche d’entraînement contre deux bots. <BotDifficultyBadge difficulty={DEFAULT_BOT_DIFFICULTY} /></span>
      </button>
    </div>
  </main>;
}

function PracticeRound({ navigate, playSound, variants }: Pick<Props, "navigate" | "playSound"> & { variants: GameVariants }) {
  const newRound = () => createRound(practicePlayers, variants, null);
  const [round, setRound] = useState(newRound);
  const [session, setSession] = useState(1);
  const updateRound: UpdateHostRound = (_id, update) => setRound((state) => {
    const next = update(state, members);
    if (next === state) return state;
    if ((next.phase === "memorization" || (next.phase === "results" && state.phase !== "results")) && next.phaseDeadline !== null) {
      return { ...next, phaseDeadline: Infinity };
    }
    const turn = next.turn;
    return next.currentPlayerId === learnerId && turn && !turn.completed && !turn.finalReaction && !turn.power?.pendingSwap
      ? { ...next, turn: { ...turn, deadline: Infinity } } : next;
  });
  return <div className="tutorial-practice"><RoundScreen key={session} hubId="entrainement-local" playerId={learnerId} hostId={learnerId}
    deadline={Infinity} hostRound={round} peers={localPeers} members={members} updateHostRound={updateRound} botDifficulty={DEFAULT_BOT_DIFFICULTY}
    roundRating={undefined} gameFinished={!!round.result?.gameWinnerIds.length}
    connected clockVersion={0} pause={null} restarting={false} playSound={playSound} practice
    settings={<button className="tutorial-exit" type="button" onClick={() => navigate(tutorialPath)}>Quitter l’entraînement</button>}
    onLeave={() => navigate(tutorialPath)} onRestart={() => {
      setRound(newRound());
      setSession((number) => number + 1);
    }} /></div>;
}

function GuidedRound({ firstDrill, navigate, playSound, onChapterComplete }: Pick<Props, "navigate" | "playSound" | "onChapterComplete"> & { firstDrill: number }) {
  const [run, setRun] = useState(() => startDrill(firstDrill));
  const [presenting, setPresenting] = useState(true);
  const [demoPhase, setDemoPhase] = useState<DemoPhase>("gesture");
  const [hint, setHint] = useState(false);
  const table = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);
  const playedDutch = useRef(false);
  const drill = allTutorialDrills[run.drill];
  const step = drill.steps[run.step];
  const chapter = chapterByDrill.get(drill)!;
  const exerciseDone = !presenting && !step;
  const chapterDone = exerciseDone && chapter.drills.at(-1) === drill;
  const hasNextExercise = run.drill < allTutorialDrills.length - 1;
  const hasResult = !!run.state.result;
  const showRecap = exerciseDone && (!hasNextExercise || hasResult);
  const view = getTurnView(run.state, learnerId, run.clock);
  const result = getRoundResultView(run.state);
  const announcementMs = view?.dutch?.announcementMs ?? 0;
  const announcement = announcementMs > 0;
  const feedback = useCardFeedback(view, attempt, 0, playSound);
  const canPlay = !!view && view.playerId === learnerId && !view.ending && !view.finalReaction && !announcement;
  const showGuide = hint && step?.kind === "prompt" && run.dealingUntil === undefined;
  const learner = view?.players.find(({ id }) => id === learnerId);
  const isMemory = run.state.phase === "memorization";
  const remembered = getMemorizedCards(run.state, learnerId);
  const memoryTarget = isMemory && step?.kind === "prompt" ? {
    playerId: learnerId, position: memoryPosition(run, step) ?? 0,
  } : undefined;
  const demoDuration = step?.kind === "prompt" &&
    (step.gesture === "drag" || step.gesture === "triple-tap" || step.action === "reaction") ? 2_100 : 1_500;
  const memorization = isMemory && run.dealingUntil === undefined ? {
    chosen: remembered.map(({ position }) => position),
    revealed: remembered.filter(({ position }) => run.visible.includes(position)),
    limit: memorizationLimit(run.state.variants.sixCards),
    toggle: changeMemory,
  } : undefined;

  useEffect(() => {
    if (chapterDone) onChapterComplete(chapter.id);
  }, [chapter.id, chapterDone, onChapterComplete]);

  useEffect(() => {
    if (!announcement || playedDutch.current) return;
    playedDutch.current = true;
    playSound("dutch");
  }, [announcement, playSound, attempt]);

  useEffect(() => {
    if (run.dealingUntil === undefined) return;
    const timer = window.setTimeout(() => {
      setRun((current) => ({ ...current, dealingUntil: undefined }));
    }, Math.max(0, run.dealingUntil - performance.now()));
    return () => window.clearTimeout(timer);
  }, [run.dealingUntil]);

  useEffect(() => {
    if (!presenting || !step || run.dealingUntil !== undefined || demoPhase === "ready") return;
    if (demoPhase === "settling") {
      const motion = run.state.cardMotion;
      const moveDelay = motion?.move.kind === "swap" && motion.at === run.clock ? SWAP_SETTLE_MS + 450 : 1_050;
      const delay = Math.max(announcementMs, moveDelay);
      const timer = window.setTimeout(() => setDemoPhase("ready"), delay);
      return () => window.clearTimeout(timer);
    }
    const delay = step.kind === "prompt" ? demoDuration : step.operation ? Math.round(step.delay * 1.35) : 0;
    const timer = window.setTimeout(() => {
      if (step.kind === "wait") {
        const clock = run.clock + step.delay;
        setRun({ ...run, clock, state: tickDrill(run.state, step, clock) });
      } else if (isMemory) {
        const position = memoryPosition(run, step);
        if (position !== undefined) {
          setRun({ ...playMemoryStep(run, drill, step, position), step: run.step });
          playSound("flip");
        }
      } else {
        const action = demoTurnAction(run, step);
        if (action) {
          const clock = run.clock + 1;
          const state = playTurn(run.state, learnerId, run.state.turn?.number, action, clock);
          if (state !== run.state) {
            animateTutorialAction(table.current, action, step.gesture === "drag");
            setRun({ ...run, state, clock });
          }
        }
      }
      setDemoPhase(step.kind === "wait" && !step.operation ? "ready" : "settling");
    }, delay);
    return () => window.clearTimeout(timer);
  }, [announcementMs, demoDuration, demoPhase, drill, isMemory, playSound, presenting, run, step]);

  useEffect(() => {
    if (presenting || step?.kind !== "wait") return;
    const timer = window.setTimeout(() => {
      const clock = run.clock + step.delay;
      const state = tickDrill(run.state, step, clock);
      const summary = state.result?.dutchAnnouncerId === learnerId
        ? state.result.dutchPenalty ? "Ton Dutch échoue. Tu prends 10 points de pénalité." : "Ton Dutch réussit. Ton score est le plus bas."
        : step.text;
      const recaps = run.step + 1 === drill.steps.length
        ? [...run.recaps, { title: drill.title, text: summary }] : run.recaps;
      setRun(nextStep({ ...run, recaps }, state, clock));
    }, Math.max(0, step.delay - (performance.now() - run.entered)));
    return () => window.clearTimeout(timer);
  }, [drill, presenting, run, step]);

  useEffect(() => {
    if (!exerciseDone || !hasNextExercise) return;
    const timer = window.setTimeout(() => {
      setPresenting(true);
      setDemoPhase("gesture");
      playedDutch.current = false;
      setAttempt((previous) => previous + 1);
      setRun(startDrill(run.drill + 1, run.recaps));
    }, hasResult ? scoreReviewMs : 0);
    return () => window.clearTimeout(timer);
  }, [exerciseDone, hasNextExercise, hasResult, run.drill, run.recaps]);

  function changeMemory(position: number) {
    if (presenting || run.dealingUntil !== undefined || step?.kind !== "prompt") return;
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
    if (gesture === "tap" && action.kind === "discard") animateTutorialAction(table.current, action, false);
    setHint(false);
    if (action.kind === "reaction") {
      const outcome = state.reaction.notice?.outcome;
      const notice = outcome === "played" ? "Ta carte rejoint la défausse."
        : outcome === "penalty" ? "Une carte de pénalité s’ajoute à ta main." : "Les rangs diffèrent. La pioche est vide.";
      const needsNextReaction = drill.steps[run.step + 1]?.kind === "prompt";
      setRun({ ...(needsNextReaction && outcome !== "played" ? { ...run, state, clock } : nextStep(run, state, clock)), notice });
    } else setRun(nextStep(run, state, clock));
  }

  function restart(presentation: boolean) {
    setHint(false);
    playedDutch.current = false;
    setAttempt((previous) => previous + 1);
    setDemoPhase("gesture");
    setPresenting(presentation);
    setRun(startDrill(run.drill, exerciseDone ? run.recaps.slice(0, -1) : run.recaps));
  }

  if (showRecap) {
    return <main className="archive-screen tutorial-menu">
      <h1>{hasNextExercise ? "Manche terminée" : "Exercices terminés"}</h1>
      <TutorialRecaps recaps={hasNextExercise ? run.recaps.slice(-1) : run.recaps} />
      {result && <section className="tutorial-score" aria-label="Résultat de la manche d’entraînement">
        <h2>Le score le plus bas gagne</h2>
        <ul>{result.players.map(({ id, pseudo, roundScore }) =>
          <li key={id}><strong>{pseudo}</strong> <span>{roundScore} points</span></li>)}</ul>
        <p>Si tu poses ta dernière carte, la manche se termine immédiatement. Si un autre joueur a aussi 0 point, tu prends 10 points de pénalité. À la fin de la partie, le plus petit total cumulé gagne.</p>
      </section>}
      {hasNextExercise ? <p role="status">L’exercice suivant va commencer.</p>
        : <p>Tu peux refaire un exercice ou essayer les gestes dans une partie libre.</p>}
      <div className="tutorial-end-actions">
        {!hasNextExercise && <button type="button" onClick={() => restart(true)}>Rejouer</button>}
        {!hasNextExercise && <button className="tutorial-primary" type="button" onClick={() => navigate(`${tutorialPath}/libre`)}>Jouer une partie libre</button>}
        <button type="button" onClick={() => navigate(tutorialPath)}>Choisir un exercice</button>
      </div>
    </main>;
  }

  const power = view?.power;
  const canTry = step?.kind === "prompt" && canPlay;
  const players = view?.players ?? run.state.players.map(({ id, pseudo, cards }) => ({ id, pseudo, cardCount: cards.length }));
  const reaction = view && learner && step?.kind === "prompt" && step.action === "reaction"
    ? { scope: `${run.drill}:${view.reaction.reference}:${learner.handVersion}`, keyboardShortcut: false as const, play: (position: number, gesture: TutorialGesture) => {
      const action = { kind: "reaction", position, reference: view.reaction.reference, handVersion: learner.handVersion } as const;
      act(action, gesture);
    } } : undefined;
  const controlsEnabled = canPlay && (presenting || canTry || !!power);
  const guideTarget = showGuide ? step.target ?? power?.lookTarget ?? memoryTarget : undefined;
  const gestureTarget = step?.kind === "prompt" && step.action === "power-hide" ? power?.lookTarget : memoryTarget;
  const lastDemoStep = run.step === drill.steps.length - 1;
  const listedInstructions = Array.isArray(chapter.introduction);
  const introduction = presenting && run.step === 0 && chapter.drills[0] === drill ? chapter.introduction : undefined;
  const instruction = run.dealingUntil !== undefined ? "Les cartes sont distribuées face cachée." : step?.text ?? drill.steps.at(-1)?.text;

  return <main className="game-screen table-screen tutorial-game" ref={table} data-hint={showGuide ? step.hint : undefined}>
    <section className="tutorial-coach" aria-label="Consigne du didacticiel">
      <header>
        <button type="button" aria-label="Choisir un exercice" title="Choisir un exercice" onClick={() => navigate(tutorialPath)}>
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <h1>{chapter.title}</h1>
        <button type="button" aria-label={presenting ? "Revoir la démonstration" : "Recommencer cet exercice"}
          title={presenting ? "Revoir la démonstration" : "Recommencer cet exercice"}
          onClick={() => restart(true)}><RotateCcw size={17} aria-hidden="true" /></button>
        {!presenting && <button type="button" aria-label="Indice" title="Indice" aria-pressed={hint} onClick={() => setHint(!hint)}
          disabled={step?.kind !== "prompt" || run.dealingUntil !== undefined}><Lightbulb size={18} aria-hidden="true" /></button>}
      </header>
      <strong>{drill.title}</strong>
      {typeof introduction === "string" && <p className="tutorial-introduction">{introduction}</p>}
      {listedInstructions ? <ul className="tutorial-instruction tutorial-instruction-list">
        {Array.isArray(introduction) && introduction.map((line) => <li key={line}>{line}</li>)}
        <li><p role="status">{instruction}</p></li>
      </ul> : <p className="tutorial-instruction" role="status">{instruction}</p>}
      {run.notice && <p className="tutorial-notice" role="status">{run.notice}</p>}
    </section>
    <GameTable key={`table-${attempt}`} localPlayerId={learnerId} players={players} members={memberById} memorization={memorization}
      dealingUntil={run.dealingUntil}
      activePlayerId={view?.playerId} playSound={playSound} guideTarget={guideTarget} reaction={reaction} inert={presenting}
      cardMotion={view?.cardMotion ?? (result ? getCardMotionView(run.state, run.clock) : undefined)} drawnCard={view?.drawnCard ?? undefined}
      opponentDrawingId={view?.hasDrawn && view.playerId !== learnerId ? view.playerId : undefined}
      protectedPlayerId={view?.dutch?.announcerId} exchangeTargets={power?.exchangeTargets}
      dutchControl={view?.canAnnounceDutch && !announcement && step?.kind === "prompt" ? {
        armed: view.dutchArmed, toggle: () => act({ kind: "dutch-intent", enabled: !view.dutchArmed }),
      } : undefined}
      onReplace={canTry && learner && view?.hasDrawn ? (position, gesture) =>
        act({ kind: "replace", position, handVersion: learner.handVersion }, gesture) : undefined}
      onDiscardDrawn={canTry && view?.hasDrawn ? () => act({ kind: "discard" }, "drag") : undefined}
      look={power?.lookTarget ? { target: power.lookTarget, remaining: view?.remainingMs ?? 0 } : undefined}
      power={power?.selection && controlsEnabled ? {
        kind: power.kind, selection: power.selection,
        chooseCard: (target) => {
          const hand = view?.players.find(({ id }) => id === target.playerId);
          if (hand) act({ kind: "power-card", target, handVersion: hand.handVersion });
        },
        choosePlayer: (id) => act({ kind: "power-player", playerId: id }, "keyboard"),
        hideCard: () => act({ kind: "power-hide" }),
      } : undefined}
      piles={view ? null : run.dealingUntil !== undefined ? (
        <section className="table-piles" aria-label="Distribution des cartes">
          <span className="pile-card deck-slot pile-backed deal-deck" data-stacked="true" aria-hidden="true"><CardBackMark /></span>
        </section>
      ) : undefined}
      controls={view ? <TurnPanel view={view} canPlay={controlsEnabled} act={act} remaining={view.remainingMs}
        displayName={(_id, name) => name} dutchAnnouncement={announcement ? "Toi" : undefined}
        piles={<TurnPiles view={view} canPlay={controlsEnabled} act={(action) => act(action, action.kind === "power-player" ? "drag" : "tap")}
          feedback={feedback} onGiftSlide={() => playSound("slide")} />} />
        : run.dealingUntil !== undefined ? null
        : <strong className="round-panel">{isMemory ? "Mémorisation" : result ? "Manche terminée" : "Début de la manche"}</strong>}
    />
    {presenting && <button className="tutorial-next" type="button"
      aria-label={lastDemoStep ? "Essayer" : "Action suivante"} title={lastDemoStep ? "Essayer" : "Action suivante"}
      disabled={demoPhase !== "ready"} onClick={() => {
        if (lastDemoStep) restart(false);
        else {
          setDemoPhase("gesture");
          setRun({ ...run, step: run.step + 1 });
        }
      }}>
      {lastDemoStep ? <Play size={20} aria-hidden="true" /> : <ArrowRight size={24} aria-hidden="true" />}
      {lastDemoStep && <span>Essayer</span>}
    </button>}
    {presenting && demoPhase === "gesture" && run.dealingUntil === undefined && step?.kind === "prompt" &&
      <TutorialGestureDemo key={`gesture-${run.step}`} table={table} step={step} gestureTarget={gestureTarget} duration={demoDuration} />}
  </main>;
}

function TutorialRecaps({ recaps }: { recaps: Run["recaps"] }) {
  if (!recaps.length) return null;
  return <section className="tutorial-recaps" aria-label="Récapitulatif des exercices">
    {recaps.map(({ title, text }) => <div key={title}><h2>{title}</h2><p>{text}</p></div>)}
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
  const firstDrill = section === "complet" ? 0 : chapter ? allTutorialDrills.indexOf(chapter.drills[0]) : -1;
  return firstDrill >= 0 ? <GuidedRound key={section} firstDrill={firstDrill} navigate={navigate} playSound={playSound}
    onChapterComplete={onChapterComplete} /> : <TutorialMenu navigate={navigate} completed={completed} unknown={!!section} />;
}
