import type { Card, CardRank, Suit } from "./cards.ts";
import { createRound } from "./createRound.ts";
import type { CardTarget, GameState } from "./gameTypes.ts";
import { beginPlay, DUTCH_GRACE_MS, expireTurn, playTurn, type TurnAction } from "./turn.ts";
import { DEFAULT_VARIANTS, type GameVariants } from "./variants.ts";
import { tutorialChaptersByName as chapterId } from "../config/tutorialRoutes.ts";

export const learnerId = "apprenti";
const nora = "nora";
const milo = "milo";
export const practicePlayers = [
  { id: learnerId, pseudo: "Toi", totalScore: 0 },
  { id: nora, pseudo: "Nora", totalScore: 0, isBot: true },
  { id: milo, pseudo: "Milo", totalScore: 0, isBot: true },
] satisfies Parameters<typeof createRound>[0];

export type TutorialGesture = "tap" | "drag" | "triple-tap" | "keyboard";
export type Prompt = {
  kind: "prompt";
  text: string;
  action: TurnAction["kind"] | "memorize" | "hide" | "review";
  hint?: "draw" | "drawn" | "discard" | "discard-drag" | "dutch" | "swap" | "pass" | "gift";
  target?: CardTarget;
  demoTarget?: CardTarget;
  gesture?: TutorialGesture;
};
type Automatic = {
  kind: "wait";
  text: string;
  delay: number;
  operation?: "draw" | "discard" | "expire";
};
type Step = Prompt | Automatic;
type Drill = {
  title: string;
  steps: Step[];
  deck?: CardRank[];
  hand?: CardRank[];
  noraHand?: CardRank[];
  botFirst?: true;
  variants?: Partial<GameVariants>;
  memory?: true;
};
type Chapter = { id: string; title: string; description: string; introduction: string | string[]; drills: Drill[] };

const own = (position: number): CardTarget => ({ playerId: learnerId, position });
const noraCard: CardTarget = { playerId: nora, position: 0 };
const prompt = (text: string, action: Prompt["action"], options: Omit<Prompt, "kind" | "text" | "action"> = {}): Prompt =>
  ({ kind: "prompt", text, action, ...options });
const wait = (text: string, delay: number, operation?: Automatic["operation"]): Automatic =>
  ({ kind: "wait", text, delay, operation });
const draw = (text = "Touche la pioche. La carte apparaît face visible à côté de ta main."): Prompt => prompt(text, "draw", { hint: "draw" });
const discard = (text: string, gesture?: TutorialGesture) => prompt(text, "discard", {
  hint: gesture === "drag" ? "discard-drag" : "discard", gesture,
});
const select = (text: string, demoTarget: CardTarget) => prompt(text, "power-card", { demoTarget });
const finish = (text: string, delay = 800) => wait(text, Math.max(delay, Math.min(3_500, 550 + text.split(/\s+/).length * 130)));
const introducePower = (rank: string): Step[] => [
  draw(`Pioche ${rank}. La carte apparaît à côté de ta main.`),
  discard(`Défausse ${rank} pendant ton tour pour activer son pouvoir.`),
];
const reaction = (text: string, position: number, gesture?: TutorialGesture) =>
  prompt(text, "reaction", { demoTarget: own(position), gesture });
