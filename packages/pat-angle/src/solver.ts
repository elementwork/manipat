import type { Vec2 } from "@manipat/core";
import type { AngleItem, AngleQuestion } from "./types.js";

const vector = (from: Vec2, to: Vec2): Vec2 => [to[0] - from[0], to[1] - from[1]];

export const measureAngleDegrees = (item: AngleItem): number => {
  const a = vector(item.vertex, item.rayA);
  const b = vector(item.vertex, item.rayB);
  const magnitude = Math.hypot(...a) * Math.hypot(...b);
  if (magnitude === 0) throw new RangeError("Angle rays must have positive length");
  const cosine = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / magnitude));
  return Math.acos(cosine) * 180 / Math.PI;
};

export const rankAngles = (items: readonly AngleItem[]): readonly number[] =>
  [...items]
    .sort((first, second) => measureAngleDegrees(first) - measureAngleDegrees(second))
    .map(({ id }) => id);

export const solveAngleQuestion = (question: AngleQuestion): readonly number[] => {
  const correct = rankAngles(question.prompt.items);
  return question.choices.flatMap(({ order }, index) =>
    order.every((id, rank) => id === correct[rank]) ? [index] : []);
};

/**
 * Kendall tau distance between two orderings of the same ids: the number of
 * pairwise disagreements, equal to the minimum number of adjacent swaps that
 * turns one ordering into the other. Returns Infinity when the two orders do
 * not contain the same ids, so malformed choices never look "close".
 */
export const kendallDistance = (
  first: readonly number[],
  second: readonly number[],
): number => {
  if (first.length !== second.length) return Number.POSITIVE_INFINITY;
  const rankInFirst = new Map(first.map((id, index) => [id, index]));
  if (rankInFirst.size !== first.length) return Number.POSITIVE_INFINITY;
  const ranks = second.map((id) => rankInFirst.get(id));
  if (ranks.some((rank) => rank === undefined)) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let index = 0; index < ranks.length; index += 1) {
    for (let other = index + 1; other < ranks.length; other += 1) {
      if (ranks[index]! > ranks[other]!) distance += 1;
    }
  }
  return distance;
};

/**
 * Whether the correct order can be determined from the choice set alone,
 * without looking at the angles. Distractors are drawn from the Kendall
 * distance 1-2 pool around the correct order, so a choice could only be the
 * correct order if every other choice lies within distance 2 of it (a
 * "plausible centre"). The set leaks the answer when exactly one choice is a
 * plausible centre, or when exactly one choice is a single adjacent swap away
 * from all three others (the unique star centre produced by the old
 * correct + three adjacent swaps construction).
 */
export const isAngleChoiceSetIdentifiable = (
  orders: readonly (readonly number[])[],
): boolean => {
  if (orders.length !== 4) return true;
  const distances = orders.map((order) =>
    orders.map((other) => kendallDistance(order, other)));
  const starCentres = distances.filter((row, index) =>
    row.every((distance, other) => other === index || distance === 1)).length;
  if (starCentres === 1) return true;
  const plausibleCentres = distances.filter((row, index) =>
    row.every((distance, other) => other === index || distance <= 2)).length;
  return plausibleCentres === 1;
};
