import { EPS, type Segment2, type ValidationCheck } from "@manipat/core";
import { canonicalizeOrthographicView, type OrthographicView } from "@manipat/geometry";
import {
  TFE_DISPLAY_SCALE,
  parseSvgDisplayScale,
  parseSvgViewBox,
} from "./render.js";
import { analyzeTfeChoices } from "./solver.js";
import type { TfeQuestion, TfeValidationResult } from "./types.js";

const segmentLength = ({ a, b }: Segment2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });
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
  const minimumSegments = question.difficulty.band <= 1 ? 4 : question.difficulty.band <= 3 ? 5 : 6;
  const checks = [
    check("given-view-count", question.prompt.givenViews.length === 2),
    check("choice-count", question.choices.length === 4),
    check("unique-choices", new Set(canonicalFingerprints).size === 4),
    check("unique-rendered-choices", new Set(question.choices.map(({ svg }) => svg)).size === question.choices.length),
    check("structural-choice-separation", choiceDifferences.length === 3 && choiceDifferences.every((difference) => difference >= 2)),
    check("distractor-variety", mutationTypes.size >= 2),
    check("target-information", targetSegments >= minimumSegments),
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
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches, analyses };
};
