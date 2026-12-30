import type { FoldKind } from "./types.js";

export type PaperDifficultyBand = 1 | 2 | 3 | 4 | 5;

/**
 * Batch-5 difficulty contract for paper folding.
 *
 * Difficulty is defined by measurable components, not by fold count alone:
 * - the symmetric-difference distance between each distractor hole set and
 *   the correct hole set (the primary axis: easy bands keep distractors far
 *   from the answer, hard bands force near-miss semantic errors);
 * - fold count / fold kinds (partial, peel-back), punch count, half-hole
 *   rate, and the final hole count, all kept inside per-band ranges.
 *
 * The generator rejection-samples whole questions against this contract
 * (bounded attempts, then it throws — there is no silent fallback to an
 * easier question), and the validator re-checks the recorded
 * `metadata.difficultyComponents` against the same table.
 */
export interface PaperDifficultySpec {
  /** Weighted fold-count choices: [count, weight] pairs. */
  readonly foldCountWeights: readonly (readonly [number, number])[];
  /** Weighted punch-count choices: [count, weight] pairs. */
  readonly punchCountWeights: readonly (readonly [number, number])[];
  /** Inclusive range for the final (correct) hole count. */
  readonly targetHoleRange: readonly [number, number];
  /**
   * Overall allowed distractor distance range plus the preferred range
   * most distractors must land in (see `paperDistanceBandSatisfied`).
   */
  readonly distractorDistanceBand: {
    readonly min: number;
    readonly max: number;
    readonly preferredMin: number;
    readonly preferredMax: number;
  };
  /**
   * Per-distractor target distance slots [min, max] the generator fills.
   * Band 5 has two slot sets: with probability `distanceOneProbability`
   * one slot is exactly distance 1 (a single missing/extra hole), which
   * puts distance-1 distractors at roughly that probability / 4 of all
   * band-5 distractors.
   */
  readonly distanceSlots: readonly (readonly [number, number])[];
  readonly distanceSlotsWithDistanceOne?: readonly (readonly [number, number])[];
  readonly distanceOneProbability: number;
  /** Per-candidate selection weight for partial folds (0 = never). */
  readonly partialFoldWeight: number;
  /** Per-candidate selection weight for peel-back folds (0 = never). */
  readonly peelBackWeight: number;
  /** Probability a punch is placed as a half-hole when one is available. */
  readonly halfHoleProbability: number;
}

export const PAPER_DIFFICULTY_SPECS: Readonly<
  Record<PaperDifficultyBand, PaperDifficultySpec>
