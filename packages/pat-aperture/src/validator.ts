import { EPS, questionVersionCheck, type ValidationCheck, type Vec2 } from "@manipat/core";
import {
  mapSilhouette,
  signedPolygonArea,
  silhouetteFingerprint,
  type CanonicalSection2D,
} from "@manipat/geometry";
import {
  APERTURE_DIFFICULTY_SPECS,
  type ApertureDifficultyComponents,
} from "./difficulty.js";
import {
  APERTURE_DISPLAY_SCALE,
  parseSvgDisplayScale,
  parseSvgViewBox,
} from "./render.js";
import {
  meaningfullyDifferent,
  passesSilhouetteQualityFloor,
  silhouetteCentroid,
  silhouetteComplexity,
  silhouetteQualityMetrics,
  silhouetteSimilarity,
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

const choicesAreSeparated = (question: ApertureQuestion): boolean => {
  const minSeparation =
    APERTURE_DIFFICULTY_SPECS[question.difficulty.band].minContourSeparation;
  for (let first = 0; first < question.choices.length; first += 1) {
    for (let second = first + 1; second < question.choices.length; second += 1) {
      const a = question.choices[first]?.silhouette;
      const b = question.choices[second]?.silhouette;
      if (a === undefined || b === undefined
        || !meaningfullyDifferent(a, b, minSeparation)) return false;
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

/** Inverse of the generator's presentation rotation (about the centroid). */
const unrotate = (silhouette: CanonicalSection2D, degrees: number): CanonicalSection2D => {
  if (degrees === 0) return silhouette;
  const angle = (-degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const [cx, cy] = silhouetteCentroid(silhouette);
  return mapSilhouette(silhouette, ([x, y]): Vec2 => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ]);
};

/**
 * Batch-5 difficulty contract (difficulty.ts): the recorded
 * difficultyComponents must match the band spec and the drawn geometry.
 * Similarities are recomputed from the presented choices by un-rotating
 * each by its recorded presentation rotation and measuring centroid-
 * aligned IoU against the un-rotated correct outline; perturbation
 * percentages must lie in the band range (null only for a true
 * non-principal silhouette); the median similarity must lie in the
 * similarity band whenever `similarityBandMet` claims it does, and
 * never grossly outside it; fallback counts must match the recorded
 * per-distractor fallback flags. Questions generated before batch 5
 * lack the record and must be regenerated.
 */
const difficultyComponentsProblem = (question: ApertureQuestion): string | null => {
  const components = question.metadata.difficultyComponents as
    ApertureDifficultyComponents | undefined;
  if (components === undefined || typeof components !== "object") return "missing-record";
  const band = question.difficulty.band;
  const spec = APERTURE_DIFFICULTY_SPECS[band];
  if (components.band !== band) return "band-mismatch";
  if (components.featureCount !== question.metadata.featureCount) return "feature-count-mismatch";
  if (components.templateFamily !== question.metadata.templateFamily) return "template-family-mismatch";
  if (components.entryDirection !== question.metadata.entryDirection) return "entry-direction-mismatch";
  if (components.inversion !== question.metadata.inversion) return "inversion-mismatch";
  if (typeof components.entryDirectionFallback !== "boolean"
    || typeof components.presentationRotationFallback !== "boolean"
    || typeof components.targetQualityFloorMet !== "boolean") return "fallback-flags-not-boolean";
  const rangeEquals = (
    recorded: readonly [number, number] | undefined,
    expected: readonly [number, number],
  ): boolean => Array.isArray(recorded)
    && recorded[0] === expected[0] && recorded[1] === expected[1];
  if (!rangeEquals(components.perturbationBandPct, spec.perturbationPctRange)) return "perturbation-band-mismatch";
  if (!rangeEquals(components.similarityBand, spec.similarityBand)) return "similarity-band-mismatch";
  const rotations = components.presentationRotationDegrees;
  if (!Array.isArray(rotations) || rotations.length !== question.choices.length) return "presentation-rotations-shape";
  if (rotations[question.correctChoiceIndex]
    !== question.metadata.correctPresentationRotationDegrees) return "correct-rotation-mismatch";
  const similarities = components.distractorSimilarities;
  const perturbations = components.perturbationPcts;
  if (!Array.isArray(similarities) || similarities.length !== question.choices.length) {
    return "similarities-shape";
  }
  if (!Array.isArray(perturbations) || perturbations.length !== question.choices.length) {
    return "perturbations-shape";
  }
  const correct = question.choices[question.correctChoiceIndex];
  if (correct === undefined) return "missing-correct-choice";
  const correctUnrotated = unrotate(
    correct.silhouette,
    rotations[question.correctChoiceIndex] ?? 0,
  );
  const measured: number[] = [];
  let fallbackCount = 0;
  let singleParameterCount = 0;
  for (const [index, choice] of question.choices.entries()) {
    if (index === question.correctChoiceIndex) {
      if (similarities[index] !== null || perturbations[index] !== null) return "correct-index-not-null";
      continue;
    }
    const kind = choice.distractorReason?.details?.kind;
    if (kind === "single-parameter-proportion") singleParameterCount += 1;
    if (choice.distractorReason?.details?.fallback === true) fallbackCount += 1;
    const recordedSimilarity = similarities[index];
    if (typeof recordedSimilarity !== "number") return "similarity-not-number";
    const recomputed = silhouetteSimilarity(
      correctUnrotated,
      unrotate(choice.silhouette, rotations[index] ?? 0),
    ).iou;
    if (Math.abs(recomputed - recordedSimilarity) > 0.025) return "similarity-recompute-mismatch";
    measured.push(recomputed);
    const perturbation = perturbations[index];
    if (kind === "non-principal-silhouette") {
      if (perturbation !== null) return "non-principal-perturbation-not-null";
    } else if (typeof perturbation !== "number"
      || perturbation < spec.perturbationPctRange[0] - 0.6
      || perturbation > spec.perturbationPctRange[1] + 0.6) {
      return "perturbation-out-of-band";
    }
    if (choice.distractorReason?.details?.perturbationPct !== perturbation) return "perturbation-details-mismatch";
  }
  if (components.fallbackDistractorCount !== fallbackCount) return "fallback-count-mismatch";
  if (components.singleParameterDistractorCount !== singleParameterCount) return "single-parameter-count-mismatch";
  if (singleParameterCount < spec.minSingleParameterDistractors) return "single-parameter-floor";
  if (singleParameterCount > spec.maxSingleParameterDistractors) return "single-parameter-ceiling";
  const sorted = [...measured].sort((a, b) => a - b);
  const median = sorted.length === 4 ? (sorted[1]! + sorted[2]!) / 2 : 0;
  if (Math.abs(median - components.medianSimilarity) > 0.025) return "median-similarity-mismatch";
  const [low, high] = spec.similarityBand;
  const bandMet = median >= low - 0.025 && median <= high + 0.025;
  if (components.similarityBandMet !== (median >= low && median <= high)
    && components.similarityBandMet !== bandMet) return "similarity-band-met-flag";
  // Even when the band could not be met for this seed (flagged, not
  // silent), the median may not drift grossly outside the band.
  if (median < low - 0.18 || median > high + 0.06) return "median-similarity-gross-drift";
  if (components.targetComplexity !== silhouetteComplexity(correct.silhouette)) return "target-complexity-mismatch";
  return null;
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
  const targetComplexity = targetSilhouette === undefined ? 0 : silhouetteComplexity(targetSilhouette);
  const minimumComplexity =
    APERTURE_DIFFICULTY_SPECS[question.difficulty.band].minTargetComplexity;
  const difficultyProblem = difficultyComponentsProblem(question);
  const checks: ValidationCheck[] = [
    questionVersionCheck(question),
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
    check("difficulty-components", difficultyProblem === null, {
      problem: difficultyProblem,
      difficultyComponents: question.metadata.difficultyComponents,
    }),
  ];
  return {
    passed: checks.every(({ passed }) => passed),
    checks,
    matchingChoiceIndices,
  };
};
