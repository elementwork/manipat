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
  ANGLE_DIFFICULTY_SPECS,
  ANGLE_STRATUM_CENTER_RANGE,
  angleStratumForMean,
  armLengthCorrelation,
  type AngleDifficultyBand,
  type AngleDifficultySpec,
  type AngleStratum,
} from "./difficulty.js";
import { ANGLE_ITEM_CENTERS, renderAnglePrompt } from "./render.js";
import {
  isAngleChoiceSetIdentifiable,
  kendallDistance,
  measureAngleDegrees,
  rankAngles,
} from "./solver.js";
import type { AngleChoice, AngleItem, AngleQuestion } from "./types.js";
import { validateAngleQuestion } from "./validator.js";

const endpoint = (vertex: Vec2, degrees: number, length: number): Vec2 => {
  const radians = degrees * Math.PI / 180;
  return [vertex[0] + Math.cos(radians) * length, vertex[1] + Math.sin(radians) * length];
};

const permutations = (values: readonly number[]): readonly (readonly number[])[] => {
  if (values.length <= 1) return [values];
  return values.flatMap((value, index) =>
    permutations(values.filter((_, other) => other !== index))
      .map((rest) => [value, ...rest]));
};

/**
 * Sample three distractor orders from the Kendall distance 1-2 pool around the
 * correct order. A triple is admitted only when it mixes at least one
 * distance-1 near miss with at least one distance-2 order and the resulting
 * four-choice set is not identifiable from the set alone (no unique star
 * centre and no unique plausible centre; see solver). The old construction —
 * correct order plus all three adjacent swaps — always made the correct order
 * the unique star centre, so the answer could be read off the options.
 */
const sampleDistractorOrders = (
  correctOrder: readonly number[],
  random: RandomSource,
): readonly (readonly number[])[] => {
  const pool = permutations(correctOrder)
    .map((order) => ({ order, distance: kendallDistance(correctOrder, order) }))
    .filter(({ distance }) => distance === 1 || distance === 2);
  const admissible: (readonly (readonly number[])[])[] = [];
  for (let first = 0; first < pool.length; first += 1) {
    for (let second = first + 1; second < pool.length; second += 1) {
      for (let third = second + 1; third < pool.length; third += 1) {
        const triple = [pool[first]!, pool[second]!, pool[third]!];
        const distances = triple.map(({ distance }) => distance);
        if (!distances.includes(1) || !distances.includes(2)) continue;
        const orders = triple.map(({ order }) => order);
        if (isAngleChoiceSetIdentifiable([correctOrder, ...orders])) continue;
        admissible.push(orders);
      }
    }
  }
  if (admissible.length === 0) {
    throw new Error("No non-identifiable angle distractor set exists");
  }
  return random.fork("distractor-set").pick(admissible);
};

const sampleStratum = (
  spec: AngleDifficultySpec,
  random: RandomSource,
): AngleStratum => {
  const entries = Object.entries(spec.stratumWeights)
    .filter(([, weight]) => weight > 0) as readonly (readonly [AngleStratum, number])[];
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let draw = random.fork("angle-stratum").float(0, total);
  for (const [stratum, weight] of entries) {
    draw -= weight;
    if (draw <= 0) return stratum;
  }
  return entries[entries.length - 1]![0];
};

