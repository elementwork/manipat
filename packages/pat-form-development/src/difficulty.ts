import type { Vec3 } from "@manipat/core";

export type FormDifficultyBand = 1 | 2 | 3 | 4 | 5;

export type FormSolidFamily =
  | "cube"
  | "triangular-prism"
  | "square-pyramid"
  | "trapezoidal-prism"
  | "house-prism"
  | "profile-prism"
  | "concave-composite";

export type FormDistractorKind =
  | "mirror"
  | "pattern-swap"
  | "pattern-orientation"
  | "geometry-deformation";

/**
 * Batch-5 difficulty contract for form development.
 *
 * Difficulty is defined by measurable components:
 * - deformation magnitude: a geometry-deformation distractor's largest
 *   vertex displacement, expressed as a percentage of half the solid's
 *   largest span (`measureDeformationPct`), so a uniform axis scaling by
 *   p% measures p%. The band shrinks from 20-30% at band 1 to 5-8% at
 *   band 5 — hard items differ from the net solid by a barely-visible
 *   dimension change.
 * - distractor kind ladder: band 1 is dominated by size deformations,
 *   band 3 adds pattern swap/orientation errors, bands 4-5 always carry
 *   the mirror (chirality) error plus a subtle pattern-orientation error.
 *   Each question follows one of the band's kind plans exactly; if a plan
 *   cannot be realized the generator retries a fresh solid (bounded
 *   attempts, then it throws — no silent fallback to an easier plan).
 * - patterned face count and solid-family complexity, both rising with
 *   the band.
 *
 * The validator re-checks `metadata.difficultyComponents` against this
 * table, recomputing deformation percentages from the choice vertices.
 */
export interface FormDifficultySpec {
  /** Inclusive deformation percentage band for deformation distractors. */
  readonly deformationBandPct: readonly [number, number];
  /** Weighted distractor-kind plans: exactly three kinds per question. */
  readonly distractorPlans: readonly {
    readonly kinds: readonly FormDistractorKind[];
    readonly weight: number;
  }[];
  /** Inclusive patterned-face count range. */
  readonly patternedFaceRange: readonly [number, number];
  /** Solid families allowed at this band. */
  readonly solidFamilies: readonly FormSolidFamily[];
}

export const FORM_DIFFICULTY_SPECS: Readonly<
  Record<FormDifficultyBand, FormDifficultySpec>
> = {
  // Size deformation dominates; no mirror error yet.
  1: {
    deformationBandPct: [20, 30],
    distractorPlans: [
      { kinds: ["geometry-deformation", "geometry-deformation", "pattern-orientation"], weight: 0.6 },
      { kinds: ["geometry-deformation", "geometry-deformation", "pattern-swap"], weight: 0.2 },
      { kinds: ["geometry-deformation", "pattern-orientation", "pattern-swap"], weight: 0.2 },
    ],
    patternedFaceRange: [2, 2],
    solidFamilies: ["cube", "triangular-prism", "square-pyramid", "trapezoidal-prism"],
  },
  2: {
    deformationBandPct: [15, 20],
    distractorPlans: [
      { kinds: ["geometry-deformation", "pattern-orientation", "pattern-swap"], weight: 0.5 },
      { kinds: ["geometry-deformation", "geometry-deformation", "pattern-orientation"], weight: 0.25 },
      { kinds: ["geometry-deformation", "pattern-orientation", "mirror"], weight: 0.25 },
    ],
    patternedFaceRange: [2, 3],
    solidFamilies: [
      "cube", "triangular-prism", "square-pyramid",
      "trapezoidal-prism", "house-prism", "concave-composite",
    ],
  },
  // Swap/orientation marking errors take over; deformation shrinks.
  3: {
    deformationBandPct: [11, 15],
    distractorPlans: [
      { kinds: ["pattern-swap", "pattern-orientation", "mirror"], weight: 0.4 },
      { kinds: ["geometry-deformation", "pattern-swap", "pattern-orientation"], weight: 0.4 },
      { kinds: ["mirror", "pattern-orientation", "geometry-deformation"], weight: 0.2 },
    ],
    patternedFaceRange: [3, 3],
    solidFamilies: [
      "cube", "triangular-prism", "square-pyramid", "trapezoidal-prism",
      "house-prism", "profile-prism", "concave-composite",
    ],
  },
  // Mirror always present, paired with a subtle orientation error.
  4: {
    deformationBandPct: [8, 11],
    distractorPlans: [
      { kinds: ["mirror", "pattern-orientation", "pattern-swap"], weight: 0.45 },
      { kinds: ["mirror", "pattern-orientation", "geometry-deformation"], weight: 0.35 },
      { kinds: ["mirror", "pattern-orientation", "pattern-orientation"], weight: 0.2 },
    ],
    patternedFaceRange: [3, 4],
    solidFamilies: [
      "cube", "triangular-prism", "square-pyramid", "trapezoidal-prism",
      "house-prism", "profile-prism", "concave-composite",
    ],
  },
  // Mirror + subtle orientation always; deformation only 5-8% when used.
  5: {
    deformationBandPct: [5, 8],
    distractorPlans: [
      { kinds: ["mirror", "pattern-orientation", "pattern-swap"], weight: 0.4 },
      { kinds: ["mirror", "pattern-orientation", "geometry-deformation"], weight: 0.4 },
      { kinds: ["mirror", "pattern-orientation", "pattern-orientation"], weight: 0.2 },
    ],
    patternedFaceRange: [4, 5],
    solidFamilies: ["cube", "square-pyramid", "house-prism", "profile-prism", "concave-composite"],
  },
};

/** Relative complexity tier per family, for aggregate difficulty checks. */
export const FORM_FAMILY_COMPLEXITY: Readonly<Record<FormSolidFamily, number>> = {
  "cube": 1,
  "triangular-prism": 1,
  "square-pyramid": 2,
  "trapezoidal-prism": 2,
  "house-prism": 3,
  "profile-prism": 4,
  "concave-composite": 5,
};

/**
 * Deformation magnitude of a candidate solid against the source, in
 * percent: largest vertex displacement relative to half the source's
 * largest span. A p% axis scaling measures ~p%; an identical solid
 * measures 0. Vertex order must correspond (it does for every choice).
 */
export const measureDeformationPct = (
  source: readonly Vec3[],
  candidate: readonly Vec3[],
): number => {
  if (source.length === 0 || source.length !== candidate.length) return 0;
  const spans = [0, 1, 2].map((axis) => {
    const values = source.map((vertex) => vertex[axis] ?? 0);
    return Math.max(...values) - Math.min(...values);
  });
  const maxSpan = Math.max(...spans, 1e-9);
  const maxDisplacement = Math.max(...source.map((vertex, index) => {
    const other = candidate[index]!;
    return Math.hypot(
      vertex[0] - other[0],
      vertex[1] - other[1],
      vertex[2] - other[2],
    );
  }));
  return 200 * maxDisplacement / maxSpan;
};

/** Recorded in `metadata.difficultyComponents` on every generated question. */
export interface FormDifficultyComponents {
  readonly deformationBandPct: readonly [number, number];
  /** Measured deformation % of each deformation distractor, sorted. */
  readonly deformationPcts: readonly number[];
  /** Distractor kinds in choice order (correct choice excluded). */
  readonly distractorKinds: readonly FormDistractorKind[];
  readonly patternedFaces: number;
  readonly solidFamily: FormSolidFamily;
  readonly familyComplexity: number;
  /** View quarter-turn of every choice, in choice order. */
  readonly viewQuarterTurns: readonly number[];
  readonly correctViewQuarterTurn: number;
}
