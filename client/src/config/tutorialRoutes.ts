export const tutorialPath = "/didacticiel";

export const tutorialChaptersByName = {
  memory: "memorisation",
  discard: "poser",
  reactions: "reactions",
  views: "visions",
  swaps: "echanges",
  dutch: "dutch",
  neighbors: "plus-minus-one",
  infinite: "pose-infinie",
  sixCards: "six-cartes",
  joker: "joker",
} as const;

export const tutorialChapterIds = Object.values(tutorialChaptersByName);