interface RankedMeasure {
  readonly angleDegrees: number;
  /** 0 = smallest of the four, 3 = largest. */
  readonly rank: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Draw ray lengths for the four measures, independently of measure
 * and rank (see difficulty.ts: any systematic arm component or
 * correlation-cap conditioning is a learnable answer signal).
 * Uniform noise around a fixed centre plus a per-item asymmetry
 * between the two rays. The bounded redraw loop is retained as a
 * guard on the spec cap; with cap 1 it always accepts the first
 * draw, so no conditioning bias is introduced.
 */
const MAX_ARM_ATTEMPTS = 64;

const sampleRayLengths = (
  measures: readonly RankedMeasure[],
  spec: AngleDifficultySpec,
  random: RandomSource,
): {
  readonly rayLengths: readonly (readonly [number, number])[];
  readonly attempts: number;
} => {
  const [minRay, maxRay] = spec.rayLengthRange;
  for (let attempt = 0; attempt < MAX_ARM_ATTEMPTS; attempt += 1) {
    const rayLengths = measures.map(({ angleDegrees, rank }, index) => {
      const itemRandom = random.fork(`arm-${attempt}-${index}`);
      const systematic = 37
        - spec.armAbsoluteSpan * (angleDegrees - 85) / 160
        - spec.armRankSpan * (rank - 1.5) / 3;
      const meanArm = clamp(
        systematic + itemRandom.float(-spec.armNoiseHalfWidth, spec.armNoiseHalfWidth),
        minRay + 2,
        maxRay - 1,
      );
      const asymmetry = itemRandom.float(-4, 4);
      return [
        clamp(meanArm + asymmetry, minRay, maxRay),
        clamp(meanArm - asymmetry, minRay, maxRay),
      ] as const;
    });
    const correlation = armLengthCorrelation(measures.map(({ angleDegrees }, index) => ({
      angleDegrees,
      rayLengths: rayLengths[index]!,
    })));
    if (correlation <= spec.armCorrelationCap) {
      return { rayLengths, attempts: attempt + 1 };
    }
  }
  throw new Error("Could not sample arm lengths inside the difficulty band");
};

export const generateAngleQuestion = (
  seed: string,
  difficulty: AngleDifficultyBand = 3,
): AngleQuestion => {
  const random = createRandomSource(seed);
  const spec = ANGLE_DIFFICULTY_SPECS[difficulty];
  // Every adjacent gap is sampled inside the band range (independent
  // draws, so no arithmetic-progression cue); the band floor is a hard
  // floor — difficulty never comes from compressing gaps below it.
  const gapRandom = random.fork("angle-gaps");
  const gaps = Array.from({ length: 3 }, () =>
    gapRandom.float(spec.gapBandDeg[0], spec.gapBandDeg[1]));
  const totalSpread = gaps.reduce((sum, value) => sum + value, 0);
  // The cluster centre is sampled inside the chosen stratum's range;
  // centre ranges are wide enough that the whole cluster stays inside
  // (roughly) 8-165 degrees at every band without clamping.
  const stratum = sampleStratum(spec, random);
  const centerRange = ANGLE_STRATUM_CENTER_RANGE[stratum];
  const center = random.fork("angles-center").float(centerRange[0], centerRange[1]);
  const start = center - totalSpread / 2;
  const rankedMeasures: readonly RankedMeasure[] = [
    { angleDegrees: start, rank: 0 },
    { angleDegrees: start + gaps[0]!, rank: 1 },
    { angleDegrees: start + gaps[0]! + gaps[1]!, rank: 2 },
    { angleDegrees: start + totalSpread, rank: 3 },
  ];
  const shuffledMeasures = random.fork("item-order").shuffle(rankedMeasures);
  const { rayLengths, attempts: armSamplingAttempts } =
    sampleRayLengths(shuffledMeasures, spec, random);
  const items: AngleItem[] = shuffledMeasures.map(({ angleDegrees }, index) => {
    const itemRandom = random.fork(`item-${index}`);
    // Vertices use the render layout's cell centres so the stored geometry is
    // exactly what is drawn (see render.ts for the isolation guarantee).
    const vertex = ANGLE_ITEM_CENTERS[index] ?? ANGLE_ITEM_CENTERS[0]!;
    // Full-circle rotation at every band; the layout's cell clearance
    // keeps every rotation isolated (ray cap 48, cell half-width 54).
    const rotationDegrees = itemRandom.float(
      spec.rotationRangeDeg[0],
      spec.rotationRangeDeg[1],
    );
    const lengths = rayLengths[index]!;
    return {
      id: index + 1,
      vertex,
      rayA: endpoint(vertex, rotationDegrees, lengths[0]),
      rayB: endpoint(vertex, rotationDegrees + angleDegrees, lengths[1]),
      angleDegrees,
      rotationDegrees,
      rayLengths: lengths,
    };
  });
  const correctOrder = rankAngles(items);
  const rawChoices: AngleChoice[] = [
    { order: correctOrder },
    ...sampleDistractorOrders(correctOrder, random).map((order) => ({ order })),
  ];
  const choices = random.fork("choice-order").shuffle(rawChoices);
  const correctChoiceIndex = choices.findIndex(({ order }) =>
    order.every((id, index) => id === correctOrder[index]));
  const itemFingerprint = fingerprint64(canonicalStringify(items as unknown as JsonValue));
  const sortedMeasures = rankedMeasures.map(({ angleDegrees }) => angleDegrees);
  const meanAngleDegrees =
    sortedMeasures.reduce((sum, value) => sum + value, 0) / sortedMeasures.length;
  const actualStratum = angleStratumForMean(meanAngleDegrees);
  const minimumGapDegrees = Math.min(...gaps);
  const medianGapDegrees = [...gaps].sort((a, b) => a - b)[1]!;
  const correlationActual = armLengthCorrelation(items);
  const obtuseFraction =
    sortedMeasures.filter((angle) => angle > 90).length / sortedMeasures.length;
  const difficultyComponents = {
    band: difficulty,
    gapBandDeg: [...spec.gapBandDeg],
    gapsDeg: [...gaps],
    minimumGapDegrees,
    medianGapDegrees,
    armLengthCorrelationTarget: spec.armLengthCorrelationTarget,
    armLengthCorrelationActual: correlationActual,
    armCorrelationCap: spec.armCorrelationCap,
    rotationRangeDeg: [...spec.rotationRangeDeg],
    angleStratum: actualStratum,
    angleRangeDeg: [sortedMeasures[0]!, sortedMeasures[3]!],
    meanAngleDegrees,
    obtuseFraction,
    armSamplingAttempts,
    // Construction guarantees the band; nothing is ever downgraded.
    downgradedFrom: null,
  };
  const base: AngleQuestion = {
    id: `angle-${fingerprint64(`${seed}:${difficulty}:${itemFingerprint}`)}`, // batch 6: seed+band in id (same seed D4/D5 must not collide)
    engineVersion: ENGINE_VERSION,
    schemaVersion: QUESTION_SCHEMA_VERSION,
    type: "angle",
    seed,
    templateId: "angle-ranking-v3",
    templateVersion: 3,
    prompt: { items, svg: renderAnglePrompt(items) },
    choices,
    correctChoiceIndex,
    explanation: {
      type: "angle",
      measuredDegrees: Object.fromEntries(items.map((item) => [String(item.id), measureAngleDegrees(item)])),
      orderSmallestToLargest: correctOrder,
    },
    difficulty: {
      // Score derived from measured gaps (smaller gap = harder), not the
      // band label (re-audit P2-15).
      ...deriveDifficultyScore([
        { value: 1 - difficultyRamp(medianGapDegrees, 2, 14), weight: 2 },
        { value: 1 - difficultyRamp(minimumGapDegrees, 2, 14) },
        { value: obtuseFraction },
      ]),
      band: difficulty,
      components: {
        minimumGapDegrees,
        medianGapDegrees,
        armLengthCorrelationActual: correlationActual,
        meanAngleDegrees,
        obtuseFraction,
      },
    },
    validation: { passed: false, checks: [] },
    fingerprints: { items: itemFingerprint },
    metadata: { minimumGapDegrees, difficultyComponents },
  };
  const validation = validateAngleQuestion(base);
  if (!validation.passed) throw new Error("Generated angle question failed validation");
  return { ...base, validation: { passed: true, checks: validation.checks } };
};
