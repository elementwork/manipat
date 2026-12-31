import {
  canonicalStringify,
  ENGINE_VERSION,
  QUESTION_SCHEMA_VERSION,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
  type Vec2,
  deriveDifficultyScore,
  difficultyRamp,
} from "@manipat/core";
import {
  PAPER_DIFFICULTY_SPECS,
  type PaperDifficultyBand,
  type PaperDifficultyComponents,
} from "./difficulty.js";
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

const weightedCount = (
  random: RandomSource,
  weights: readonly (readonly [number, number])[],
): number => {
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random.next() * total;
  for (const [count, weight] of weights) {
    roll -= weight;
    if (roll < 0) return count;
  }
  return weights[weights.length - 1]![0];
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
  difficulty: PaperDifficultyBand,
): number => {
  const spec = PAPER_DIFFICULTY_SPECS[difficulty];
  switch (foldKindOf(instruction)) {
    case "full": return 1;
    case "partial":
      // Per-candidate weights against a 16-entry partial pool: tuned so a
      // minority of questions contain a partial fold at each band rather
      // than the pool size swamping full folds.
      return spec.partialFoldWeight;
    case "peel-back":
      return spec.peelBackWeight;
    default:
      return 1;
  }
};

const weightedPick = (
  random: RandomSource,
  candidates: readonly FoldInstruction[],
  difficulty: PaperDifficultyBand,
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
  difficulty: PaperDifficultyBand,
  count: number,
): readonly FoldInstruction[] | undefined => {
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

const patternFingerprint = (holes: readonly Vec2[]): string =>
  fingerprint64(canonicalStringify(holes as unknown as JsonValue));

/** Symmetric-difference distance between two hole sets. */
const patternDistance = (first: readonly Vec2[], second: readonly Vec2[]): number => {
  const a = new Set(first.map(pointKey));
  const b = new Set(second.map(pointKey));
  let difference = 0;
  for (const key of a) if (!b.has(key)) difference += 1;
  for (const key of b) if (!a.has(key)) difference += 1;
  return difference;
};

interface DistractorCandidate {
  readonly holes: readonly Vec2[];
  readonly mutation: string;
  readonly distance: number;
}

/**
 * Semantic-error distractor pool (batch 5).
 *
 * Every candidate is the hole pattern a specific folding mistake produces
 * — omitting a reflection while unfolding, unfolding in the wrong order,
 * reflecting across the wrong axis, losing layers, treating a partial or
 * peel-back fold as a full fold, punching through every layer, shifting
 * the punch, and so on — never an arbitrary hole edit. Candidates are
 * then selected to fill the band's target distance slots, so difficulty
 * is controlled by how close the nearest semantic error sits to the
 * correct pattern. All patterns contain complete holes only: a candidate
 * with a hole on the sheet edge (a final half-hole) or off the half-grid
 * is discarded, preserving the half-hole semantics of batch 4.
 */
const semanticDistractorPool = (
  folds: readonly FoldInstruction[],
  folded: FoldState,
  punches: readonly Vec2[],
  correct: readonly Vec2[],
): readonly DistractorCandidate[] => {
  const correctFingerprint = patternFingerprint(correct);
  const byFingerprint = new Map<string, DistractorCandidate>();
  const add = (rawHoles: readonly Vec2[], mutation: string): void => {
    const holes = [...new Map(rawHoles.map((point) => [pointKey(point), point])).values()]
      .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    if (holes.length === 0) return;
    if (!holes.every(([x, y]) => x > 0 && x < 4 && y > 0 && y < 4
      && Number.isInteger(x * 2) && Number.isInteger(y * 2))) return;
    const fingerprint = patternFingerprint(holes);
    if (fingerprint === correctFingerprint || byFingerprint.has(fingerprint)) return;
    byFingerprint.set(fingerprint, {
      holes,
      mutation,
      distance: patternDistance(correct, holes),
    });
  };
  const tryUnfold = (
    program: readonly FoldInstruction[],
    points: readonly Vec2[],
    mutation: string,
  ): void => {
    try {
      const state = program.reduce(applyFold, createInitialFoldState());
      add(unfoldPunches(punchState(state, points)), mutation);
    } catch {
      // The erroneous program leaves the punch off the paper; not a
      // presentable mistake for this question.
    }
  };

  const punched = punchState(folded, punches);
  // Pierced layers per punch, with the hole each layer contributes.
  const contributions: Array<{ punch: Vec2; layerId: string; hole: Vec2; depth: number }> = [];
  for (const punch of punched.punches) {
    const pierced = new Set(punch.sourceLayerIds);
    for (const layer of folded.layers) {
      if (!pierced.has(layer.sourceLayerId)) continue;
      let point = punch.point;
      for (let index = folds.length - 1; index >= 0; index -= 1) {
        if (layer.transformHistory[index]?.reflected === true) {
          point = reflectPoint(point, folds[index]!.line);
        }
      }
      contributions.push({
        punch: punch.point,
        layerId: layer.sourceLayerId,
        hole: point,
        depth: layer.depthOrder,
      });
    }
  }

  // --- Erroneous unfolding of the true folded stack -------------------
  // Carry each punch point back through its layers' histories with one
  // reflection omitted, reflected across the wrong (perpendicular) axis,
  // or with the reflections applied in fold order instead of reverse.
  const erroneousUnfold = (
    mutation: string,
    carry: (point: Vec2, reflected: readonly boolean[]) => Vec2,
  ): void => {
    const holes: Vec2[] = [];
    for (const punch of punched.punches) {
      const pierced = new Set(punch.sourceLayerIds);
      for (const layer of folded.layers) {
        if (!pierced.has(layer.sourceLayerId)) continue;
        holes.push(carry(
          punch.point,
          layer.transformHistory.map(({ reflected }) => reflected),
        ));
      }
    }
    add(holes, mutation);
  };
  for (let foldIndex = 0; foldIndex < folds.length; foldIndex += 1) {
    const label = foldIndex === folds.length - 1
      ? "omit-last-reflection"
      : `omit-reflection:fold-${foldIndex}`;
    erroneousUnfold(label, (point, reflected) => {
      let carried = point;
      for (let index = folds.length - 1; index >= 0; index -= 1) {
        if (index !== foldIndex && reflected[index]) {
          carried = reflectPoint(carried, folds[index]!.line);
        }
      }
      return carried;
    });
    erroneousUnfold(`wrong-axis:fold-${foldIndex}`, (point, reflected) => {
      let carried = point;
      for (let index = folds.length - 1; index >= 0; index -= 1) {
        if (!reflected[index]) continue;
        const { line } = folds[index]!;
        carried = reflectPoint(carried, index === foldIndex
          ? {
            point: line.point,
            unitDirection: [-line.unitDirection[1], line.unitDirection[0]],
          }
          : line);
      }
      return carried;
    });
  }
  erroneousUnfold("reverse-unfold-order", (point, reflected) => {
    let carried = point;
    for (let index = 0; index < folds.length; index += 1) {
      if (reflected[index]) carried = reflectPoint(carried, folds[index]!.line);
    }
    return carried;
  });

  // --- Layer-count errors ---------------------------------------------
  // Losing one/two/three pierced layers (the classic near miss: distance
  // equals the number of distinct holes lost), keeping only the top or
  // bottom layer, or double-counting a layer by reflecting one hole
  // across a crease it was already unfolded through.
  const uniqueHoles = [...new Map(contributions.map(({ hole }) =>
    [pointKey(hole), hole])).values()];
  const omitSubsets = (size: number, mutation: string): void => {
    const chosen: number[] = [];
    let generated = 0;
    const visit = (start: number): void => {
      if (generated >= 12) return;
      if (chosen.length === size) {
        generated += 1;
        const omitted = new Set(chosen.map((index) => pointKey(uniqueHoles[index]!)));
        add(correct.filter((hole) => !omitted.has(pointKey(hole))), mutation);
        return;
      }
      for (let index = start; index < uniqueHoles.length; index += 1) {
        chosen.push(index);
        visit(index + 1);
        chosen.pop();
      }
    };
    if (uniqueHoles.length > size) visit(0);
  };
  omitSubsets(1, "omit-one-layer");
  omitSubsets(2, "omit-two-layers");
  omitSubsets(3, "omit-three-layers");
  if (contributions.length > 1) {
    const byDepth = [...contributions].sort((a, b) => b.depth - a.depth);
    add([byDepth[0]!.hole], "top-layer-only");
    add([byDepth[byDepth.length - 1]!.hole], "bottom-layer-only");
  }
  for (const hole of correct) {
    for (const fold of folds) {
      add([...correct, reflectPoint(hole, fold.line)], "extra-layer-reflection");
    }
  }

  // --- Erroneous fold programs ----------------------------------------
  for (let foldIndex = 0; foldIndex < folds.length; foldIndex += 1) {
    tryUnfold(
      folds.filter((_, index) => index !== foldIndex),
      punches,
      `omit-fold:${folds[foldIndex]!.id}`,
    );
    tryUnfold(
      folds.map((fold, index) => index === foldIndex
        ? { ...fold, movingSide: fold.movingSide === 1 ? -1 : 1 } as FoldInstruction
        : fold),
      punches,
      `wrong-moving-side:${folds[foldIndex]!.id}`,
    );
    if (foldKindOf(folds[foldIndex]!) !== "full") {
      tryUnfold(
        folds.map((fold, index) => index === foldIndex
          ? { id: fold.id, line: fold.line, movingSide: fold.movingSide }
          : fold),
        punches,
        `${foldKindOf(folds[foldIndex]!)}-as-full:${folds[foldIndex]!.id}`,
      );
    }
  }
  for (let index = 0; index + 1 < folds.length; index += 1) {
    const swapped = [...folds];
    [swapped[index], swapped[index + 1]] = [swapped[index + 1]!, swapped[index]!];
    tryUnfold(swapped, punches, `swap-fold-order:${index}-${index + 1}`);
  }
  if (folds.length > 1) {
    tryUnfold([...folds].reverse(), punches, "reverse-fold-order");
  }
  // Phantom extra unfold step: reflect the whole correct pattern across
  // a crease and keep both copies.
  for (const fold of folds) {
    add(
      [...correct, ...correct.map((hole) => reflectPoint(hole, fold.line))],
      `extra-phantom-reflection:${fold.id}`,
    );
  }

  // --- Punch errors ----------------------------------------------------
  if (punches.length > 1) {
    for (let index = 0; index < punches.length; index += 1) {
      tryUnfold(folds, punches.filter((_, other) => other !== index), "omit-punch");
    }
  }
  for (let index = 0; index < punches.length; index += 1) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const shifted: Vec2 = [punches[index]![0] + dx, punches[index]![1] + dy];
      if (shifted[0] < 0.5 || shifted[0] > 3.5 || shifted[1] < 0.5 || shifted[1] > 3.5) {
        continue;
      }
      tryUnfold(
        folds,
        punches.map((point, other) => other === index ? shifted : point),
        "shifted-punch",
      );
    }
  }
  // Punch assumed to pierce every layer the fold tree could produce:
  // all reflection combinations of the punch point across the creases.
  {
    const holes: Vec2[] = [];
    for (const punch of punches) {
      for (let mask = 0; mask < 2 ** folds.length; mask += 1) {
        let point = punch;
        for (let index = folds.length - 1; index >= 0; index -= 1) {
          if ((mask & (1 << index)) !== 0) {
            point = reflectPoint(point, folds[index]!.line);
          }
        }
        holes.push(point);
      }
    }
    add(holes, "punch-through-all-layers");
  }

  // --- Wrong global symmetry -------------------------------------------
  add(correct.map(([x, y]): Vec2 => [4 - x, y]), "wrong-global-symmetry:mirror-x");
  add(correct.map(([x, y]): Vec2 => [x, 4 - y]), "wrong-global-symmetry:mirror-y");
  add(correct.map(([x, y]): Vec2 => [y, x]), "wrong-global-symmetry:transpose");
  add(correct.map(([x, y]): Vec2 => [4 - y, 4 - x]), "wrong-global-symmetry:anti-transpose");
  add(correct.map(([x, y]): Vec2 => [4 - x, 4 - y]), "wrong-global-symmetry:rotate-180");

  // Combined errors: a primary semantic error plus one lost/extra layer.
  // These fill odd distances (3, 5) that single errors rarely produce,
  // instead of leaving omit-three-layers as the only distance-3 option.
  const baseCandidates = [...byFingerprint.values()];
  let combos = 0;
  for (const candidate of baseCandidates) {
    if (combos >= 48) break;
    if (candidate.distance !== 2 && candidate.distance !== 4) continue;
    const family = candidate.mutation.split(":")[0]!;
    if (family.startsWith("omit-") && family.endsWith("layers")) continue;
    for (const hole of candidate.holes.slice(0, 3)) {
      add(
        candidate.holes.filter((other) => pointKey(other) !== pointKey(hole)),
        `${family}+omit-layer`,
      );
      combos += 1;
    }
    if (folds.length > 0 && candidate.holes.length > 0) {
      add(
        [...candidate.holes, reflectPoint(candidate.holes[0]!, folds[0]!.line)],
        `${family}+extra-layer`,
      );
      combos += 1;
    }
  }

  return [...byFingerprint.values()];
};

