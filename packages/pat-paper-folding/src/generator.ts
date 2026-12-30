import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
  type Vec2,
} from "@manipat/core";
import {
  applyFold,
  createInitialFoldState,
  foldKindOf,
  pointMovesUnderFold,
  projectionOnFold,
  reflectPoint,
  punchState,
  signedDistanceFromFold,
  unfoldPunches,
} from "./fold.js";
import {
  classifyPunch,
  paperPanelCount,
  renderFoldStep,
  renderHolePattern,
} from "./render.js";
import type {
  FoldInstruction,
  FoldState,
  PaperFoldingChoice,
  PaperFoldingQuestion,
} from "./types.js";
import { validatePaperFoldingQuestion } from "./validator.js";

const SQRT_HALF = Math.SQRT1_2;
const FOLD_POOL: readonly FoldInstruction[] = [
  { id: "center-right-left", line: { point: [2, 0], unitDirection: [0, 1] }, movingSide: -1 },
  { id: "center-left-right", line: { point: [2, 0], unitDirection: [0, 1] }, movingSide: 1 },
  { id: "quarter-left-in", line: { point: [1, 0], unitDirection: [0, 1] }, movingSide: 1 },
  { id: "quarter-right-in", line: { point: [3, 0], unitDirection: [0, 1] }, movingSide: -1 },
  { id: "center-top-bottom", line: { point: [0, 2], unitDirection: [1, 0] }, movingSide: 1 },
  { id: "center-bottom-top", line: { point: [0, 2], unitDirection: [1, 0] }, movingSide: -1 },
  { id: "quarter-bottom-in", line: { point: [0, 1], unitDirection: [1, 0] }, movingSide: -1 },
  { id: "quarter-top-in", line: { point: [0, 3], unitDirection: [1, 0] }, movingSide: 1 },
  { id: "diagonal-upper-lower", line: { point: [0, 0], unitDirection: [SQRT_HALF, SQRT_HALF] }, movingSide: 1 },
  { id: "diagonal-lower-upper", line: { point: [0, 0], unitDirection: [SQRT_HALF, SQRT_HALF] }, movingSide: -1 },
  { id: "anti-diagonal-upper-lower", line: { point: [0, 4], unitDirection: [SQRT_HALF, -SQRT_HALF] }, movingSide: 1 },
  { id: "anti-diagonal-lower-upper", line: { point: [0, 4], unitDirection: [SQRT_HALF, -SQRT_HALF] }, movingSide: -1 },
];

/**
 * Partial folds: the crease does not span the sheet. Corner diagonals cut
 * off one corner (small: one cell; large: a three-cell triangle), and
 * extent-restricted strip folds fold only half of an edge strip.
 */