const botTurn = (): Step[] => [
  wait("Nora pioche.", 650, "draw"),
  wait("Nora va poser une carte. Observe la défausse.", 950, "discard"),
];
const goodReaction = (gesture: TutorialGesture): Drill => ({
  title: gesture === "drag" ? "Glisser vers le centre" : "Trois appuis rapides",
  botFirst: true,
  deck: ["6"],
  hand: ["6", "A", "3", "2"],
  steps: [
    ...botTurn(),
    reaction(gesture === "drag"
      ? "Nora a posé un 6. Glisse la carte de ton choix vers le centre."
      : "Nora a posé un 6. Touche trois fois rapidement la carte de ton choix.", 0, gesture),
    finish("Un autre 6 rejoint la défausse. Avec un rang différent, tu reçois une carte de pénalité.", 1_200),
  ],
});
const look = (rank: "8" | "9", target: CardTarget): Drill => ({
  title: rank === "8" ? "8 · Regarder chez soi" : "9 · Regarder chez un autre",
  deck: [rank],
  steps: [
    ...introducePower(rank === "8" ? "le 8" : "le 9"),
    select(rank === "8" ? "Choisis une de tes cartes pour la regarder." : "Choisis une carte de Nora ou de Milo pour la regarder.", target),
    prompt("Toi seul vois la valeur. Touche la carte retournée pour la cacher et terminer le pouvoir.", "power-hide"),
    finish("En partie, une carte consultée avec le 8 ou le 9 se cache au bout de 10 secondes."),
  ],
});
const valet = (swap: boolean): Drill => ({
  title: swap ? "Valet · Confirmer l’échange" : "Valet · Annuler l’échange",
  deck: ["J"],
  steps: [
    ...introducePower("le Valet"),
    select("Choisis une première carte sur la table.", own(0)),
    select("Choisis une autre carte. La valeur des deux cartes est révélée pour toi.", noraCard),
    swap ? prompt("Touche les flèches pour échanger les deux cartes.", "power-swap", { hint: "swap" })
      : prompt("Touche la croix pour laisser les deux cartes en place.", "power-pass", { hint: "pass" }),
    finish(swap ? "Les cartes voyagent face cachée. Les autres voient les deux emplacements." : "Les cartes se retournent et restent à leur place.", swap ? 1_200 : 650),
  ],
});

const memoryDrill = (sixCards: boolean): Drill => ({
  title: sixCards ? "Mémoriser trois cartes" : "Découvrir ta main",
  memory: true,
  variants: { sixCards },
  steps: [
    prompt(sixCards ? "Touche une de tes six cartes." : "Touche une de tes quatre cartes.", "memorize"),
    prompt("Choisis une deuxième carte.", "memorize"),
    ...(sixCards ? [prompt("Choisis une troisième carte.", "memorize")] : []),
    prompt("Touche une carte visible pour la cacher.", "hide"),
    prompt("Touche une nouvelle fois cette carte pour la revoir.", "review"),
    ...Array.from({ length: sixCards ? 3 : 2 }, () => prompt("Retourne une carte visible face cachée.", "hide")),
    finish(sixCards ? "Tu connais maintenant trois cartes sur les six que tu as reçues."
      : "Tu connais maintenant deux cartes. La manche peut commencer dès que les joueurs ont terminé."),
  ],
});

const dutchResult = (tied: boolean): Drill => ({
  title: tied ? "Voir la pénalité d’un Dutch à égalité" : "Tester Dutch en fin de manche",
  deck: ["Q", "4", "3"],
  hand: ["K", "A", "2", "3"],
  noraHand: tied ? ["A", "A", "A", "K"] : undefined,
  steps: [
    draw(), discard("Défausse la Dame, puis active Dutch après la défausse."),
    prompt("Touche le mégaphone. La manche reprendra ensuite avec les derniers tours des bots.", "dutch-intent", { hint: "dutch" }),
    wait("Ton annonce est prête.", DUTCH_GRACE_MS, "expire"),
    wait("Dutch ! Les deux bots ont encore un tour. Tu es protégé des échanges et du Joker+.", 2_850),
    wait("Nora pioche pour son dernier tour.", 650, "draw"), wait("Nora défausse.", 900, "discard"),
    wait("Milo pioche pour son dernier tour.", 650, "draw"), wait("Milo défausse.", 900, "discard"),
    reaction("Milo a posé un 3. Réagis avec la carte de ton choix avant le calcul des scores.", 3, "triple-tap"),
    wait(tied ? "Si Nora a un score aussi bas que le tien ou meilleur, ton Dutch te coûte 10 points."
      : "En partie, tu as trois secondes pour réagir à la dernière défausse avant le calcul des scores.", 3_000, "expire"),
  ],
});

