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
import {
  meaningfullyDifferent,
  passesSilhouetteQualityFloor,
  silhouetteQualityMetrics,
} from "./distractors.js";
import {
  apertureCanContain,
  silhouetteEquivalent,
  type ApertureSolution,
} from "./solver.js";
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

/**
 * Distractor quality floor (batch 4, audit §6.1): no near-zero-width slit,
 * pure rectangle, sliver or speck among the wrong choices — those are
 * eliminable at a glance and teach nothing. The correct silhouette is
 * held to the same floor by generator preference, not here, so a legacy
 * object whose every projection is slit-like fails through its
 * distractors rather than being unanswerable.
 */
const distractorsClearQualityFloor = (question: ApertureQuestion): boolean =>
  question.choices.every((choice, index) =>
    index === question.correctChoiceIndex
    || passesSilhouetteQualityFloor(choice.silhouette));

/**
 * Batch-4 metadata contract: featureCount/templateFamily for vocabulary
 * statistics, and distractorKinds aligned with choices (null exactly at
 * the correct index, matching each distractor's recorded kind). Questions
 * generated before batch 4 lack these fields and must be regenerated.
 */
const batch4MetadataIsConsistent = (question: ApertureQuestion): boolean => {
  const { featureCount, templateFamily, distractorKinds, entryDirection, inversion } =
    question.metadata;
  if (typeof featureCount !== "number" || featureCount < 1) return false;
  if (templateFamily !== "keyhole" && templateFamily !== "legacy"
    && templateFamily !== "rich" && templateFamily !== "advanced") return false;
  if (typeof entryDirection !== "string" || typeof inversion !== "boolean") return false;
  if (!Array.isArray(distractorKinds)
    || distractorKinds.length !== question.choices.length) return false;
  return question.choices.every((choice, index) => {
    const kind = distractorKinds[index];
    if (index === question.correctChoiceIndex) return kind === null;
    return typeof kind === "string"
      && choice.distractorReason?.details?.kind === kind;
  });
};

const pictorialSpinIsRecorded = (question: ApertureQuestion): boolean => {
  const spin = question.metadata.pictorialSpin;
  const decisive = question.metadata.pictorialDecisiveVisibility;
  return (spin === 0 || spin === 90 || spin === 180 || spin === 270)
    && typeof decisive === "number"
    && decisive >= MIN_PICTORIAL_DECISIVE_VISIBILITY
    && decisive <= 1;
};

/** No two choices may be congruent under rotation/reflection (Spec §16.5). */
const noEquivalentChoicePair = (question: ApertureQuestion): boolean => {
  for (let first = 0; first < question.choices.length; first += 1) {
    for (let second = first + 1; second < question.choices.length; second += 1) {
      const a = question.choices[first]?.silhouette;
      const b = question.choices[second]?.silhouette;
      if (a === undefined || b === undefined || silhouetteEquivalent(a, b)) return false;
    }
  }
  return true;
};

/**
 * Indices of choices that could defensibly be picked over the stored correct
 * silhouette: congruent to it under rotation/reflection, or able to contain
 * it (a larger opening the object could pass through). The correct choice
 * itself is always in this set. This is the strongest statement the
 * synchronous validator can make without recomputing the object; the
 * independent solver (which needs the geometry kernel) additionally checks
 * every choice against all six principal projections and detects
 * zero-solution questions.
 */
const passableChoiceIndices = (question: ApertureQuestion): readonly number[] => {
  const target = question.choices[question.correctChoiceIndex]?.silhouette;
  if (target === undefined) return [];
  return question.choices.flatMap((choice, index) =>
    silhouetteEquivalent(choice.silhouette, target)
      || apertureCanContain(choice.silhouette, target)
      ? [index]
      : []);
};

/**
 * Validates an Aperture question. When `solution` (from the independent
 * solver, see solver.ts) is supplied, the solver's exact-match set must be
 * exactly the stored correct index and no other choice may contain a
 * principal projection; this is the path the generator always takes. Without
 * a solution (e.g. re-validating a persisted question synchronously) the
 * equivalence/containment checks run against the stored correct silhouette,
 * which still rejects rotated/mirrored duplicates and larger containing
 * openings but cannot detect a zero-solution question.
 */
export const validateApertureQuestion = (
  question: ApertureQuestion,
  solution?: ApertureSolution,
): ApertureValidationResult => {
  const passable = passableChoiceIndices(question);
  const matchingChoiceIndices = solution?.exactMatchIndices ?? passable;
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
    check("no-equivalent-choices", noEquivalentChoicePair(question)),
    // A distractor congruent to, or able to contain, the correct silhouette
    // is a second defensible answer under rotation/mirror equivalence.
    check("no-containing-distractor", passable.length === 1
      && passable[0] === question.correctChoiceIndex, { passableChoiceIndices: passable }),
    check("exactly-one-match", matchingChoiceIndices.length === 1, { matchingChoiceIndices }),
    check("correct-index", matchingChoiceIndices[0] === question.correctChoiceIndex),
    ...(solution === undefined
      ? []
      : [
        check("solver-exactly-one", solution.exactMatchIndices.length === 1, {
          exactMatchIndices: solution.exactMatchIndices,
        }),
        check("solver-matches-correct",
          solution.exactMatchIndices[0] === question.correctChoiceIndex),
        // No second choice may contain any principal projection, even one
        // that is not congruent to the correct silhouette.
        check("solver-no-second-containing",
          solution.containingIndices.length === 1
            && solution.containingIndices[0] === question.correctChoiceIndex,
          { containingIndices: solution.containingIndices }),
      ]),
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
    check("distractor-quality-floor", distractorsClearQualityFloor(question), {
      metrics: question.choices.map((choice, index) => index === question.correctChoiceIndex
        ? null
        : silhouetteQualityMetrics(choice.silhouette)),
    }),
    check("batch4-metadata", batch4MetadataIsConsistent(question), {
      featureCount: question.metadata.featureCount,
      templateFamily: question.metadata.templateFamily,
      distractorKinds: question.metadata.distractorKinds,
      entryDirection: question.metadata.entryDirection,
      inversion: question.metadata.inversion,
    }),
  ];
  return {
    passed: checks.every(({ passed }) => passed),
    checks,
    matchingChoiceIndices,
  };
};