const PARTIAL_FOLD_POOL: readonly FoldInstruction[] = [
  { id: "partial-corner-top-right", kind: "partial", line: { point: [2, 4], unitDirection: [SQRT_HALF, -SQRT_HALF] }, movingSide: 1 },
  { id: "partial-corner-top-right-large", kind: "partial", line: { point: [1, 4], unitDirection: [SQRT_HALF, -SQRT_HALF] }, movingSide: 1 },
  { id: "partial-corner-bottom-left", kind: "partial", line: { point: [2, 0], unitDirection: [SQRT_HALF, -SQRT_HALF] }, movingSide: -1 },
  { id: "partial-corner-bottom-left-large", kind: "partial", line: { point: [3, 0], unitDirection: [SQRT_HALF, -SQRT_HALF] }, movingSide: -1 },
  { id: "partial-corner-top-left", kind: "partial", line: { point: [0, 2], unitDirection: [SQRT_HALF, SQRT_HALF] }, movingSide: 1 },
  { id: "partial-corner-top-left-large", kind: "partial", line: { point: [0, 1], unitDirection: [SQRT_HALF, SQRT_HALF] }, movingSide: 1 },
  { id: "partial-corner-bottom-right", kind: "partial", line: { point: [2, 0], unitDirection: [SQRT_HALF, SQRT_HALF] }, movingSide: -1 },
  { id: "partial-corner-bottom-right-large", kind: "partial", line: { point: [1, 0], unitDirection: [SQRT_HALF, SQRT_HALF] }, movingSide: -1 },
  { id: "partial-strip-right-bottom", kind: "partial", line: { point: [3, 0], unitDirection: [0, 1] }, movingSide: -1, extent: { min: 0, max: 2 } },
  { id: "partial-strip-right-top", kind: "partial", line: { point: [3, 0], unitDirection: [0, 1] }, movingSide: -1, extent: { min: 2, max: 4 } },
  { id: "partial-strip-left-bottom", kind: "partial", line: { point: [1, 0], unitDirection: [0, 1] }, movingSide: 1, extent: { min: 0, max: 2 } },
  { id: "partial-strip-left-top", kind: "partial", line: { point: [1, 0], unitDirection: [0, 1] }, movingSide: 1, extent: { min: 2, max: 4 } },
  { id: "partial-strip-bottom-left", kind: "partial", line: { point: [0, 1], unitDirection: [1, 0] }, movingSide: -1, extent: { min: 0, max: 2 } },
  { id: "partial-strip-bottom-right", kind: "partial", line: { point: [0, 1], unitDirection: [1, 0] }, movingSide: -1, extent: { min: 2, max: 4 } },
  { id: "partial-strip-top-left", kind: "partial", line: { point: [0, 3], unitDirection: [1, 0] }, movingSide: 1, extent: { min: 0, max: 2 } },
  { id: "partial-strip-top-right", kind: "partial", line: { point: [0, 3], unitDirection: [1, 0] }, movingSide: 1, extent: { min: 2, max: 4 } },
];

// Half-grid points pack into one number; this runs in candidate filtering.
const pointKey = ([x, y]: Vec2): number => Math.round(x * 2) * 16 + Math.round(y * 2);
const lineKey = ({ line }: FoldInstruction): string =>
  `${line.point[0]},${line.point[1]}:${line.unitDirection[0].toFixed(4)},${line.unitDirection[1].toFixed(4)}`;

const foldCountFor = (random: RandomSource, difficulty: 1 | 2 | 3 | 4 | 5): number => {
  switch (difficulty) {
    case 1: return random.fork("fold-count").int(1, 2);
    case 2: return 2;
    case 3: return random.fork("fold-count").int(2, 3);
    case 4:
    case 5:
      return 3;
    default:
      return difficulty satisfies never;
  }
};

/**
 * Whether a candidate fold is usable from `state`, computed from layer
 * centers directly (candidate filtering runs this for the whole pool at
 * every step, so it avoids materializing a full folded state per candidate).
 */
const validFold = (
  state: FoldState,
  instruction: FoldInstruction,
  allowTrivialPeel: boolean,
): boolean => {
  const peelBack = foldKindOf(instruction) === "peel-back";
  const stackSizes = new Map<number, number>();
  const topDepth = new Map<number, number>();
  if (peelBack) {
    for (const layer of state.layers) {
      const key = pointKey(layer.currentCenter);
      stackSizes.set(key, (stackSizes.get(key) ?? 0) + 1);
      topDepth.set(key, Math.max(topDepth.get(key) ?? -Infinity, layer.depthOrder));
    }
  }
  const before = new Set(state.layers.map(({ currentCenter }) => pointKey(currentCenter)));
  const after = new Set<number>();
  let moved = 0;
  let landsOnPaper = false;
  for (const layer of state.layers) {
    let moves = pointMovesUnderFold(layer.currentCenter, instruction);
    if (moves && peelBack) {
      const key = pointKey(layer.currentCenter);
      moves = (stackSizes.get(key) ?? 0) >= 2 && layer.depthOrder === topDepth.get(key);
    }
    if (!moves) {
      after.add(pointKey(layer.currentCenter));
      continue;
    }
    moved += 1;
    const destination = reflectPoint(layer.currentCenter, instruction.line);
    if (destination[0] < 0.5 || destination[0] > 3.5
      || destination[1] < 0.5 || destination[1] > 3.5) return false;
    if (before.has(pointKey(destination))) landsOnPaper = true;
    after.add(pointKey(destination));
  }
  if (moved === 0 || moved === state.layers.length) return false;
  if (peelBack) {
    // Peeling may expand the footprint again. Reject a final peel that
    // restores a single layer everywhere (the punch would be trivial);
    // mid-program it is fine because a later fold re-stacks the sheet.
    return allowTrivialPeel || after.size < state.layers.length;
  }
  // Full/partial folds must layer material onto paper that is already there
  // and must not expand the footprint.
  return after.size <= before.size && landsOnPaper;
};