export const tutorialGroups: { title: string; description: string; chapters: Chapter[] }[] = [
  {
    title: "Jeu de base",
    description: "Apprends à mémoriser tes cartes, à jouer ton tour et à réagir à la défausse.",
    chapters: [
      {
        id: chapterId.memory, title: "Mémoriser ses cartes", description: "Regarder et retourner deux cartes.",
        introduction: "Le but est de finir la partie avec le moins de points. Au début de la manche, tu reçois quatre cartes face cachée. Choisis-en deux à regarder. Tu peux retourner et revoir ces deux cartes pendant la mémorisation. Retiens leur valeur et leur emplacement.",
        drills: [memoryDrill(false)],
      },
      {
        id: chapterId.discard, title: "Piocher, remplacer ou défausser", description: "Remplacer ou défausser, en touchant ou en glissant.",
        introduction: "La carte piochée apparaît à côté de ta main. Pour la garder, glisse-la sur une de tes cartes ou touche la carte à remplacer. Pour la jeter, glisse-la sur la défausse ou touche la défausse.",
        drills: [
          { title: "Remplacer en glissant", deck: ["A"], steps: [
            draw("Touche la pioche. L’As apparaît face visible à côté de ta main."), prompt("Glisse la carte piochée sur la carte de ton choix. La carte remplacée part à la défausse.", "replace",
              { demoTarget: own(0), hint: "drawn", gesture: "drag" }),
            finish("La carte piochée prend la place de celle que tu as choisie."),
          ] },
          { title: "Remplacer en touchant", deck: ["2"], steps: [
            draw("Touche la pioche. Le 2 apparaît face visible à côté de ta main."), prompt("Touche la carte de ton choix. La carte piochée prend sa place et l’ancienne part à la défausse.", "replace", { demoTarget: own(0), gesture: "tap" }),
            finish("Toucher la carte à remplacer produit le même résultat que glisser la carte piochée."),
          ] },
          { title: "Défausser en glissant", deck: ["Q"], steps: [
            draw(), discard("Glisse la Dame piochée vers la défausse pour la jeter.", "drag"),
            finish("La carte piochée rejoint la défausse. Tu gardes les cartes de ta main."),
          ] },
          { title: "Défausser en touchant", deck: ["Q"], steps: [
            draw(), discard("Touche directement la défausse pour y poser la Dame.", "tap"),
            finish("Tu pioches toujours dans la pioche. La défausse sert à recevoir les cartes."),
          ] },
        ],
      },
      {
        id: chapterId.reactions, title: "Réagir à la défausse", description: "Trois appuis, glisser, et comprendre les pénalités.",
        introduction: "Réagis avec une carte du même rang, même pendant le tour d’un autre joueur. Touche-la trois fois rapidement ou glisse-la vers le centre. Un autre rang ajoute une carte de pénalité. La première réaction valide prime et ne déclenche aucun pouvoir.",
        drills: [
          goodReaction("triple-tap"), goodReaction("drag"),
          { title: "Reconnaître une erreur", botFirst: true, deck: ["6", "Q"], hand: ["2", "6", "A", "4"], steps: [
            ...botTurn(),
            reaction("Essaie de réagir au 6 avec la carte de ton choix et observe le résultat.", 0),
            finish("Si les rangs diffèrent, ta carte reste en main et tu reçois une carte de pénalité.", 1_250),
          ] },
        ],
      },
    ],
  },
  {
    title: "Les actions",
    description: "Une carte action déclenche son pouvoir quand tu la défausses normalement pendant ton tour. Une réaction ne déclenche pas de pouvoir. Découvre aussi quand annoncer Dutch.",
    chapters: [
      {
        id: chapterId.views, title: "8 et 9 · Regarder une carte", description: "Consulter une carte puis la retourner.",
        introduction: [
          "8 · Regarde une de tes cartes.",
          "9 · Regarde une carte adverse.",
          "Touche la carte révélée pour la cacher.",
          "La croix permet de passer le pouvoir.",
        ],
        drills: [look("8", own(0)), look("9", noraCard), { title: "Passer un pouvoir", deck: ["8"], steps: [
          ...introducePower("le 8"), prompt("Avant de choisir une carte, touche la croix pour passer ce pouvoir.", "power-pass", { hint: "pass" }),
          finish("Tu peux passer un pouvoir quand tu n’en as pas besoin."),
        ] }],
      },
      {
        id: chapterId.swaps, title: "10 et Valet · Échanger des cartes", description: "Échanger à l’aveugle, regarder, confirmer ou annuler.",
        introduction: [
          "10 · Échange deux cartes face cachée.",
          "Valet · Regarde deux cartes. Flèches pour échanger, croix pour annuler.",
          "Les deux cartes peuvent venir de la même main.",
        ],
        drills: [
          { title: "10 · Échanger face cachée", deck: ["10"], steps: [
            ...introducePower("le 10"), select("Choisis une première carte sur la table. Les autres voient le surlignage.", own(0)),
            select("Choisis une autre carte. Le 10 échange les deux cartes face cachée.", noraCard),
            wait("Les deux cartes sont sélectionnées.", 500, "expire"), finish("Les autres voient l’échange. Tu peux aussi échanger deux cartes d’une même main.", 1_250),
          ] },
          valet(true), valet(false),
        ],
      },
      {
        id: chapterId.dutch, title: "Annoncer Dutch et lire le résultat", description: "Armer Dutch avant ou après la défausse et lire le score final.",
        introduction: "Annonce Dutch avec le mégaphone si tu penses avoir le meilleur score. Les autres jouent un dernier tour. Tu peux encore réagir. Si un adversaire fait aussi bien ou mieux, tu prends 10 points. À 0 point, la main la plus courte l’emporte. Une main vide ne prend aucune pénalité.",
        drills: [
          { title: "Annoncer pendant ton tour", deck: ["Q"], steps: [
            draw(), prompt("Touche le mégaphone à côté de ton nom pour armer Dutch.", "dutch-intent", { hint: "dutch" }),
            discard("Défausse la Dame. L’annonce se déclenche à la fin du tour."),
            finish("Dutch est annoncé. Les autres joueurs ont chacun un dernier tour.", 2_850),
          ] },
          { title: "Repérer l’icône après la défausse", deck: ["Q"], steps: [
            draw(), discard("Défausse la Dame. Repère l’icône Dutch près de ton nom."),
            prompt("Prends le temps de repérer le mégaphone, puis touche-le.", "dutch-intent", { hint: "dutch" }),
            wait("Ton annonce est prête.", DUTCH_GRACE_MS, "expire"),
            finish("En partie, tu as 0,5 s après ton tour pour activer Dutch.", 2_850),
          ] },
          dutchResult(false), dutchResult(true),
        ],
      },
    ],
  },
  {
    title: "Les variantes",
    description: "L’hôte peut activer une ou plusieurs variantes pour la prochaine manche. Essaie chacune sur une table préparée.",
    chapters: [
      {
        id: chapterId.neighbors, title: "+1 / −1", description: "Réagir avec le rang voisin.",
        introduction: "Tu dois jouer le rang juste au-dessus ou juste en dessous. Sur un 6, tu peux poser un 5 ou un 7. Un autre 6 donne une pénalité. Le Roi et l’As se suivent, et le Joker ne participe pas à cette suite.",
        drills: [
          { title: "+1/−1 · Le rang voisin", botFirst: true, variants: { plusMinusOne: true }, deck: ["6"], hand: ["7", "6", "A", "2"], steps: [
            ...botTurn(), reaction("Nora pose un 6. Glisse la carte de ton choix vers la défausse.", 0, "drag"),
            finish("Le 5 et le 7 sont les voisins du 6. La suite est circulaire entre le Roi et l’As."),
          ] },
          { title: "Poser un As sur un Roi", botFirst: true, variants: { plusMinusOne: true }, deck: ["K"], hand: ["A", "6", "3", "2"], steps: [
            ...botTurn(), reaction("Nora pose un Roi. Touche trois fois la carte de ton choix.", 0, "triple-tap"),
            finish("Le Roi et l’As sont voisins dans les deux sens, quelle que soit la couleur du Roi."),
          ] },
        ],
      },
      {
        id: chapterId.infinite, title: "Pose infinie", description: "Enchaîner les réactions.",
        introduction: "Chaque réaction valide ouvre une nouvelle réaction sur la carte qui vient d’être posée. Tu peux réagir plusieurs fois de suite.",
        drills: [{ title: "Réagir deux fois de suite", botFirst: true, variants: { infinitePose: true }, deck: ["6"], hand: ["6", "6", "A", "2"], steps: [
          ...botTurn(), reaction("Réagis au 6 en touchant trois fois une carte de ton choix.", 0, "triple-tap"),
          reaction("Le 6 que tu as posé devient la nouvelle référence. Glisse une carte vers la défausse.", 0, "drag"),
          finish("Pose infinie permet de poursuivre la chaîne, même pour le même joueur."),
        ] }],
      },
      {
        id: chapterId.sixCards, title: "6 cartes", description: "Mémoriser trois cartes sur six.",
        introduction: "Tu commences la manche avec six cartes et tu peux en mémoriser trois.",
        drills: [memoryDrill(true)],
      },
      {
        id: chapterId.joker, title: "Joker+", description: "Ajouter une carte face cachée à un adversaire.",
        introduction: "Deux Jokers entrent en jeu. Défausse un Joker, puis glisse une carte de la pioche vers un adversaire. Il la reçoit face cachée. Dutch protège de ce pouvoir.",
        drills: [{ title: "Donner une carte", variants: { jokerPlus: true }, deck: ["JOKER", "5"], steps: [
          ...introducePower("le Joker"),
          prompt("Glisse la carte de la pioche vers Nora pour lui donner une carte.", "power-player",
            { hint: "gift", target: noraCard, gesture: "drag" }),
          finish("Nora reçoit une carte face cachée qui comptera dans son score. Au clavier, choisis le nom du destinataire.", 1_400),
        ] }],
      },
    ],
  },
];
export const tutorialChapters = tutorialGroups.flatMap(({ chapters }) => chapters);