/**
 * Fill the band's distance slots from the semantic pool. Slots are
 * filled most-constrained first with backtracking; candidates are
 * preferred when they use a mutation family not already present and sit
 * at least distance 2 from the other chosen distractors. Returns
 * undefined when the pool cannot fill the slots (the caller then
 * rejection-samples a fresh question rather than relaxing the band).
 */
const selectDistractors = (
  pool: readonly DistractorCandidate[],
  slots: readonly (readonly [number, number])[],
  random: RandomSource,
  targetDistance: number,
): readonly DistractorCandidate[] | undefined => {
  const orderedSlots = slots
    .map((slot, index) => ({ slot, index }))
    .sort((a, b) => (a.slot[1] - a.slot[0]) - (b.slot[1] - b.slot[0]));
  const shuffled = random.fork("pool-order").shuffle(pool);
  const chosen: DistractorCandidate[] = [];
  const usedFamilies = new Set<string>();
  let nodes = 0;
  const visit = (slotIndex: number): boolean => {
    if (slotIndex === orderedSlots.length) return true;
    if (nodes > 4000) return false;
    const [min, max] = orderedSlots[slotIndex]!.slot;
    const familyCounts = new Map<string, number>();
    const options = shuffled
      .filter((candidate) => candidate.distance >= min && candidate.distance <= max
        && !chosen.includes(candidate))
      // Cap options per mutation family so subset families (omit-two-
      // layers has many near-identical candidates) cannot crowd out the
      // other semantic errors by sheer count.
      .filter((candidate) => {
        const family = candidate.mutation.split(":")[0]!;
        const count = familyCounts.get(family) ?? 0;
        familyCounts.set(family, count + 1);
        return count < 3;
      })
      .sort((a, b) => {
        const familyScore = (candidate: DistractorCandidate): number =>
          usedFamilies.has(candidate.mutation.split(":")[0]!) ? 1 : 0;
        const separationScore = (candidate: DistractorCandidate): number =>
          chosen.some((other) => patternDistance(other.holes, candidate.holes) < 2) ? 1 : 0;
        return familyScore(a) - familyScore(b)
          || separationScore(a) - separationScore(b)
          || Math.abs(a.distance - targetDistance)
            - Math.abs(b.distance - targetDistance);
      });
    for (const candidate of options) {
      nodes += 1;
      const family = candidate.mutation.split(":")[0]!;
      const familyWasUsed = usedFamilies.has(family);
      chosen.push(candidate);
      usedFamilies.add(family);
      if (visit(slotIndex + 1)) return true;
      chosen.pop();
      if (!familyWasUsed) usedFamilies.delete(family);
      if (nodes > 4000) return false;
    }
    return false;
  };
  return visit(0) ? chosen : undefined;
};