/**
 * Peel-back candidates after a fold: the flap that fold created is peeled
 * back across the same crease — whole, or only the half of the flap on one
 * side of the crease segment's midpoint (partial peel).
 */
const peelBackCandidates = (
  state: FoldState,
  previous: FoldInstruction,
): readonly FoldInstruction[] => {
  const base: FoldInstruction = {
    id: `peel-back-${previous.id}`,
    kind: "peel-back",
    line: previous.line,
    movingSide: previous.movingSide === 1 ? -1 : 1,
  };
  const projections = [...new Set(state.layers
    .filter(({ currentCenter }) =>
      Math.sign(signedDistanceFromFold(currentCenter, base.line)) === base.movingSide)
    .map(({ currentCenter }) => Math.round(projectionOnFold(currentCenter, base.line) * 100) / 100))]
    .sort((a, b) => a - b);
  if (projections.length < 2) return [base];
  const mid = (projections[0]! + projections[projections.length - 1]!) / 2;
  return [
    base,
    { ...base, id: `${base.id}-part-a`, extent: { min: projections[0]! - 0.6, max: mid } },
    { ...base, id: `${base.id}-part-b`, extent: { min: mid, max: projections[projections.length - 1]! + 0.6 } },
  ];
};

const foldWeight = (
  instruction: FoldInstruction,
  difficulty: 1 | 2 | 3 | 4 | 5,
): number => {
  switch (foldKindOf(instruction)) {
    case "full": return 1;
    case "partial":
      // Per-candidate weights against a 16-entry partial pool: tuned so a
      // minority of questions contain a partial fold at each band rather
      // than the pool size swamping full folds.
      return [0, 0, 0.08, 0.18, 0.25, 0.32][difficulty]!;
    case "peel-back":
      return [0, 0, 0, 1.2, 1.6, 2][difficulty]!;
    default:
      return 1;
  }
};

const weightedPick = (
  random: RandomSource,
  candidates: readonly FoldInstruction[],
  difficulty: 1 | 2 | 3 | 4 | 5,
): FoldInstruction => {
  const weights = candidates.map((candidate) => foldWeight(candidate, difficulty));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let roll = random.next() * total;
  for (let index = 0; index < candidates.length; index += 1) {
    roll -= weights[index]!;
    if (roll < 0) return candidates[index]!;
  }
  return candidates[candidates.length - 1]!;
};

const tryCreateFoldProgram = (
  random: RandomSource,
  difficulty: 1 | 2 | 3 | 4 | 5,
): readonly FoldInstruction[] | undefined => {
  const count = foldCountFor(random, difficulty);
  let state = createInitialFoldState();
  const usedLines = new Set<string>();
  const folds: FoldInstruction[] = [];
  for (let step = 0; step < count; step += 1) {
    const previous = folds[folds.length - 1];
    const pool: readonly FoldInstruction[] = [
      ...FOLD_POOL,
      ...(difficulty >= 2 ? PARTIAL_FOLD_POOL : []),
      ...(difficulty >= 3 && previous !== undefined && foldKindOf(previous) !== "peel-back"
        ? peelBackCandidates(state, previous)
        : []),
    ];
    const candidates = pool.filter((candidate) =>
      // A peel-back reuses the previous fold's crease by design.
      (foldKindOf(candidate) === "peel-back" || !usedLines.has(lineKey(candidate)))
      && foldWeight(candidate, difficulty) > 0
      && validFold(state, candidate, step < count - 1));
    if (candidates.length === 0) return undefined;
    const selected = weightedPick(random.fork(`fold-${step}`), candidates, difficulty);
    folds.push(selected);
    usedLines.add(lineKey(selected));
    state = applyFold(state, selected);
  }
  return folds;
};