export const allTutorialDrills = tutorialChapters.flatMap(({ drills }) => drills);
export const chapterByDrill = new Map(tutorialChapters.flatMap((chapter) =>
  chapter.drills.map((drill) => [drill, chapter] as const)));
const suits: Suit[] = ["spades", "hearts", "clubs", "diamonds"];
const makeCards = (ranks: CardRank[], prefix: string, offset = 0): Card[] =>
  ranks.map((rank, index) => ({ id: `${prefix}-${index}`, rank, suit: rank === "JOKER" ? undefined : suits[(index + offset) % 4] }));

export function setupDrill(drill: Drill) {
  const round = createRound(practicePlayers, { ...DEFAULT_VARIANTS, ...drill.variants }, null);
  const defaultHands: CardRank[][] = [["Q", "5", "3", "A"], ["8", "Q", "5", "A"], ["9", "8", "4", "2"]];
  const fixed: GameState = {
    ...round,
    players: round.players.map((player, index) => ({
      ...player, cards: makeCards([
        ...([drill.hand, drill.noraHand][index] ?? defaultHands[index]),
        ...(round.variants.sixCards ? ["7", "2"] as const : []),
      ], player.id, index),
    })),
    drawPile: [...makeCards(["2", "3", "4", "5"], "reserve"), ...makeCards(drill.deck ?? [], "draw").reverse()],
    openingPlayerId: drill.botFirst ? nora : learnerId,
  };
  return drill.memory ? fixed : beginPlay(fixed, 0);
}

export function tickDrill(state: GameState, step: Automatic, now: number): GameState {
  if (!step.operation || !state.turn || !state.currentPlayerId) return state;
  if (step.operation === "expire") return expireTurn(state, state.turn.number, now);
  return playTurn(state, state.currentPlayerId, state.turn.number,
    step.operation === "draw" ? { kind: "draw", source: "deck" } : { kind: "discard" }, now);
}

export function isExpectedAction(step: Step, action: TurnAction, gesture?: TutorialGesture): boolean {
  if (step.kind !== "prompt" || step.action !== action.kind ||
      (step.gesture && step.gesture !== gesture && gesture !== "keyboard")) return false;
  if (!step.target || action.kind === "power-hide") return true;
  if (action.kind === "power-card") return action.target.position === step.target.position && action.target.playerId === step.target.playerId;
  if (action.kind === "power-player") return action.playerId === step.target.playerId;
  return false;
}
