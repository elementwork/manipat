import { EPS, type ValidationCheck, type Vec2 } from "@manipat/core";
import {
  signedPolygonArea,
  silhouetteFingerprint,
  type CanonicalSection2D,
} from "@manipat/geometry";
import {
  APERTURE_DISPLAY_SCALE,
  parseSvgDisplayScale,
  parseSvgViewBox,
} from "./render.js";
import { solveExactAperture } from "./solver.js";
import {
  MIN_PICTORIAL_DECISIVE_VISIBILITY,
  type ApertureQuestion,
  type ApertureValidationResult,
} from "./types.js";

const check = (
  id: string,
  passed: boolean,
  details?: Readonly<Record<string, unknown>>,
): ValidationCheck => details === undefined
  ? { id, passed, severity: "error" }
  : { id, passed, severity: "error", details };

const concavityCount = (polygon: readonly Vec2[]): number => polygon.reduce(
  (count, point, index) => {
    const previous = polygon[(index - 1 + polygon.length) % polygon.length];
    const next = polygon[(index + 1) % polygon.length];
    if (previous === undefined || next === undefined) return count;
    const cross = (point[0] - previous[0]) * (next[1] - point[1])
      - (point[1] - previous[1]) * (next[0] - point[0]);
    return count + (cross < 0 ? 1 : 0);
  },
  0,
);

// Complexity and area sum over every disjoint component (audit P0-9).
const complexity = (silhouette: CanonicalSection2D): number =>
  silhouette.polygons.reduce(
    (sum, polygon) => sum + polygon.length + concavityCount(polygon) * 2,
    Math.max(0, silhouette.polygons.length - 1) * 4,
  );

const pointDistance = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const contourDistance = (first: CanonicalSection2D, second: CanonicalSection2D): number => {
  const a = first.polygons.flatMap((polygon) => polygon);
  const b = second.polygons.flatMap((polygon) => polygon);
  if (a.length === 0 || b.length === 0) return Number.POSITIVE_INFINITY;
  const scale = Math.max(
    first.bounds.max[0] - first.bounds.min[0],
    first.bounds.max[1] - first.bounds.min[1],
    second.bounds.max[0] - second.bounds.min[0],
    second.bounds.max[1] - second.bounds.min[1],
    EPS.length,
  );
  const directed = (source: readonly Vec2[], target: readonly Vec2[]): number =>
    Math.max(...source.map((point) => Math.min(...target.map((candidate) => pointDistance(point, candidate))))) / scale;
  return Math.max(directed(a, b), directed(b, a));
};

const meaningfullyDifferent = (
  first: CanonicalSection2D,
  second: CanonicalSection2D,
): boolean => {
  const firstWidth = first.bounds.max[0] - first.bounds.min[0];
  const firstHeight = first.bounds.max[1] - first.bounds.min[1];
  const secondWidth = second.bounds.max[0] - second.bounds.min[0];
  const secondHeight = second.bounds.max[1] - second.bounds.min[1];
  const widthDifference = Math.abs(secondWidth - firstWidth) / Math.max(firstWidth, secondWidth, EPS.length);
  const heightDifference = Math.abs(secondHeight - firstHeight) / Math.max(firstHeight, secondHeight, EPS.length);
  const firstVertices = first.polygons.reduce((sum, polygon) => sum + polygon.length, 0);
  const secondVertices = second.polygons.reduce((sum, polygon) => sum + polygon.length, 0);
  return widthDifference >= 0.05
    || heightDifference >= 0.05
    || first.polygons.length !== second.polygons.length
    || firstVertices !== secondVertices
    || contourDistance(first, second) >= 0.045;
};

const choicesAreSeparated = (question: ApertureQuestion): boolean => {
  for (let first = 0; first < question.choices.length; first += 1) {
    for (let second = first + 1; second < question.choices.length; second += 1) {
      const a = question.choices[first]?.silhouette;
      const b = question.choices[second]?.silhouette;
      if (a === undefined || b === undefined || !meaningfullyDifferent(a, b)) return false;
    }
  }
  return true;
};

/** Extent of all polygon points serialized in an SVG, in SVG user units. */
const svgPolygonExtent = (svg: string): { width: number; height: number } | null => {
  const points: Vec2[] = [];
  for (const match of svg.matchAll(/points="([^"]+)"/gu)) {
    for (const pair of (match[1] ?? "").trim().split(/\s+/u)) {
      const [x, y] = pair.split(",").map(Number);
      if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
        points.push([x, y]);
      }
    }
  }
  if (points.length === 0) return null;
  return {
    width: Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x)),
    height: Math.max(...points.map(([, y]) => y)) - Math.min(...points.map(([, y]) => y)),
  };
};

/**
 * True shared-scale assertion (audit P0-4), verified from the rendered SVGs
 * themselves rather than trusted metadata alone:
 * - prompt and every choice declare data-display-scale = 1 (model units);
 * - all share the identical viewBox, matching metadata.sharedViewBox;
 * - each choice's serialized polygon extent equals its silhouette extent in
 *   model units, so a silently renormalized choice rendering fails here.
 */
