import { EPS, questionVersionCheck, type Segment2, type ValidationCheck } from "@manipat/core";
import { canonicalizeOrthographicView, type OrthographicView } from "@manipat/geometry";
import {
  TFE_DIFFICULTY_SPECS,
  tfeViewLineMetrics,
  type TfeDifficultyComponents,
} from "./difficulty.js";
import {
  TFE_DISPLAY_SCALE,
  parseSvgDisplayScale,
  parseSvgViewBox,
} from "./render.js";
import { analyzeTfeChoices } from "./solver.js";
import type { TfeQuestion, TfeValidationResult } from "./types.js";

const segmentLength = ({ a, b }: Segment2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const check = (
  id: string,
  passed: boolean,
  details?: Readonly<Record<string, unknown>>,
): ValidationCheck => details === undefined
  ? { id, passed, severity: "error" }
  : { id, passed, severity: "error", details };
const pointKey = ([x, y]: readonly [number, number]): string => `${x.toFixed(4)},${y.toFixed(4)}`;
const segmentKey = (kind: "v" | "h", { a, b }: Segment2): string => {
  const first = pointKey(a);
  const second = pointKey(b);
  return `${kind}:${first < second ? `${first}|${second}` : `${second}|${first}`}`;
};
const viewKeys = (view: OrthographicView): Set<string> => new Set([
  ...view.visible.map((segment) => segmentKey("v", segment)),
  ...view.hidden.map((segment) => segmentKey("h", segment)),
]);
const viewDifference = (first: OrthographicView, second: OrthographicView): number => {
  const a = viewKeys(first);
  const b = viewKeys(second);
  let difference = 0;
  for (const key of a) if (!b.has(key)) difference += 1;
  for (const key of b) if (!a.has(key)) difference += 1;
  return difference;
};

/** Extent of all line endpoints serialized in an SVG, in SVG user units. */
const svgLineExtent = (svg: string): { width: number; height: number } | null => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const match of svg.matchAll(/<line\b[^>]*>/gu)) {
    const tag = match[0];
    for (const attribute of ["x1", "x2"] as const) {
      const value = new RegExp(`${attribute}="([^"]+)"`, "u").exec(tag)?.[1];
      if (value !== undefined && Number.isFinite(Number(value))) xs.push(Number(value));
    }
    for (const attribute of ["y1", "y2"] as const) {
      const value = new RegExp(`${attribute}="([^"]+)"`, "u").exec(tag)?.[1];
      if (value !== undefined && Number.isFinite(Number(value))) ys.push(Number(value));
    }
  }
  if (xs.length === 0 || ys.length === 0) return null;
  return {
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
};

/**
 * True shared-scale assertion (audit P0-4), verified from the rendered SVGs:
 * given views and choices declare data-display-scale = 1 (model units),
 * share the identical viewBox recorded in metadata, and each SVG's
 * serialized line extent equals its view's model-unit extent, so a silently
 * renormalized given/choice rendering fails here.
 */
const hasSharedDisplayScale = (question: TfeQuestion): boolean => {
  const diagrams = [...question.prompt.givenViews, ...question.choices];
  const viewBoxes = diagrams.map(({ svg }) => parseSvgViewBox(svg));
  const first = viewBoxes[0];
  if (first === undefined || first === null) return false;
  if (!viewBoxes.every((viewBox) =>
    viewBox !== null && viewBox.every((value, index) => value === first[index]))) return false;
  if (!diagrams.every(({ svg }) => parseSvgDisplayScale(svg) === TFE_DISPLAY_SCALE)) return false;
  if (question.metadata.displayScale !== TFE_DISPLAY_SCALE) return false;
  const recorded = question.metadata.sharedViewBox;
  if (!Array.isArray(recorded)
    || recorded.length !== 4
    || !recorded.every((value, index) => value === first[index])) return false;
  return diagrams.every(({ view, svg }) => {
    const extent = svgLineExtent(svg);
    if (extent === null) return false;
    const modelWidth = view.bounds.max[0] - view.bounds.min[0];
    const modelHeight = view.bounds.max[1] - view.bounds.min[1];
    return Math.abs(extent.width - modelWidth) <= 1e-4
      && Math.abs(extent.height - modelHeight) <= 1e-4;
  });
};

const frequencyMax = (values: readonly number[]): number => {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = value.toFixed(2);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return values.length === 0 ? 0 : Math.max(...counts.values());
};

/**
 * Batch-5 difficulty contract (difficulty.ts): the recorded
 * difficultyComponents must match the band spec and the drawn geometry,
 * recomputed here from the presented choices:
 * - logical line metrics / hidden ratio of the correct view;
 * - mutation kinds aligned with choices, perturbation percentages in
 *   the band range for move/shorten/dimension/add and null otherwise;
 * - every distractor line count within ±1 of the correct view;
 * - no width, height or line-count value occurring exactly 3 times
 *   among the 4 choices (majority-size / majority-line-count crack
 *   elimination: a lone dimension-change outlier is impossible);
 * - missingViewTargetMet consistent with the target ranges.
 * Questions generated before batch 5 lack the record and must be
 * regenerated. Returns a problem code, or null when consistent.
 */