interface PunchPlan {
  readonly punches: readonly Vec2[];
  readonly holes: readonly Vec2[];
  readonly distractors: readonly DistractorCandidate[];
}

/**
 * Punch combinations for one fold program that land the final hole
 * count inside the band range and admit a full set of in-band semantic
 * distractors. Half-hole placement follows the band probability: when
 * the plan calls for a half-hole, exactly one punch sits on a crease
 * (mirror-completing to a complete hole on unfolding).
 */
const planPunches = (
  program: SelectedFoldProgram,
  difficulty: PaperDifficultyBand,
  random: RandomSource,
): PunchPlan | undefined => {
  const spec = PAPER_DIFFICULTY_SPECS[difficulty];
  const punchCount = weightedCount(
    random.fork("punch-count"),
    spec.punchCountWeights,
  );
  const useHalfHole = program.halfHoleLocations.length > 0
    && random.fork("half-hole").chance(spec.halfHoleProbability);
  const interior = program.locations;
  const half = program.halfHoleLocations;
  const combos: Vec2[][] = [];
  const combine = (
    pools: readonly (readonly Vec2[])[],
    picked: Vec2[],
  ): void => {
    if (pools.length === 0) {
      combos.push([...picked]);
      return;
    }
    for (const point of pools[0]!) {
      if (picked.some((other) => pointKey(other) === pointKey(point))) continue;
      picked.push(point);
      combine(pools.slice(1), picked);
      picked.pop();
    }
  };
  if (useHalfHole) {
    combine(
      [half, ...Array.from({ length: punchCount - 1 }, () => interior)],
      [],
    );
  } else if (interior.length >= punchCount) {
    combine(Array.from({ length: punchCount }, () => interior), []);
  } else {
    // Not enough interior cells for the sampled punch count: a half-hole
    // placement is the only way to place every punch on this program.
    combine(
      [half, ...Array.from({ length: punchCount - 1 }, () => interior)],
      [],
    );
  }
  const [holeMin, holeMax] = spec.targetHoleRange;
  const viable = random.fork("combo-order").shuffle(combos)
    .flatMap((punches) => {
      try {
        const holes = unfoldPunches(punchState(program.folded, punches));
        return holes.length >= holeMin && holes.length <= holeMax
          ? [{ punches, holes }]
          : [];
      } catch {
        return [];
      }
    });
  const includeDistanceOne = spec.distanceSlotsWithDistanceOne !== undefined
    && random.fork("distance-one").chance(spec.distanceOneProbability);
  const slots = includeDistanceOne
    ? spec.distanceSlotsWithDistanceOne!
    : spec.distanceSlots;
  // Bounded distractor search per program: a few punch placements are
  // tried before the whole program is rejection-sampled away.
  for (const [index, candidate] of viable.slice(0, 8).entries()) {
    const pool = semanticDistractorPool(
      program.folds,
      program.folded,
      candidate.punches,
      candidate.holes,
    );
    const distractors = selectDistractors(
      pool,
      slots,
      random.fork(`distractors-${index}`),
      ({ 1: 6, 2: 4, 3: 3.5, 4: 2.5, 5: 2 } as const)[difficulty],
    );
    if (distractors !== undefined) {
      return { punches: candidate.punches, holes: candidate.holes, distractors };
    }
  }
  return undefined;
};