const hasSharedDisplayScale = (question: ApertureQuestion): boolean => {
  const svgs = [question.prompt.pictorialSvg, ...question.choices.map(({ svg }) => svg)];
  const viewBoxes = svgs.map(parseSvgViewBox);
  const first = viewBoxes[0];
  if (first === undefined || first === null) return false;
  if (!viewBoxes.every((viewBox) =>
    viewBox !== null && viewBox.every((value, index) => value === first[index]))) return false;
  if (!svgs.every((svg) => parseSvgDisplayScale(svg) === APERTURE_DISPLAY_SCALE)) return false;
  if (question.metadata.displayScale !== APERTURE_DISPLAY_SCALE) return false;
  const recorded = question.metadata.sharedViewBox;
  if (!Array.isArray(recorded)
    || recorded.length !== 4
    || !recorded.every((value, index) => value === first[index])) return false;
  return question.choices.every((choice) => {
    const extent = svgPolygonExtent(choice.svg);
    if (extent === null) return false;
    const modelWidth = choice.silhouette.bounds.max[0] - choice.silhouette.bounds.min[0];
    const modelHeight = choice.silhouette.bounds.max[1] - choice.silhouette.bounds.min[1];
    return Math.abs(extent.width - modelWidth) <= 1e-4
      && Math.abs(extent.height - modelHeight) <= 1e-4;
  });
};

/** Pictorial must carry shaded faces with at least two distinct grays. */
const pictorialIsShaded = (svg: string): boolean => {
  const fills = new Set<string>();
  for (const match of svg.matchAll(/class="pictorial-face"[^>]*fill="([^"]+)"/gu)) {
    if (match[1] !== undefined) fills.add(match[1]);
  }
  return fills.size >= 2;
};

const pictorialSpinIsRecorded = (question: ApertureQuestion): boolean => {
  const spin = question.metadata.pictorialSpin;
  const decisive = question.metadata.pictorialDecisiveVisibility;
  return (spin === 0 || spin === 90 || spin === 180 || spin === 270)
    && typeof decisive === "number"
    && decisive >= MIN_PICTORIAL_DECISIVE_VISIBILITY
    && decisive <= 1;
};

export const validateApertureQuestion = (
  question: ApertureQuestion,
): ApertureValidationResult => {
  const matchingChoiceIndices = solveExactAperture(question);
  const recomputedFingerprints = question.choices.map((choice) =>
    silhouetteFingerprint(choice.silhouette));
  const uniqueFingerprints = new Set(recomputedFingerprints);
  const targetChoice = question.choices[question.correctChoiceIndex];
  const targetSilhouette = targetChoice?.silhouette;
  const area = targetSilhouette === undefined
    ? 0
    : targetSilhouette.polygons.reduce(
      (sum, polygon) => sum + Math.abs(signedPolygonArea(polygon)),
      0,
    );
  const vertexCount = targetSilhouette === undefined
    ? 0
    : targetSilhouette.polygons.reduce((sum, polygon) => sum + polygon.length, 0);
  const targetComplexity = targetSilhouette === undefined ? 0 : complexity(targetSilhouette);
  const minimumComplexity = ({ 1: 4, 2: 5, 3: 6, 4: 6, 5: 6 } as const)[question.difficulty.band];
  const checks: ValidationCheck[] = [
    check("choice-count", question.choices.length === 5, { actual: question.choices.length }),
    check("stored-fingerprints", question.choices.every(
      (choice, index) => choice.fingerprint === recomputedFingerprints[index],
    )),
    check("unique-choices", uniqueFingerprints.size === question.choices.length),
    check("pairwise-choice-separation", choicesAreSeparated(question)),
    check("exactly-one-match", matchingChoiceIndices.length === 1, { matchingChoiceIndices }),
    check("correct-index", matchingChoiceIndices[0] === question.correctChoiceIndex),
    check("meaningful-area", area > EPS.area, { area }),
    check("bounded-complexity", vertexCount >= 3 && vertexCount <= 200, { vertexCount }),
    check("exam-complexity", targetComplexity >= minimumComplexity, { targetComplexity, minimumComplexity }),
    check("renderable-svg", question.prompt.pictorialSvg.startsWith("<svg")
      && question.choices.every((choice) => choice.svg.startsWith("<svg"))),
    check("shared-display-scale", hasSharedDisplayScale(question)),
    check("pictorial-shading", pictorialIsShaded(question.prompt.pictorialSvg)),
    check("pictorial-spin-visibility", pictorialSpinIsRecorded(question), {
      pictorialSpin: question.metadata.pictorialSpin,
      pictorialDecisiveVisibility: question.metadata.pictorialDecisiveVisibility,
    }),
  ];
  return {
    passed: checks.every(({ passed }) => passed),
    checks,
    matchingChoiceIndices,
  };
};
