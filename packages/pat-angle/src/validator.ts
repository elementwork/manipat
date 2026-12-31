import { questionVersionCheck, type ValidationCheck, type Vec2 } from "@manipat/core";
import {
  ANGLE_DIFFICULTY_SPECS,
  angleStratumForMean,
  armLengthCorrelation,
} from "./difficulty.js";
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

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const closeTo = (value: unknown, expected: number): boolean =>
  typeof value === "number" && Math.abs(value - expected) <= 1e-6;

const rangeMatches = (value: unknown, expected: readonly [number, number]): boolean =>
  Array.isArray(value) && value.length === 2
  && closeTo(value[0], expected[0]) && closeTo(value[1], expected[1]);

export const validateAngleQuestion = (question: AngleQuestion): AngleValidationResult => {
  const items = question.prompt.items;
  const spec = ANGLE_DIFFICULTY_SPECS[question.difficulty.band];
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
  // Difficulty-band conformance (difficulty.ts): every adjacent gap
  // inside the band range, full-circle rotation, ray lengths inside
  // the layout range, the arm-length correlation at or below the band
  // cap (cap 1 = arms independent of measure; see difficulty.ts), and a stratum
  // the band actually samples. The recorded difficultyComponents must
  // match the spec table and the drawn geometry — a question whose
  // metadata claims a band its geometry does not meet is invalid,
  // and downgradedFrom must be null (no silent downgrade exists).
  const adjacentGaps = measurements.slice(1)
    .map((angle, index) => angle - (measurements[index] ?? angle));
  const meanAngle = measurements.length === 0
    ? 0
    : measurements.reduce((sum, angle) => sum + angle, 0) / measurements.length;
  const stratum = angleStratumForMean(meanAngle);
  const correlation = items.length === 4 ? armLengthCorrelation(items) : 0;
  const components = question.metadata.difficultyComponents;
  const componentsConsistent = isRecord(components)
    && components.band === question.difficulty.band
    && rangeMatches(components.gapBandDeg, spec.gapBandDeg)
    && rangeMatches(components.rotationRangeDeg, spec.rotationRangeDeg)
    && closeTo(components.armLengthCorrelationTarget, spec.armLengthCorrelationTarget)
    && closeTo(components.armCorrelationCap, spec.armCorrelationCap)
    && closeTo(components.armLengthCorrelationActual, correlation)
    && closeTo(components.minimumGapDegrees, minimumGap)
    && components.angleStratum === stratum
    && components.downgradedFrom === null;
  const checks = [
    questionVersionCheck(question),
    check("four-items", items.length === 4),
    check("four-choices", question.choices.length === 4),
    check("item-ids", isPermutationOf(itemIds, [1, 2, 3, 4])),
    check("choice-permutations", question.choices.every(({ order }) =>
      isPermutationOf(order, itemIds))),
    check("unique-angle-values", minimumGap > 1e-6),
    check("gap-band", adjacentGaps.length === 3 && adjacentGaps.every(
      (gap) => gap >= spec.gapBandDeg[0] - 1e-6 && gap <= spec.gapBandDeg[1] + 1e-6,
    )),
    check("rotation-range", items.every(({ rotationDegrees }) =>
      rotationDegrees >= spec.rotationRangeDeg[0]
      && rotationDegrees < spec.rotationRangeDeg[1])),
    check("ray-length-range", rayLengths.every((length) =>
      length >= spec.rayLengthRange[0] - 1e-6
      && length <= spec.rayLengthRange[1] + 1e-6)),
    check("arm-correlation-band", items.length === 4
      && correlation <= spec.armCorrelationCap + 1e-9),
    check("angle-stratum-allowed", spec.stratumWeights[stratum] > 0),
    check("difficulty-components-consistent", componentsConsistent),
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