const difficultyComponentsProblem = (question: TfeQuestion): string | null => {
  const components = question.metadata.difficultyComponents as
    TfeDifficultyComponents | undefined;
  if (components === undefined || typeof components !== "object") return "missing-record";
  const band = question.difficulty.band;
  const spec = TFE_DIFFICULTY_SPECS[band];
  if (components.band !== band) return "band-mismatch";
  const semanticFeatureCount = question.metadata.semanticFeatureCount;
  if (typeof semanticFeatureCount !== "number"
    || components.featureCount !== Math.max(1, semanticFeatureCount - 1)) {
    return "feature-count-mismatch";
  }
  if (components.hasCylinderFeature !== question.metadata.hasCylinderFeature) {
    return "cylinder-flag-mismatch";
  }
  if (components.missingView !== question.prompt.missingView) return "missing-view-mismatch";
  const rangeEquals = (
    recorded: readonly [number, number] | undefined,
    expected: readonly [number, number],
  ): boolean => Array.isArray(recorded)
    && recorded[0] === expected[0] && recorded[1] === expected[1];
  if (!rangeEquals(components.perturbationBandPct, spec.perturbationPctRange)) {
    return "perturbation-band-mismatch";
  }
  if (!rangeEquals(components.logicalLineRange, spec.logicalLineRange)) {
    return "logical-line-range-mismatch";
  }
  if (!rangeEquals(components.hiddenLineRatioRange, spec.hiddenLineRatioRange)) {
    return "hidden-ratio-range-mismatch";
  }
  const correct = question.choices[question.correctChoiceIndex]?.view;
  if (correct === undefined) return "missing-correct-choice";
  const metrics = tfeViewLineMetrics(correct);
  if (components.logicalLineCount !== metrics.logicalTotal
    || components.logicalVisibleLines !== metrics.logicalVisible
    || components.logicalHiddenLines !== metrics.logicalHidden
    || components.atomicLineCount !== metrics.atomicTotal
    || Math.abs(components.hiddenLineRatio - metrics.hiddenLineRatio) > 1e-9) {
    return "line-metrics-mismatch";
  }
  const inRange = (value: number, range: readonly [number, number]): boolean =>
    value >= range[0] && value <= range[1];
  const targetMet = inRange(metrics.logicalTotal, spec.logicalLineRange)
    && inRange(metrics.hiddenLineRatio, spec.hiddenLineRatioRange)
    && metrics.atomicHidden >= 1;
  if (components.missingViewTargetMet !== targetMet) return "missing-view-target-flag";
  const { mutationKinds, mutationPerturbationPcts, lineCountDiffs } = components;
  if (!Array.isArray(mutationKinds) || mutationKinds.length !== question.choices.length
    || !Array.isArray(mutationPerturbationPcts)
    || mutationPerturbationPcts.length !== question.choices.length
    || !Array.isArray(lineCountDiffs)
    || lineCountDiffs.length !== question.choices.length) {
    return "per-choice-arrays-shape";
  }
  const correctLineCount = metrics.logicalTotal;
  let dimensionCount = 0;
  for (const [index, choice] of question.choices.entries()) {
    if (index === question.correctChoiceIndex) {
      if (mutationKinds[index] !== null
        || mutationPerturbationPcts[index] !== null
        || lineCountDiffs[index] !== null) return "correct-index-not-null";
      continue;
    }
    if (mutationKinds[index] !== choice.mutation) return "mutation-kind-mismatch";
    if (choice.mutation === "dimension-change") dimensionCount += 1;
    const lineCount = tfeViewLineMetrics(choice.view).logicalTotal;
    if (lineCountDiffs[index] !== lineCount - correctLineCount) {
      return "line-count-diff-mismatch";
    }
    if (Math.abs(lineCount - correctLineCount) > 1) return "line-count-diff-too-large";
    const perturbation = mutationPerturbationPcts[index];
    const perturbedKind = choice.mutation === "move-line"
      || choice.mutation === "shorten-line"
      || choice.mutation === "dimension-change"
      || choice.mutation === "add-edge";
    if (perturbedKind) {
      if (typeof perturbation !== "number"
        || perturbation < spec.perturbationPctRange[0] - 0.6
        || perturbation > spec.perturbationPctRange[1] + 0.6) {
        return "perturbation-out-of-band";
      }
    } else if (perturbation !== null) {
      return "perturbation-should-be-null";
    }
  }
  if (components.dimensionDistractorCount !== dimensionCount) {
    return "dimension-count-mismatch";
  }
  const sizeFrequency = Math.max(
    frequencyMax(question.choices.map(({ view }) => view.bounds.max[0] - view.bounds.min[0])),
    frequencyMax(question.choices.map(({ view }) => view.bounds.max[1] - view.bounds.min[1])),
  );
  const lineFrequency = frequencyMax(
    question.choices.map(({ view }) => tfeViewLineMetrics(view).logicalTotal),
  );
  if (components.sizeFrequencyMax !== sizeFrequency
    || components.lineCountFrequencyMax !== lineFrequency) {
    return "frequency-record-mismatch";
  }
  // Majority-crack elimination, checked on the geometry itself.
  const widthFrequency = frequencyMax(
    question.choices.map(({ view }) => view.bounds.max[0] - view.bounds.min[0]),
  );
  const heightFrequency = frequencyMax(
    question.choices.map(({ view }) => view.bounds.max[1] - view.bounds.min[1]),
  );
  if (widthFrequency === 3 || heightFrequency === 3) return "majority-size-crack";
  if (lineFrequency === 3) return "majority-line-count-crack";
  return null;
};

