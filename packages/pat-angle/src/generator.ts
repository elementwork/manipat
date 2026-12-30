import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type Vec2,
} from "@manipat/core";
import { ANGLE_ITEM_CENTERS, renderAnglePrompt } from "./render.js";
import {
  isAngleChoiceSetIdentifiable,
  kendallDistance,
  measureAngleDegrees,
  rankAngles,
} from "./solver.js";
import type { AngleChoice, AngleItem, AngleQuestion } from "./types.js";
import { validateAngleQuestion } from "./validator.js";

/** Minimum adjacent separation in degrees for printable DAT-like material. */
const MINIMUM_GAP: Readonly<Record<1 | 2 | 3 | 4 | 5, number>> = {
  1: 9,
  2: 6,
  3: 4,
  4: 3,
  5: 2,
};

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
  random: ReturnType<typeof createRandomSource>,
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

export const generateAngleQuestion = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5 = 3,
): AngleQuestion => {
  const random = createRandomSource(seed);
  const minimumGap = MINIMUM_GAP[difficulty];
  // Independent adjacent gaps avoid the artificial arithmetic-progression cue.
  const gapRandom = random.fork("angle-gaps");
  const gaps = Array.from({ length: 3 }, () => minimumGap * gapRandom.float(1, 1.45));
  const totalSpread = gaps.reduce((sum, value) => sum + value, 0);
  const start = random.fork("angles-start").float(24, Math.max(25, 118 - totalSpread));
  const measures = [
    start,
    start + gaps[0]!,
    start + gaps[0]! + gaps[1]!,
    start + totalSpread,
  ];
  const shuffledMeasures = random.fork("item-order").shuffle(measures);
  const items: AngleItem[] = shuffledMeasures.map((angleDegrees, index) => {
    const itemRandom = random.fork(`item-${index}`);
    // Vertices use the render layout's cell centres so the stored geometry is
    // exactly what is drawn (see render.ts for the isolation guarantee).
    const vertex = ANGLE_ITEM_CENTERS[index] ?? ANGLE_ITEM_CENTERS[0]!;
    const rotationDegrees = itemRandom.float(195, 325);
    const rayLengths: readonly [number, number] = [
      itemRandom.float(28, 48),
      itemRandom.float(28, 48),
    ];
    return {
      id: index + 1,
      vertex,
      rayA: endpoint(vertex, rotationDegrees, rayLengths[0]),
      rayB: endpoint(vertex, rotationDegrees + angleDegrees, rayLengths[1]),
      angleDegrees,
      rotationDegrees,
      rayLengths,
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
  const actualMinimumGap = Math.min(...gaps);
  const base: AngleQuestion = {
    id: `angle-${itemFingerprint}`,
    engineVersion: "0.1.0",
    type: "angle",
    seed,
    templateId: "angle-ranking-v2",
    templateVersion: 2,
    prompt: { items, svg: renderAnglePrompt(items) },
    choices,
    correctChoiceIndex,
    explanation: {
      type: "angle",
      measuredDegrees: Object.fromEntries(items.map((item) => [String(item.id), measureAngleDegrees(item)])),
      orderSmallestToLargest: correctOrder,
    },
    difficulty: {
      raw: 1 / actualMinimumGap,
      normalized: Math.min(1, 1 / actualMinimumGap),
      band: difficulty,
      components: { minimumGapDegrees: actualMinimumGap },
    },
    validation: { passed: false, checks: [] },
    fingerprints: { items: itemFingerprint },
    metadata: { minimumGapDegrees: actualMinimumGap },
  };
  const validation = validateAngleQuestion(base);
  if (!validation.passed) throw new Error("Generated angle question failed validation");
  return { ...base, validation: { passed: true, checks: validation.checks } };
};