interface SelectedFoldProgram {
  readonly folds: readonly FoldInstruction[];
  readonly folded: FoldState;
  readonly locations: readonly Vec2[];
  readonly halfHoleLocations: readonly Vec2[];
}

/**
 * Punch centers on a folded edge (half-hole placements): half-grid points
 * centered exactly on a fold line that forms part of the folded boundary,
 * whose mirror-completed holes all land strictly inside the sheet.
 */
const halfHoleCandidates = (
  folds: readonly FoldInstruction[],
  folded: FoldState,
): readonly Vec2[] => {
  const candidates: Vec2[] = [];
  for (let xi = 1; xi <= 7; xi += 1) {
    for (let yi = 1; yi <= 7; yi += 1) {
      const point: Vec2 = [xi / 2, yi / 2];
      // Grid intersections touch four tiles at a corner: ambiguous, skip.
      if (Number.isInteger(point[0]) && Number.isInteger(point[1])) continue;
      const onFoldLine = folds.some(({ line }) =>
        Math.abs(signedDistanceFromFold(point, line)) <= 1e-9);
      if (!onFoldLine || classifyPunch(folds, point) !== "half-hole") continue;
      try {
        const holes = unfoldPunches(punchState(folded, [point]));
        if (holes.length > 0
          && holes.every(([x, y]) => x > 0 && x < 4 && y > 0 && y < 4)) {
          candidates.push(point);
        }
      } catch {
        // Punch misses the folded paper; not a candidate.
      }
    }
  }
  return candidates;
};

const selectFoldProgram = (
  random: RandomSource,
  difficulty: 1 | 2 | 3 | 4 | 5,
): SelectedFoldProgram => {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const folds = tryCreateFoldProgram(random.fork(`program-${attempt}`), difficulty);
    if (folds === undefined) continue;
    const folded = folds.reduce(applyFold, createInitialFoldState());
    const locations = [...new Map(folded.layers.map(({ currentCenter }) => [
      pointKey(currentCenter),
      currentCenter,
    ])).values()].filter((point) => folds.every(({ line }) =>
      Math.abs(signedDistanceFromFold(point, line)) > 0.1));
    const halfHoleLocations = difficulty >= 2 ? halfHoleCandidates(folds, folded) : [];
    if (locations.length > 0 || halfHoleLocations.length > 0) {
      return { folds, folded, locations, halfHoleLocations };
    }
  }
  throw new Error("Could not construct a state-valid fold program with an unambiguous punch location");
};

const patternFingerprint = (holes: readonly Vec2[]): string =>
  fingerprint64(canonicalStringify(holes as unknown as JsonValue));

const allGridPoints = (): readonly Vec2[] => Array.from({ length: 16 }, (_, index) => [
  index % 4 + 0.5,
  Math.floor(index / 4) + 0.5,
]);

const patternDistance = (first: readonly Vec2[], second: readonly Vec2[]): number => {
  const a = new Set(first.map(pointKey));
  const b = new Set(second.map(pointKey));
  let difference = 0;
  for (const key of a) if (!b.has(key)) difference += 1;
  for (const key of b) if (!a.has(key)) difference += 1;
  return difference;
};

