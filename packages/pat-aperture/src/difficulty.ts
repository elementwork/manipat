import type { ApertureDistractorKind } from "./types.js";

export type ApertureDifficultyBand = 1 | 2 | 3 | 4 | 5;

/**
 * Batch-5 difficulty contract for Keyhole / Aperture (audit §6.1, §10
 * batch 5). Difficulty is no longer "same distractors, harder template
 * pool": every component below is sampled or selected inside its band,
 * recorded in `metadata.difficultyComponents`, and re-checked by the
 * validator against this table and the drawn geometry.
 *
 * - `perturbationPctRange`: magnitude (percent) of the single parameter
 *   a distractor perturbs — overall width/height, top/base width, side
 *   height, protrusion length, notch depth, feature shift, tab size,
 *   truncation. Band 5 perturbs by only 3-7%, band 1 by 20-30%, so a
 *   band-5 wrong opening is a single-parameter near miss and a band-1
 *   wrong opening is visibly different. (Geometric effect per kind is
 *   scaled from the drawn percentage in distractors.ts; the drawn
 *   percentage itself is what is recorded and band-checked.)
 * - `similarityBand`: target band for the *median* distractor
 *   similarity, where similarity is the centroid-aligned raster IoU
 *   (intersection over union) of the distractor outline with the
 *   correct outline, measured before presentation rotation
 *   (`silhouetteSimilarity` in distractors.ts). Selection prefers
 *   distractor sets whose median IoU lands in the band; this replaces
 *   the old greedy maximin "pick the least similar" rule, which made
 *   every band's distractors eliminable at a glance.
 * - `minContourSeparation`: smallest contour distance (fraction of
 *   outline diameter) at which two outlines still count as
 *   meaningfully different. It shrinks with band so 3-7% band-5
 *   perturbations are admissible, while staying well above print
 *   resolution (3% of an ~90-unit outline is ~2.7 model units).
 * - `minTargetComplexity`: silhouette complexity floor for the correct
 *   outline. There is no silent fallback below it: a seed whose every
 *   principal projection is too simple for the band is rejected.
 * - `inversionRate` / `pictorialInvertedRate`: probability the correct
 *   entry direction is an inversion (-X/-Y/-Z, object entering from the
 *   opposite side) and the pictorial is presented upside down. Both
 *   rise with band; band 1 mostly uses standard entry directions.
 * - `minSingleParameterDistractors` / `maxSingleParameterDistractors`:
 *   floor and ceiling on single-parameter proportion near misses among
 *   the four distractors. Bands 4-5 may use all four (re-audit §9
 *   literal 4/4, matching eruditionprep's all-single-parameter
 *   distractor sets) with a floor of two; band 1 uses visibly
 *   different semantic errors with at most one proportion miss.
 * - `kindWeights`: selection preference per distractor family.
 *   Wrong-projection and non-principal silhouettes (grossly different
 *   outlines) fade out at the top bands; single-parameter near misses
 *   take over. Rotation/mirror variants are never distractors at any
 *   band (2026-12-30 equivalence decision).
 */
export interface ApertureDifficultySpec {
  readonly perturbationPctRange: readonly [number, number];
  readonly similarityBand: readonly [number, number];
  readonly minContourSeparation: number;
  readonly minTargetComplexity: number;
  readonly inversionRate: number;
  readonly pictorialInvertedRate: number;
  readonly minSingleParameterDistractors: number;
  readonly maxSingleParameterDistractors: number;
  readonly kindWeights: Readonly<Record<ApertureDistractorKind, number>>;
}

export const APERTURE_DIFFICULTY_SPECS: Readonly<
  Record<ApertureDifficultyBand, ApertureDifficultySpec>
