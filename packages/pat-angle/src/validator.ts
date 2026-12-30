import type { ValidationCheck, Vec2 } from "@manipat/core";
import { angleLayoutIsIsolated, renderAnglePrompt, renderedAngleItems } from "./render.js";
import {
  isAngleChoiceSetIdentifiable,
  kendallDistance,
  measureAngleDegrees,
  rankAngles,
  solveAngleQuestion,
} from "./solver.js";
import type { AngleItem, AngleQuestion, AngleValidationResult } from "./types.js";

const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });

const isPermutationOf = (order: readonly number[], ids: readonly number[]): boolean =>
  order.length === ids.length
  && new Set(order).size === ids.length
  && order.every((id) => ids.includes(id));

const endpointDistance = (item: AngleItem, endpoint: Vec2): number =>
  Math.hypot(endpoint[0] - item.vertex[0], endpoint[1] - item.vertex[1]);

const normalizeDegrees = (degrees: number): number => ((degrees % 360) + 360) % 360;

const angularDifference = (first: number, second: number): number => {
  const difference = Math.abs(normalizeDegrees(first) - normalizeDegrees(second));
  return Math.min(difference, 360 - difference);
};

/** Stored angle/rotation/ray-length metadata must match the drawn endpoints. */
const metadataConsistent = (item: AngleItem): boolean => {
  const tolerance = 1e-6;
  if (Math.abs(measureAngleDegrees(item) - item.angleDegrees) > tolerance) return false;
  if (Math.abs(endpointDistance(item, item.rayA) - item.rayLengths[0]) > tolerance) return false;
  if (Math.abs(endpointDistance(item, item.rayB) - item.rayLengths[1]) > tolerance) return false;
  const drawnRotation = Math.atan2(
    item.rayA[1] - item.vertex[1],
    item.rayA[0] - item.vertex[0],
  ) * 180 / Math.PI;
  return angularDifference(drawnRotation, item.rotationDegrees) <= tolerance;
};

/** Angle between the two rendered ray segments, in degrees. */
const renderedAngleDegrees = (vertex: Vec2, rayA: Vec2, rayB: Vec2): number => {
  const a: Vec2 = [rayA[0] - vertex[0], rayA[1] - vertex[1]];
  const b: Vec2 = [rayB[0] - vertex[0], rayB[1] - vertex[1]];
  const magnitude = Math.hypot(...a) * Math.hypot(...b);
  if (magnitude === 0) return Number.NaN;
  const cosine = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / magnitude));
  return Math.acos(cosine) * 180 / Math.PI;
};

export const validateAngleQuestion = (question: AngleQuestion): AngleValidationResult => {
  const items = question.prompt.items;
  const itemIds = items.map(({ id }) => id);
  const rayLengths = items.flatMap(({ rayLengths }) => rayLengths);
  const positiveRays = rayLengths.every((length) => length > 0)
    && items.every((item) => endpointDistance(item, item.rayA) > 0
      && endpointDistance(item, item.rayB) > 0);
  // Guard the solver/measurement calls so malformed geometry fails validation
  // instead of throwing out of the validator.
  const matches = positiveRays ? solveAngleQuestion(question) : [];
  const measurements = positiveRays
    ? items.map(measureAngleDegrees).sort((a, b) => a - b)
    : [];
  const minimumGap = measurements.length < 2
    ? 0
    : Math.min(...measurements.slice(1).map((angle, index) => angle - (measurements[index] ?? angle)));
  const serializedChoices = question.choices.map(({ order }) => order.join(","));
  const correctOrder = positiveRays && items.length === 4 ? rankAngles(items) : [];
  const distractorDistances = question.choices
    .map(({ order }) => kendallDistance(correctOrder, order))
    .filter((distance) => distance !== 0);
  const checks = [
    check("four-items", items.length === 4),
    check("four-choices", question.choices.length === 4),
    check("item-ids", isPermutationOf(itemIds, [1, 2, 3, 4])),
    check("choice-permutations", question.choices.every(({ order }) =>
      isPermutationOf(order, itemIds))),
    check("unique-angle-values", minimumGap > 1e-6),
    check("unique-choices", new Set(serializedChoices).size === 4),
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("positive-rays", positiveRays),
    check("metadata-consistent", positiveRays && items.every(metadataConsistent)),
    // Distractors must be near misses from the Kendall distance 1-2 pool.
    check("distractor-distance", distractorDistances.length === 3
      && distractorDistances.every((distance) => distance === 1 || distance === 2)),
    // The answer must not be determinable from the choice set alone.
    check("choice-set-not-identifiable", !isAngleChoiceSetIdentifiable(
      question.choices.map(({ order }) => order),
    )),
    // Rendered angles must not cross or overlap each other.
    check("layout-isolated", angleLayoutIsIsolated(items)),
    // Rendered ray directions must reproduce the true angle well within 1°.
    check("rendered-angle-accuracy", renderedAngleItems(items).every(
      ({ item, vertex, rayA, rayB }) =>
        Math.abs(renderedAngleDegrees(vertex, rayA, rayB) - item.angleDegrees) < 0.01,
    )),
    check("renderable-svg", question.prompt.svg.startsWith("<svg")),
    // The stored prompt must be the current render of the stored geometry, so
    // the layout/accuracy checks above describe the picture actually shown.
    check("prompt-svg-current-render", question.prompt.svg === renderAnglePrompt(items)),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches };
};