const MAX_GENERATION_ATTEMPTS = 64;

export const generatePaperFoldingQuestion = (
  seed: string,
  difficulty: PaperDifficultyBand = 3,
): PaperFoldingQuestion => {
  const spec = PAPER_DIFFICULTY_SPECS[difficulty];
  const random = createRandomSource(seed);
  // Rejection sampling against the band contract (fold/punch counts,
  // hole range, distractor distance slots). Bounded: after
  // MAX_GENERATION_ATTEMPTS the generator throws instead of silently
  // returning an off-band question.
  for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
    const attemptRandom = random.fork(`attempt-${attempt}`);
    const foldCount = weightedCount(
      attemptRandom.fork("fold-count"),
      spec.foldCountWeights,
    );
    const folds = tryCreateFoldProgram(
      attemptRandom.fork("folds"),
      difficulty,
      foldCount,
    );
    if (folds === undefined) continue;
    const folded = folds.reduce(applyFold, createInitialFoldState());
    const locations = [...new Map(folded.layers.map(({ currentCenter }) => [
      pointKey(currentCenter),
      currentCenter,
    ])).values()].filter((point) => folds.every(({ line }) =>
      Math.abs(signedDistanceFromFold(point, line)) > 0.1));
    const halfHoleLocations = difficulty >= 2
      ? halfHoleCandidates(folds, folded)
      : [];
    if (locations.length === 0 && halfHoleLocations.length === 0) continue;
    const plan = planPunches(
      { folds, folded, locations, halfHoleLocations },
      difficulty,
      attemptRandom.fork("punches"),
    );
    if (plan === undefined) continue;
    const { punches, holes: correctHoles, distractors } = plan;
    const punched = punchState(folded, punches);
    const correctFingerprint = patternFingerprint(correctHoles);
    const rawChoices = [
      { holes: correctHoles, fingerprint: correctFingerprint },
      ...distractors.map(({ holes, mutation }) => ({
        holes,
        mutation,
        fingerprint: patternFingerprint(holes),
      })),
    ];
    const shuffled = attemptRandom.fork("choice-order").shuffle(rawChoices);
    const choices: PaperFoldingChoice[] = shuffled.map((choice, index) => {
      const common = {
        holes: choice.holes,
        fingerprint: choice.fingerprint,
        svg: renderHolePattern(choice.holes, `Paper folding choice ${String.fromCharCode(65 + index)}`),
      };
      return "mutation" in choice ? { ...common, mutation: choice.mutation } : common;
    });
    const correctChoiceIndex = choices.findIndex(
      ({ fingerprint }) => fingerprint === correctFingerprint,
    );
    const questionFingerprint = fingerprint64(
      canonicalStringify({ folds, punches } as unknown as JsonValue),
    );
    const foldKinds = folds.map(foldKindOf);
    const partialFoldCount = foldKinds.filter((kind) => kind === "partial").length;
    const peelBackCount = foldKinds.filter((kind) => kind === "peel-back").length;
    const halfHoleCount = punches.filter((point) =>
      classifyPunch(folds, point) === "half-hole").length;
    const actualDistances = distractors
      .map(({ distance }) => distance)
      .sort((a, b) => a - b);
    const medianDistance = (actualDistances[1]! + actualDistances[2]!) / 2;
    const difficultyComponents: PaperDifficultyComponents = {
      foldCount: folds.length,
      foldKinds,
      punchCount: punches.length,
      holeCount: correctHoles.length,
      targetHoleRange: spec.targetHoleRange,
      distractorDistanceBand: spec.distractorDistanceBand,
      actualDistances,
      distractorMutations: choices.flatMap((choice, index) =>
        index === correctChoiceIndex ? [] : [choice.mutation ?? "unknown"]),
      partialFoldCount,
      peelBackCount,
      halfHoleCount,
    };
    // Score derived from measured components; nearer distractors
    // (smaller median distance) are harder. Not the band label.
    const difficultyScore = deriveDifficultyScore([
      { value: difficultyRamp(folds.length, 1, 3), weight: 2 },
      { value: difficultyRamp(punches.length, 1, 2) },
      { value: difficultyRamp(correctHoles.length, 2, 12) },
      { value: difficultyRamp(partialFoldCount + peelBackCount + halfHoleCount, 0, 3) },
      { value: 1 - difficultyRamp(medianDistance, 1, 6), weight: 2 },
    ]);
    const base: PaperFoldingQuestion = {
      id: `paper-folding-${fingerprint64(`${seed}:${difficulty}:${questionFingerprint}`)}`, // batch 6: seed+band in id (same seed D4/D5 must not collide)
      engineVersion: ENGINE_VERSION,
    schemaVersion: QUESTION_SCHEMA_VERSION,
      type: "paper-folding",
      seed,
      templateId: `state-valid-${folds.map(({ id }) => id).join("-")}`,
      templateVersion: 5,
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
        punchLayers: Object.fromEntries(
          punched.punches.map(({ id, sourceLayerIds }) => [id, sourceLayerIds]),
        ),
        finalHoles: correctHoles,
      },
      difficulty: {
        ...difficultyScore,
        band: difficulty,
        components: {
          foldCount: folds.length,
          punchCount: punches.length,
          holeCount: correctHoles.length,
          partialFoldCount,
          peelBackCount,
          halfHoleCount,
          distractorDistanceMedian: medianDistance,
          distractorDistanceMin: actualDistances[0]!,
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
        difficultyComponents,
      },
    };
    const validation = validatePaperFoldingQuestion(base);
    if (!validation.passed) {
      throw new Error(`Paper folding validation failed: ${validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).join(", ")}`);
    }
    return { ...base, validation: { passed: true, checks: validation.checks } };
  }
  throw new Error(
    `Could not generate an in-band paper-folding question for seed ${seed} `
    + `at difficulty ${difficulty} after ${MAX_GENERATION_ATTEMPTS} attempts`,
  );
};