> = {
  1: {
    perturbationPctRange: [20, 30],
    similarityBand: [0.58, 0.78],
    minContourSeparation: 0.035,
    minTargetComplexity: 4,
    inversionRate: 0.15,
    pictorialInvertedRate: 0.1,
    minSingleParameterDistractors: 0,
    maxSingleParameterDistractors: 1,
    kindWeights: {
      "protrusion-added": 1,
      "protrusion-removed": 1,
      "feature-shift": 0.8,
      "single-parameter-proportion": 0.4,
      "non-principal-silhouette": 0.4,
      "wrong-projection": 1,
      concavity: 0.8,
    },
  },
  2: {
    perturbationPctRange: [15, 22],
    similarityBand: [0.7, 0.86],
    minContourSeparation: 0.03,
    minTargetComplexity: 5,
    inversionRate: 0.25,
    pictorialInvertedRate: 0.18,
    minSingleParameterDistractors: 1,
    maxSingleParameterDistractors: 2,
    kindWeights: {
      "protrusion-added": 1,
      "protrusion-removed": 1,
      "feature-shift": 0.9,
      "single-parameter-proportion": 0.8,
      "non-principal-silhouette": 0.5,
      "wrong-projection": 0.8,
      concavity: 0.8,
    },
  },
  3: {
    perturbationPctRange: [10, 15],
    similarityBand: [0.78, 0.9],
    minContourSeparation: 0.024,
    minTargetComplexity: 6,
    inversionRate: 0.35,
    pictorialInvertedRate: 0.25,
    minSingleParameterDistractors: 1,
    maxSingleParameterDistractors: 2,
    kindWeights: {
      "protrusion-added": 0.9,
      "protrusion-removed": 1,
      "feature-shift": 1,
      "single-parameter-proportion": 1.2,
      "non-principal-silhouette": 0.6,
      "wrong-projection": 0.5,
      concavity: 0.8,
    },
  },
  4: {
    perturbationPctRange: [6, 10],
    similarityBand: [0.85, 0.94],
    minContourSeparation: 0.017,
    minTargetComplexity: 7,
    inversionRate: 0.45,
    pictorialInvertedRate: 0.33,
    minSingleParameterDistractors: 2,
    maxSingleParameterDistractors: 4,
    kindWeights: {
      "protrusion-added": 0.8,
      "protrusion-removed": 0.9,
      "feature-shift": 1.1,
      "single-parameter-proportion": 1.7,
      "non-principal-silhouette": 0.5,
      "wrong-projection": 0.3,
      concavity: 0.8,
    },
  },
  5: {
    perturbationPctRange: [3, 7],
    similarityBand: [0.89, 0.97],
    minContourSeparation: 0.011,
    minTargetComplexity: 8,
    inversionRate: 0.5,
    pictorialInvertedRate: 0.4,
    minSingleParameterDistractors: 2,
    maxSingleParameterDistractors: 4,
    kindWeights: {
      "protrusion-added": 0.7,
      "protrusion-removed": 0.9,
      "feature-shift": 1.2,
      "single-parameter-proportion": 2.2,
      "non-principal-silhouette": 0.4,
      "wrong-projection": 0.15,
      concavity: 0.8,
    },
  },
};

/**
 * Recorded in `metadata.difficultyComponents` on every generated
 * question. Per-choice arrays align with `choices` and are null at the
 * correct index. `similarityBandMet` / `entryDirectionFallback` /
 * `presentationRotationFallback` make every non-silent fallback
 * explicit: when a target could not be met for this seed the flag says
 * so instead of the question silently posing as an in-band item.
 */
export interface ApertureDifficultyComponents {
  readonly band: ApertureDifficultyBand;
  readonly featureCount: number;
  readonly templateFamily: string;
  readonly perturbationBandPct: readonly [number, number];
  readonly perturbationPcts: readonly (number | null)[];
  readonly similarityBand: readonly [number, number];
  readonly distractorSimilarities: readonly (number | null)[];
  readonly medianSimilarity: number;
  readonly similarityBandMet: boolean;
  readonly singleParameterDistractorCount: number;
  readonly fallbackDistractorCount: number;
  readonly entryDirection: string;
  readonly inversion: boolean;
  readonly entryDirectionFallback: boolean;
  readonly targetComplexity: number;
  readonly targetQualityFloorMet: boolean;
  readonly presentationRotationDegrees: readonly number[];
  readonly presentationRotationFallback: boolean;
  readonly pictorialInverted: boolean;
}