const distractorPatterns = (
  correct: readonly Vec2[],
  random: RandomSource,
  difficulty: 1 | 2 | 3 | 4 | 5,
): readonly { holes: readonly Vec2[]; mutation: string }[] => {
  const correctKeys = new Set(correct.map(pointKey));
  const available = allGridPoints().filter((point) => !correctKeys.has(pointKey(point)));
  const candidates: Array<{ holes: readonly Vec2[]; mutation: string }> = [];
  candidates.push({ holes: correct.map(([x, y]): Vec2 => [4 - x, y]), mutation: "wrong-horizontal-symmetry" });
  candidates.push({ holes: correct.map(([x, y]): Vec2 => [x, 4 - y]), mutation: "wrong-vertical-symmetry" });
  candidates.push({ holes: correct.map(([x, y]): Vec2 => [y, x]), mutation: "wrong-diagonal" });
  candidates.push({ holes: correct.map(([x, y]): Vec2 => [4 - y, 4 - x]), mutation: "wrong-anti-diagonal" });
  for (let index = 0; index < correct.length; index += 1) {
    candidates.push({ holes: correct.filter((_, candidateIndex) => candidateIndex !== index), mutation: "missing-reflection" });
    for (let second = index + 1; second < correct.length; second += 1) {
      candidates.push({
        holes: correct.filter((_, candidateIndex) => candidateIndex !== index && candidateIndex !== second),
        mutation: "missing-two-reflections",
      });
    }
  }
  for (const point of available) {
    candidates.push({ holes: [...correct, point], mutation: "extra-reflection" });
  }
  for (let index = 0; index < correct.length; index += 1) {
    for (const point of available) {
      candidates.push({
        holes: correct.map((hole, candidateIndex) => candidateIndex === index ? point : hole),
        mutation: "shifted-punch",
      });
    }
  }

  const unique = new Map<string, { holes: readonly Vec2[]; mutation: string }>();
  const correctFingerprint = patternFingerprint(correct);
  for (const candidate of candidates) {
    const holes = [...new Map(candidate.holes.map((point) => [pointKey(point), point])).values()]
      .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const fingerprint = patternFingerprint(holes);
    if (fingerprint !== correctFingerprint) unique.set(fingerprint, { holes, mutation: candidate.mutation });
  }

  const pool = random.fork("distractor-order").shuffle([...unique.values()]);
  const selected: Array<{ holes: readonly Vec2[]; mutation: string }> = [];
  const selectBest = (minimumCorrectDistance: number): boolean => {
    let best: { holes: readonly Vec2[]; mutation: string } | undefined;
    let bestScore = -1;
    for (const candidate of pool) {
      if (selected.includes(candidate)) continue;
      const fromCorrect = patternDistance(correct, candidate.holes);
      if (fromCorrect < minimumCorrectDistance) continue;
      const fromSelected = selected.length === 0
        ? fromCorrect
        : Math.min(...selected.map(({ holes }) => patternDistance(holes, candidate.holes)));
      const score = Math.min(fromCorrect, fromSelected);
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    if (best === undefined) return false;
    selected.push(best);
    return true;
  };

  // The validator intentionally requires at least two meaningfully different
  // alternatives. Satisfy that invariant by construction rather than hoping a
  // diversity-maximizing greedy pass happens to choose two distance-2 options.
  while (selected.length < 2 && selectBest(2)) {
    // Continue until two robust distractors have been admitted.
  }
  if (selected.length < 2) throw new Error("Could not generate two robust paper-folding distractors");

  const minimumCorrectDistance = difficulty >= 4 ? 1 : 2;
  while (selected.length < 4 && selectBest(minimumCorrectDistance)) {
    // Fill the remaining choices at the requested difficulty similarity.
  }
  if (selected.length < 4) throw new Error("Could not generate four diverse paper-folding distractors");
  return selected;
};

const halfHoleProbability = (difficulty: 1 | 2 | 3 | 4 | 5): number =>
  [0, 0, 0.12, 0.28, 0.38, 0.45][difficulty]!;

export const generatePaperFoldingQuestion = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5 = 3,
): PaperFoldingQuestion => {
  const random = createRandomSource(seed);
  const { folds, locations, halfHoleLocations } =
    selectFoldProgram(random.fork("folds"), difficulty);
  const folded = folds.reduce(applyFold, createInitialFoldState());
  const punchCount = difficulty >= 4 && locations.length > 1 ? 2 : 1;
  const useHalfHole = halfHoleLocations.length > 0
    && (locations.length === 0
      || random.fork("half-hole").chance(halfHoleProbability(difficulty)));
  const punches: Vec2[] = useHalfHole
    ? [
      random.fork("half-hole-location").pick(halfHoleLocations),
      ...random.fork("punches").shuffle(locations).slice(0, punchCount - 1),
    ]
    : random.fork("punches").shuffle(locations).slice(0, punchCount);
  const punched = punchState(folded, punches);
  const correctHoles = unfoldPunches(punched);
  const correctFingerprint = patternFingerprint(correctHoles);
  const rawChoices = [
    { holes: correctHoles, fingerprint: correctFingerprint },
    ...distractorPatterns(correctHoles, random.fork("distractors"), difficulty).map(({ holes, mutation }) => ({
      holes,
      mutation,
      fingerprint: patternFingerprint(holes),
    })),
  ];
  const shuffled = random.fork("choice-order").shuffle(rawChoices);
  const choices: PaperFoldingChoice[] = shuffled.map((choice, index) => {
    const common = {
      holes: choice.holes,
      fingerprint: choice.fingerprint,
      svg: renderHolePattern(choice.holes, `Paper folding choice ${String.fromCharCode(65 + index)}`),
    };
    return "mutation" in choice ? { ...common, mutation: choice.mutation } : common;
  });
  const correctChoiceIndex = choices.findIndex(({ fingerprint }) => fingerprint === correctFingerprint);
  const questionFingerprint = fingerprint64(canonicalStringify({ folds, punches } as unknown as JsonValue));
  const foldKinds = folds.map(foldKindOf);
  const partialFoldCount = foldKinds.filter((kind) => kind === "partial").length;
  const peelBackCount = foldKinds.filter((kind) => kind === "peel-back").length;
  const halfHoleCount = punches.filter((point) =>
    classifyPunch(folds, point) === "half-hole").length;
  const rawDifficulty = folds.length * 10 + punches.length * 3 + correctHoles.length
    + partialFoldCount * 2 + peelBackCount * 3 + halfHoleCount * 2;
  const base: PaperFoldingQuestion = {
    id: `paper-folding-${questionFingerprint}`,
    engineVersion: "0.1.0",
    type: "paper-folding",
    seed,
    templateId: `state-valid-${folds.map(({ id }) => id).join("-")}`,
    templateVersion: 4,
    prompt: {
      folds,
      punches,
      // Original sheet + one panel per fold + punch panel (folds + 2).
      stepSvgs: Array.from(
        { length: paperPanelCount(folds) },
        (_, step) => renderFoldStep(folds, punches, step),
      ),
    },
    choices,
    correctChoiceIndex,
    explanation: {
      type: "paper-folding",
      panelCount: paperPanelCount(folds),
      unfoldOrder: [...folds].reverse().map(({ id }) => id),
      punchLayers: Object.fromEntries(punched.punches.map(({ id, sourceLayerIds }) => [id, sourceLayerIds])),
      finalHoles: correctHoles,
    },
    difficulty: {
      raw: rawDifficulty,
      normalized: Math.min(1, rawDifficulty / 50),
      band: difficulty,
      components: {
        foldCount: folds.length,
        punchCount: punches.length,
        holeCount: correctHoles.length,
        partialFoldCount,
        peelBackCount,
        halfHoleCount,
      },
    },
    validation: { passed: false, checks: [] },
    fingerprints: { pattern: correctFingerprint, question: questionFingerprint },
    metadata: {
      gridSize: 4,
      layerCount: 16,
      foldModel: "state-valid-v3",
      panelCount: paperPanelCount(folds),
      foldKinds,
      partialFoldCount,
      peelBackCount,
      halfHoleCount,
    },
  };
  const validation = validatePaperFoldingQuestion(base);
  if (!validation.passed) throw new Error(`Paper folding validation failed: ${validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).join(", ")}`);
  return { ...base, validation: { passed: true, checks: validation.checks } };
};