export const validateTfeQuestion = (question: TfeQuestion): TfeValidationResult => {
  // Independent solver over presented information only: given views,
  // missing view name, choice geometry. The stored answer fields are
  // used below only to check the solver's verdict against them.
  const analyses = analyzeTfeChoices({
    givenViews: question.prompt.givenViews,
    missingView: question.prompt.missingView,
    choices: question.choices,
  });
  const matches = analyses.flatMap((analysis, index) =>
    analysis.consistent ? [index] : []);
  const allViews = [
    ...question.prompt.givenViews.map(({ view }) => view),
    ...question.choices.map(({ view }) => view),
  ];
  const allSegments = allViews.flatMap(({ visible, hidden }) => [...visible, ...hidden]);
  const canonicalFingerprints = question.choices.map(({ view }) =>
    canonicalizeOrthographicView(view.frame, view.visible, view.hidden).fingerprint);
  const correct = question.choices[question.correctChoiceIndex]?.view;
  const choiceDifferences = correct === undefined
    ? []
    : question.choices.flatMap(({ view }, index) =>
      index === question.correctChoiceIndex ? [] : [viewDifference(correct, view)]);
  const mutationTypes = new Set(question.choices.flatMap(({ mutation }, index) =>
    index === question.correctChoiceIndex || mutation === undefined ? [] : [mutation]));
  const targetSegments = correct === undefined ? 0 : correct.visible.length + correct.hidden.length;
  // Logical-line floor (batch 5): the correct view must carry enough
  // logical lines for the band, with slack for objects whose every
  // view is simpler than the target range (recorded via
  // missingViewTargetMet). Atomic count is only a sanity floor.
  const minimumLogicalLines =
    TFE_DIFFICULTY_SPECS[question.difficulty.band].logicalLineRange[0] - 3;
  const targetLogicalLines = correct === undefined
    ? 0
    : tfeViewLineMetrics(correct).logicalTotal;
  const difficultyProblem = difficultyComponentsProblem(question);
  const checks = [
    questionVersionCheck(question),
    check("given-view-count", question.prompt.givenViews.length === 2),
    check("choice-count", question.choices.length === 4),
    check("unique-choices", new Set(canonicalFingerprints).size === 4),
    check("unique-rendered-choices", new Set(question.choices.map(({ svg }) => svg)).size === question.choices.length),
    check("structural-choice-separation", choiceDifferences.length === 3 && choiceDifferences.every((difference) => difference >= 2)),
    check("distractor-variety", mutationTypes.size >= 2),
    check("target-information", targetSegments >= 4 && targetLogicalLines >= minimumLogicalLines, {
      targetSegments, targetLogicalLines, minimumLogicalLines,
    }),
    check("stable-fingerprints", question.choices.every(
      ({ view }, index) => view.fingerprint === canonicalFingerprints[index],
    )),
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("correct-choice-consistent",
      analyses[question.correctChoiceIndex]?.consistent === true),
    check("distractors-refuted", analyses.every((analysis, index) =>
      index === question.correctChoiceIndex
      || (!analysis.consistent && analysis.inconsistencies.length > 0))),
    check("given-choice-structure", analyses.every((analysis) =>
      analysis.inconsistencies.every(({ kind }) => kind !== "structure"))),
    check("no-zero-length-lines", allSegments.every((segment) => segmentLength(segment) > EPS.projection)),
    check("renderable-svg", question.prompt.givenViews.every(({ svg }) => svg.startsWith("<svg"))
      && question.choices.every(({ svg }) => svg.startsWith("<svg"))),
    check("shared-display-scale", hasSharedDisplayScale(question)),
    check("difficulty-components", difficultyProblem === null, {
      problem: difficultyProblem,
      difficultyComponents: question.metadata.difficultyComponents,
    }),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches, analyses };
};