> = {
  // Easy: few folds, few holes, distractors far from the answer
  // (at least three of four at distance >= 4, none closer than 3).
  1: {
    foldCountWeights: [[1, 0.55], [2, 0.45]],
    punchCountWeights: [[1, 1]],
    targetHoleRange: [2, 4],
    distractorDistanceBand: { min: 3, max: 10, preferredMin: 4, preferredMax: 10 },
    distanceSlots: [[4, 10], [4, 10], [4, 10], [3, 10]],
    distanceOneProbability: 0,
    partialFoldWeight: 0,
    peelBackWeight: 0,
    halfHoleProbability: 0,
  },
  // Every distractor at distance >= 3; partial folds and half-holes appear.
  2: {
    foldCountWeights: [[2, 1]],
    punchCountWeights: [[1, 0.8], [2, 0.2]],
    targetHoleRange: [3, 6],
    distractorDistanceBand: { min: 3, max: 6, preferredMin: 3, preferredMax: 5 },
    distanceSlots: [[3, 5], [3, 5], [3, 5], [3, 5]],
    distanceOneProbability: 0,
    partialFoldWeight: 0.1,
    peelBackWeight: 0,
    halfHoleProbability: 0.12,
  },
  // Distances concentrated at 3-4; peel-back joins partial/half-hole.
  3: {
    foldCountWeights: [[2, 0.45], [3, 0.55]],
    punchCountWeights: [[1, 0.6], [2, 0.4]],
    targetHoleRange: [3, 8],
    distractorDistanceBand: { min: 2, max: 5, preferredMin: 3, preferredMax: 4 },
    distanceSlots: [[3, 4], [3, 4], [3, 4], [2, 5]],
    distanceOneProbability: 0,
    partialFoldWeight: 0.16,
    peelBackWeight: 1.2,
    halfHoleProbability: 0.4,
  },
  // Distances concentrated at 2-3, never 1; mostly three folds with
  // frequent partial/peel-back/half-hole features.
  4: {
    foldCountWeights: [[2, 0.2], [3, 0.8]],
    punchCountWeights: [[1, 0.35], [2, 0.65]],
    targetHoleRange: [4, 10],
    distractorDistanceBand: { min: 2, max: 4, preferredMin: 2, preferredMax: 3 },
    distanceSlots: [[2, 3], [2, 3], [2, 3], [2, 4]],
    distanceOneProbability: 0,
    partialFoldWeight: 0.22,
    peelBackWeight: 1.6,
    halfHoleProbability: 0.45,
  },
  // Hardest: always three folds, highest partial/peel-back/half-hole
  // rates, hole count controlled to 4-10 (never a full 16-hole sheet),
  // distances concentrated at 2 with a real distance-1 near miss in
  // about 75% of questions (~19% of distractors).
  5: {
    foldCountWeights: [[3, 1]],
    punchCountWeights: [[1, 0.25], [2, 0.75]],
    targetHoleRange: [4, 10],
    distractorDistanceBand: { min: 1, max: 3, preferredMin: 2, preferredMax: 2 },
    distanceSlots: [[2, 2], [2, 2], [2, 2], [2, 3]],
    distanceSlotsWithDistanceOne: [[1, 1], [2, 2], [2, 2], [2, 3]],
    distanceOneProbability: 0.75,
    partialFoldWeight: 0.3,
    peelBackWeight: 2.2,
    halfHoleProbability: 0.5,
  },
};

/**
 * Whether a set of four distractor distances satisfies the band contract:
 * every distance inside the overall band and the preferred-range quota
 * met. This is the exact predicate the validator applies; the generator's
 * distance slots are constructed to imply it.
 */
export const paperDistanceBandSatisfied = (
  band: PaperDifficultyBand,
  distances: readonly number[],
): boolean => {
  if (distances.length !== 4) return false;
  const spec = PAPER_DIFFICULTY_SPECS[band].distractorDistanceBand;
  if (!distances.every((distance) => distance >= spec.min && distance <= spec.max)) {
    return false;
  }
  const inPreferred = distances.filter((distance) =>
    distance >= spec.preferredMin && distance <= spec.preferredMax).length;
  switch (band) {
    case 1:
      // At least three of four at distance >= 4 ("mostly >= 4").
      return inPreferred >= 3;
    case 2:
      // All >= 3 is already enforced by the overall band.
      return true;
    case 3:
    case 4:
      // At least three of four inside the preferred range.
      return inPreferred >= 3;
    case 5:
      // Mostly exactly 2, at most one distance-1 near miss.
      return inPreferred >= 2
        && distances.filter((distance) => distance === 1).length <= 1;
    default:
      return band satisfies never;
  }
};

/** Recorded in `metadata.difficultyComponents` on every generated question. */
export interface PaperDifficultyComponents {
  readonly foldCount: number;
  readonly foldKinds: readonly FoldKind[];
  readonly punchCount: number;
  readonly holeCount: number;
  readonly targetHoleRange: readonly [number, number];
  readonly distractorDistanceBand: {
    readonly min: number;
    readonly max: number;
    readonly preferredMin: number;
    readonly preferredMax: number;
  };
  /** Distractor distances to the correct hole set, sorted ascending. */
  readonly actualDistances: readonly number[];
  /** Semantic error family of each distractor, in choice order. */
  readonly distractorMutations: readonly string[];
  readonly partialFoldCount: number;
  readonly peelBackCount: number;
  readonly halfHoleCount: number;
}
