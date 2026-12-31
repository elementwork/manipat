import {
  canonicalStringify,
  questionVersionCheck,
  type JsonValue,
  type ValidationCheck,
  type Vec2,
  type Vec3,
} from "@manipat/core";
import {
  FORM_DIFFICULTY_SPECS,
  FORM_FAMILY_COMPLEXITY,
  measureDeformationPct,
  type FormDifficultyComponents,
} from "./difficulty.js";
import { facesArePlanar } from "./patterns.js";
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
  || question.metadata.choiceModel === "dimensional-geometry-v3"
  || question.metadata.choiceModel === "patterned-geometry-v4";

const usesPatternedGeometry = (question: FormDevelopmentQuestion): boolean =>
  question.metadata.choiceModel === "patterned-geometry-v4";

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
  const patternedModel = usesPatternedGeometry(question);
  const choiceVertices = question.choices.map(({ vertices }) => vertices ?? sourceVertices);
  const separations = choiceVertices.map((vertices) => geometrySeparation(sourceVertices, vertices));
  // Presented difference between two choices, ignoring view turn: a
  // marking/chirality distractor legitimately shares the correct solid's
  // vertices, so separation is judged on the whole presentation (solid
  // geometry, chirality, drawn faces and markings), not vertices alone.
  const presentedKey = (index: number): string => {
    const choice = question.choices[index]!;
    return canonicalStringify({
      chirality: choice.chirality,
      presentedFaces: choice.presentedFaces ?? null,
      patterns: choice.patterns,
    } as unknown as JsonValue);
  };
  // Batch-5 deformation distractors are deliberately subtle (5-8% at
  // band 5, a separation ratio of 0.025-0.04), so the meaningful-
  // difference threshold follows the band's smallest deformation
  // instead of the legacy fixed 0.04.
  const difficultyComponents = question.metadata.difficultyComponents as
    FormDifficultyComponents | undefined;
  const minSeparation = difficultyComponents === undefined
    ? 0.04
    : FORM_DIFFICULTY_SPECS[question.difficulty.band].deformationBandPct[0]
      / 200 * 0.85;
  const meaningfullyDifferent = (first: number, second: number): boolean =>
    geometrySeparation(choiceVertices[first]!, choiceVertices[second]!)
      >= minSeparation
    || presentedKey(first) !== presentedKey(second);
  let pairwiseSeparated = true;
  if (geometricModel) {
    for (let first = 0; first < choiceVertices.length; first += 1) {
      for (let second = first + 1; second < choiceVertices.length; second += 1) {
        if (patternedModel) {
          if (!meaningfullyDifferent(first, second)) pairwiseSeparated = false;
        } else if (geometrySeparation(choiceVertices[first]!, choiceVertices[second]!) < 0.04) {
          pairwiseSeparated = false;
        }
      }
    }
  }
  const correctIndex = question.correctChoiceIndex;
  const netPatternedFaceIds = question.prompt.net.faces
    .filter(({ pattern }) => pattern !== undefined)
    .map(({ faceId }) => faceId)
    .sort();
  const correctChoice = question.choices[correctIndex];
  const correctPatternedFaceIds = (correctChoice?.presentedFaces ?? [])
    .filter(({ pattern }) => pattern !== undefined)
    .map(({ faceId }) => faceId)
    .sort();
  const markedFaceIds = [...question.explanation.markedFaces].sort();
  const patternedFacesConsistent = !patternedModel || (
    netPatternedFaceIds.length >= 2
    && JSON.stringify(netPatternedFaceIds) === JSON.stringify(markedFaceIds)
    && JSON.stringify(netPatternedFaceIds) === JSON.stringify(correctPatternedFaceIds)
    && question.metadata.patternedFaceCount === netPatternedFaceIds.length
    && Array.isArray(question.metadata.distractorKinds)
    && question.metadata.distractorKinds.length === 3
    && typeof question.metadata.solidFamily === "string"
    && typeof question.metadata.netLayoutSignature === "string"
  );
  // Batch-5 difficulty contract, re-derived from the question: recorded
  // components must match the choices, every deformation distractor's
  // measured percentage must sit inside the band, the distractor kinds
  // must form one of the band's ladder plans, and patterned-face count /
  // solid family must be allowed at the band. Legacy questions without
  // difficultyComponents are rejected by the engine-version check.
  const difficultyComponentsConsistent = ((): boolean => {
    if (difficultyComponents === undefined) return true;
    const band = question.difficulty.band;
    const spec = FORM_DIFFICULTY_SPECS[band];
    const measuredPcts = question.choices
      .flatMap((choice, index) => index === correctIndex
        ? []
        : [measureDeformationPct(sourceVertices, choice.vertices ?? sourceVertices)])
      .filter((pct) => pct > 0.5)
      .sort((a, b) => a - b);
    const deformationCount = difficultyComponents.distractorKinds
      .filter((kind) => kind === "geometry-deformation").length;
    const sortedKinds = [...difficultyComponents.distractorKinds].sort();
    return JSON.stringify(difficultyComponents.deformationBandPct)
        === JSON.stringify(spec.deformationBandPct)
      && measuredPcts.length === deformationCount
      && measuredPcts.every((pct) => pct >= spec.deformationBandPct[0] - 1e-6
        && pct <= spec.deformationBandPct[1] + 1e-6)
      && difficultyComponents.deformationPcts.length === measuredPcts.length
      && difficultyComponents.deformationPcts.every((pct, index) =>
        Math.abs(pct - measuredPcts[index]!) <= 0.01)
      && spec.distractorPlans.some((plan) =>
        JSON.stringify([...plan.kinds].sort()) === JSON.stringify(sortedKinds))
      && JSON.stringify(difficultyComponents.distractorKinds)
        === JSON.stringify(question.metadata.distractorKinds)
      && difficultyComponents.patternedFaces === netPatternedFaceIds.length
      && difficultyComponents.patternedFaces >= spec.patternedFaceRange[0]
      && difficultyComponents.patternedFaces <= spec.patternedFaceRange[1]
      && difficultyComponents.solidFamily === question.metadata.solidFamily
      && spec.solidFamilies.includes(difficultyComponents.solidFamily)
      && difficultyComponents.familyComplexity
        === FORM_FAMILY_COMPLEXITY[difficultyComponents.solidFamily]
      && JSON.stringify(difficultyComponents.viewQuarterTurns)
        === JSON.stringify(question.choices.map(
          ({ viewQuarterTurns }) => viewQuarterTurns ?? 0,
        ))
      && difficultyComponents.correctViewQuarterTurn
        === (correctChoice?.viewQuarterTurns ?? 0);
  })();
  const checks = [
    questionVersionCheck(question),
    check("valid-net", net.valid),
    check("difficulty-components", difficultyComponentsConsistent),
    check("four-choices", question.choices.length === 4),
    check("choice-geometry", !geometricModel || question.choices.every(
      ({ vertices }) => vertices !== undefined && vertices.length === sourceVertices.length)),
    check("unique-choices", new Set(question.choices.map(({ fingerprint }) => fingerprint)).size === 4),
    check("unique-rendered-choices", new Set(question.choices.map(({ svg }) => renderedChoiceKey(svg))).size === question.choices.length),
    check("meaningful-geometric-separation", !geometricModel || question.choices.every((_, index) =>
      index === correctIndex
      || (separations[index] ?? 0) >= 0.055
      || (patternedModel && meaningfullyDifferent(index, correctIndex)))),
    check("pairwise-geometric-separation", !geometricModel || pairwiseSeparated),
    // Exactly one choice folds from the net, it is the recorded answer, and
    // every distractor is genuinely non-foldable under the solver (a second
    // foldable choice or a foldable distractor fails validation).
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("distractors-not-foldable", question.choices.every((_, index) =>
      index === question.correctChoiceIndex || !matches.includes(index))),
    // Markings are judged by the solver (exactly-one-answer above); this
    // check keeps the recorded marking metadata honest: net, explanation,
    // correct choice, and metadata must agree on the marked faces, and
    // the statistics fields coordinators sample must be present.
    check("patterned-faces-consistent", patternedFacesConsistent),
    // No drawn face may be a non-planar twisted quad: deformations are
    // constrained to planar faces (audit taper defect).
    check("choice-faces-planar", question.choices.every((choice) =>
      choice.presentedFaces === undefined
      || choice.vertices === undefined
      || facesArePlanar(choice.vertices, choice.presentedFaces))),
    check("renderable", question.prompt.svg.startsWith("<svg") && question.choices.every(({ svg }) => svg.startsWith("<svg"))),
    check("shared-display-scale", hasSharedDisplayScale(question)),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches };
};
