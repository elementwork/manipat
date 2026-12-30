import type { ValidationCheck, Vec2, Vec3 } from "@manipat/core";
import { verifyNet } from "./nets.js";
import {
  FORM_DISPLAY_SCALE,
  foldedChoiceDisplayPoints,
  netDisplayPoints,
  parseSvgDisplayScale,
  parseSvgViewBox,
} from "./render.js";
import { solveFormDevelopmentQuestion } from "./solver.js";
import type {
  FormDevelopmentQuestion,
  FormDevelopmentValidationResult,
} from "./types.js";

const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });
const distance = (a: Vec3, b: Vec3): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const geometrySeparation = (
  source: readonly Vec3[],
  candidate: readonly Vec3[],
): number => {
  if (source.length !== candidate.length || source.length === 0) return Number.POSITIVE_INFINITY;
  const xs = source.map(([x]) => x);
  const ys = source.map(([, y]) => y);
  const zs = source.map(([, , z]) => z);
  const span = Math.max(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
    Math.max(...zs) - Math.min(...zs),
    1e-9,
  );
  return Math.max(...source.map((vertex, index) =>
    distance(vertex, candidate[index] ?? vertex) / span));
};

const usesDimensionalGeometry = (question: FormDevelopmentQuestion): boolean =>
  question.metadata.choiceModel === "dimensional-geometry-v2"
  || question.metadata.choiceModel === "dimensional-geometry-v3";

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

const pointsExtent = (
  points: readonly Vec2[],
): { width: number; height: number } => ({
  width: Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x)),
  height: Math.max(...points.map(([, y]) => y)) - Math.min(...points.map(([, y]) => y)),
});

const extentMatches = (
  svg: string,
  modelPoints: readonly Vec2[],
): boolean => {
  const serialized = svgPolygonExtent(svg);
  if (serialized === null || modelPoints.length === 0) return false;
  const model = pointsExtent(modelPoints);
  return Math.abs(serialized.width - model.width) <= 1e-4
    && Math.abs(serialized.height - model.height) <= 1e-4;
};

/**
 * True shared-scale assertion (audit P0-4 / §2.6), verified from the rendered
 * SVGs: net and choices declare data-display-scale = 1 (model units), all
 * viewBoxes have the identical size recorded in metadata (origins may differ
 * by translation), and each figure's serialized polygon extent equals its
 * model-unit extent — the net's flat extent and each choice's projected
 * visible-face extent — so a per-figure renormalization fails here.
 */
const hasSharedDisplayScale = (question: FormDevelopmentQuestion): boolean => {
  const svgs = [question.prompt.svg, ...question.choices.map(({ svg }) => svg)];
  const viewBoxes = svgs.map(parseSvgViewBox);
  const first = viewBoxes[0];
  if (first === undefined || first === null) return false;
  const size = first[2];
  if (size <= 0 || first[3] !== size) return false;
  if (!viewBoxes.every((viewBox) =>
    viewBox !== null && viewBox[2] === size && viewBox[3] === size)) return false;
  if (!svgs.every((svg) => parseSvgDisplayScale(svg) === FORM_DISPLAY_SCALE)) return false;
  if (question.metadata.displayScale !== FORM_DISPLAY_SCALE) return false;
  if (question.metadata.sharedViewBoxSize !== size) return false;
  if (!extentMatches(question.prompt.svg, netDisplayPoints(question.prompt.net))) return false;
  return question.choices.every((choice) =>
    extentMatches(
      choice.svg,
      foldedChoiceDisplayPoints(question.prompt.polyhedron, choice),
    ));
};

/**
 * Rendered-choice identity with the per-choice letter removed. Comparing raw
 * SVG strings was vacuous because every title/aria-label carries its choice
 * letter (audit P0-8); two choices drawing the same solid must fail here.
 */
const renderedChoiceKey = (svg: string): string => svg
  .replace(/<title>[^<]*<\/title>/gu, "<title/>")
  .replace(/aria-label="[^"]*"/gu, "aria-label=\"\"");

export const validateFormDevelopmentQuestion = (
  question: FormDevelopmentQuestion,
): FormDevelopmentValidationResult => {
  const net = verifyNet(question.prompt.polyhedron, question.prompt.net);
  // Independent fold reconstruction from presentation geometry only: the
  // matching choices are exactly those that can be folded from the net.
  const matches = solveFormDevelopmentQuestion(question);
  const sourceVertices = question.prompt.polyhedron.vertices;
  const geometricModel = usesDimensionalGeometry(question);
  const choiceVertices = question.choices.map(({ vertices }) => vertices ?? sourceVertices);
  const separations = choiceVertices.map((vertices) => geometrySeparation(sourceVertices, vertices));
  let pairwiseSeparated = true;
  if (geometricModel) {
    for (let first = 0; first < choiceVertices.length; first += 1) {
      for (let second = first + 1; second < choiceVertices.length; second += 1) {
        if (geometrySeparation(choiceVertices[first]!, choiceVertices[second]!) < 0.04) pairwiseSeparated = false;
      }
    }
  }
  const checks = [
    check("valid-net", net.valid),
    check("four-choices", question.choices.length === 4),
    check("choice-geometry", !geometricModel || question.choices.every(
      ({ vertices }) => vertices !== undefined && vertices.length === sourceVertices.length)),
    check("unique-choices", new Set(question.choices.map(({ fingerprint }) => fingerprint)).size === 4),
    check("unique-rendered-choices", new Set(question.choices.map(({ svg }) => renderedChoiceKey(svg))).size === question.choices.length),
    check("meaningful-geometric-separation", !geometricModel || question.choices.every((_, index) =>
      index === question.correctChoiceIndex || (separations[index] ?? 0) >= 0.055)),
    check("pairwise-geometric-separation", !geometricModel || pairwiseSeparated),
    // Exactly one choice folds from the net, it is the recorded answer, and
    // every distractor is genuinely non-foldable under the solver (a second
    // foldable choice or a foldable distractor fails validation).
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("distractors-not-foldable", question.choices.every((_, index) =>
      index === question.correctChoiceIndex || !matches.includes(index))),
    // Solver scope boundary: face markings are not judged yet, so a marked
    // question cannot be certified unique and fails closed until the
    // marking-aware solver lands.
    check("pattern-free-solver-scope",
      question.prompt.net.faces.every(({ pattern }) => pattern === undefined)
      && question.choices.every(({ patterns }) => Object.keys(patterns).length === 0)),
    check("renderable", question.prompt.svg.startsWith("<svg") && question.choices.every(({ svg }) => svg.startsWith("<svg"))),
    check("shared-display-scale", hasSharedDisplayScale(question)),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches };
};
