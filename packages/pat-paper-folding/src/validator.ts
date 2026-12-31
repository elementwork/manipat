import { EPS, questionVersionCheck, type ValidationCheck, type Vec2 } from "@manipat/core";
import {
  PAPER_DIFFICULTY_SPECS,
  paperDistanceBandSatisfied,
  type PaperDifficultyComponents,
} from "./difficulty.js";
import {
  applyFold,
  createInitialFoldState,
  foldKindOf,
  signedDistanceFromFold,
} from "./fold.js";
import {
  classifyPunch,
  paperPanelCount,
  renderFoldStep,
  renderHolePattern,
} from "./render.js";
import { solvePaperFoldingHoles, solvePaperFoldingQuestion } from "./solver.js";
import type {
  FoldInstruction,
  PaperFoldingQuestion,
  PaperFoldingValidationResult,
} from "./types.js";

const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });

/**
 * Complete-hole positions: strictly inside the sheet on the half-grid.
 * Mirror-completed half-holes land on fold lines between cell centers, so
 * cell centers alone are too narrow; a hole on the sheet edge would be a
 * half-hole in the final pattern and is rejected here.
 */
const completeHolePosition = ([x, y]: readonly [number, number]): boolean =>
  x > 0 && x < 4 && y > 0 && y < 4
  && Number.isInteger(x * 2) && Number.isInteger(y * 2);

const pointKey = ([x, y]: Vec2): string => `${x},${y}`;
const patternDistance = (first: readonly Vec2[], second: readonly Vec2[]): number => {
  const a = new Set(first.map(pointKey));
  const b = new Set(second.map(pointKey));
  let distance = 0;
  for (const key of a) if (!b.has(key)) distance += 1;
  for (const key of b) if (!a.has(key)) distance += 1;
  return distance;
};

/** Length of the fold line's intersection with the 4x4 sheet. */
const creaseSpanInSheet = (fold: FoldInstruction): number => {
  const { point, unitDirection } = fold.line;
  let min = -Infinity;
  let max = Infinity;
  for (const axis of [0, 1] as const) {
    const direction = unitDirection[axis];
    if (Math.abs(direction) <= EPS.point) {
      if (point[axis] < 0 || point[axis] > 4) return 0;
      continue;
    }
    const t1 = (0 - point[axis]) / direction;
    const t2 = (4 - point[axis]) / direction;
    min = Math.max(min, Math.min(t1, t2));
    max = Math.min(max, Math.max(t1, t2));
  }
  return Math.max(0, max - min);
};

const foldKindsWellFormed = (question: PaperFoldingQuestion): boolean =>
  question.prompt.folds.every((fold, index) => {
    if (fold.extent !== undefined && !(fold.extent.min < fold.extent.max)) return false;
    switch (foldKindOf(fold)) {
      case "full":
        return true;
      case "partial":
        // The crease must genuinely not span the sheet: either restricted
        // to a segment, or a corner diagonal shorter than a full diagonal.
        return fold.extent !== undefined
          || creaseSpanInSheet(fold) < 4 * Math.SQRT2 - 0.01;
      case "peel-back":
        // Peeling back presupposes an earlier fold created the flap.
        return index > 0;
      default:
        return false;
    }
  });

/**
 * Every fold must actually move material, keep it on the sheet, and change
 * the stack. Full/partial folds layer material and never expand the
 * footprint; a peel-back may expand it again (that is its point), so the
 * old "every fold strictly shrinks the footprint" rule no longer applies.
 */
const foldsEffective = (question: PaperFoldingQuestion): boolean => {
  let state = createInitialFoldState();
  const signature = (): string => state.layers
    .map(({ currentCenter, depthOrder }) => `${pointKey(currentCenter)}@${depthOrder}`)
    .join("|");
  for (const fold of question.prompt.folds) {
    const before = signature();
    const occupiedBefore = new Set(state.layers.map(({ currentCenter }) =>
      pointKey(currentCenter))).size;
    const next = applyFold(state, fold);
    const moved = next.layers.filter(({ transformHistory }) =>
      transformHistory[transformHistory.length - 1]?.reflected === true).length;
    if (moved === 0 || moved === next.layers.length) return false;
    if (next.layers.some(({ currentCenter: [x, y] }) =>
      x < 0.5 || x > 3.5 || y < 0.5 || y > 3.5)) return false;
    state = next;
    if (signature() === before) return false;
    if (foldKindOf(fold) !== "peel-back") {
      const occupiedAfter = new Set(state.layers.map(({ currentCenter }) =>
        pointKey(currentCenter))).size;
      if (occupiedAfter > occupiedBefore) return false;
    }
  }
  return true;
};

/**
 * Punch placement (relaxed from the old off-boundaries rule): a punch is
 * either a clean interior punch at a cell center off every fold line, or a
 * half-hole punch centered exactly on a fold line that forms part of the
 * folded edge. Anything in between — near a line, on an interior crease, at
 * a grid intersection, off the half-grid — is ambiguous and rejected.
 */
const punchesWellPlaced = (question: PaperFoldingQuestion): boolean =>
  question.prompt.punches.every((point) => {
    const [x, y] = point;
    if (!(x > 0 && x < 4 && y > 0 && y < 4)) return false;
    if (!Number.isInteger(x * 2) || !Number.isInteger(y * 2)) return false;
    if (Number.isInteger(x) && Number.isInteger(y)) return false;
    const onFoldLine = question.prompt.folds.some(({ line }) =>
      Math.abs(signedDistanceFromFold(point, line)) <= EPS.point);
    if (onFoldLine) return classifyPunch(question.prompt.folds, point) === "half-hole";
    return Number.isInteger(x - 0.5) && Number.isInteger(y - 0.5)
      && question.prompt.folds.every(({ line }) =>
        Math.abs(signedDistanceFromFold(point, line)) > 0.1);
  });

/**
 * Choices contain complete holes only: every hole strictly inside the
 * sheet, rendered as a full filled circle (re-render equality), with no
 * half-circle mark anywhere in a choice SVG.
 */
const choicesHaveNoHalfHoles = (question: PaperFoldingQuestion): boolean =>
  question.choices.every((choice, index) =>
    choice.holes.every(completeHolePosition)
    && !choice.svg.includes("half-hole")
    && choice.svg === renderHolePattern(
      choice.holes,
      `Paper folding choice ${String.fromCharCode(65 + index)}`,
    ));

const metadataConsistent = (question: PaperFoldingQuestion): boolean => {
  const { metadata } = question;
  const foldKinds = question.prompt.folds.map(foldKindOf);
  if (metadata.foldKinds !== undefined
    && JSON.stringify(metadata.foldKinds) !== JSON.stringify(foldKinds)) return false;
  const halfHoleCount = question.prompt.punches.filter((point) =>
    classifyPunch(question.prompt.folds, point) === "half-hole").length;
  if (metadata.halfHoleCount !== undefined
    && metadata.halfHoleCount !== halfHoleCount) return false;
  if (metadata.partialFoldCount !== undefined
    && metadata.partialFoldCount !== foldKinds.filter((kind) => kind === "partial").length) {
    return false;
  }
  if (metadata.peelBackCount !== undefined
    && metadata.peelBackCount !== foldKinds.filter((kind) => kind === "peel-back").length) {
    return false;
  }
  return true;
};


/**
 * Batch-5 difficulty contract, re-derived from the question itself: the
 * recorded components must match the folds/punches/choices, the final
 * hole count must sit in the band's target range, fold/punch counts must
 * be allowed at the band, and the distractor distances must satisfy the
 * band's distance quota. Questions without difficultyComponents are
 * legacy (pre-batch-5) and are rejected by the engine-version check.
 */
const difficultyComponentsConsistent = (
  question: PaperFoldingQuestion,
  solverHoleCount: number,
  wrongDistances: readonly number[],
): boolean => {
  const components = question.metadata.difficultyComponents as
    PaperDifficultyComponents | undefined;
  if (components === undefined) return true;
  const band = question.difficulty.band;
  const spec = PAPER_DIFFICULTY_SPECS[band];
  const foldKinds = question.prompt.folds.map(foldKindOf);
  const halfHoleCount = question.prompt.punches.filter((point) =>
    classifyPunch(question.prompt.folds, point) === "half-hole").length;
  const sortedDistances = [...wrongDistances].sort((a, b) => a - b);
  return components.foldCount === question.prompt.folds.length
    && JSON.stringify(components.foldKinds) === JSON.stringify(foldKinds)
    && components.punchCount === question.prompt.punches.length
    && components.holeCount === solverHoleCount
    && solverHoleCount >= spec.targetHoleRange[0]
    && solverHoleCount <= spec.targetHoleRange[1]
    && JSON.stringify(components.targetHoleRange)
      === JSON.stringify(spec.targetHoleRange)
    && components.distractorDistanceBand.min === spec.distractorDistanceBand.min
    && components.distractorDistanceBand.max === spec.distractorDistanceBand.max
    && components.distractorDistanceBand.preferredMin
      === spec.distractorDistanceBand.preferredMin
    && components.distractorDistanceBand.preferredMax
      === spec.distractorDistanceBand.preferredMax
    && JSON.stringify(components.actualDistances)
      === JSON.stringify(sortedDistances)
    && paperDistanceBandSatisfied(band, wrongDistances)
    && spec.foldCountWeights.some(([count]) => count === components.foldCount)
    && spec.punchCountWeights.some(([count]) => count === components.punchCount)
    && components.partialFoldCount
      === foldKinds.filter((kind) => kind === "partial").length
    && components.peelBackCount
      === foldKinds.filter((kind) => kind === "peel-back").length
    && components.halfHoleCount === halfHoleCount
    && components.distractorMutations.length === 4;
};

export const validatePaperFoldingQuestion = (
  question: PaperFoldingQuestion,
): PaperFoldingValidationResult => {
  // The solver sees presentation information only (folds, punches, choice
  // hole sets). The annotated answer is read here, in the validator, solely
  // to check it against the independently derived solution below.
  const solverInput = {
    prompt: { folds: question.prompt.folds, punches: question.prompt.punches },
    choices: question.choices.map(({ holes }) => ({ holes })),
  };
  const { matches, solverDerivable, solverHoles } = ((): {
    matches: readonly number[];
    solverDerivable: boolean;
    solverHoles: readonly Vec2[];
  } => {
    try {
      const holes = solvePaperFoldingHoles(solverInput.prompt);
      if (holes.length === 0) {
        return { matches: [], solverDerivable: false, solverHoles: holes };
      }
      return {
        matches: solvePaperFoldingQuestion(solverInput),
        solverDerivable: true,
        solverHoles: holes,
      };
    } catch {
      // e.g. a punch that misses the folded paper: fail, do not throw.
      return { matches: [], solverDerivable: false, solverHoles: [] };
    }
  })();
  const allHoles = question.choices.flatMap(({ holes }) => holes);
  const correct = question.choices[question.correctChoiceIndex]?.holes ?? [];
  const wrongDistances = question.choices.flatMap(({ holes }, index) =>
    index === question.correctChoiceIndex ? [] : [patternDistance(correct, holes)]);
  const expectedPanelCount = paperPanelCount(question.prompt.folds);
  // Panel sequence: original sheet, one panel after each fold (peel-back
  // panels labelled as such), punch panel. Comparing against a fresh render
  // of each step also proves the first panel is the unfolded sheet rather
  // than the state after fold 1.
  const panelSequenceMatches = question.prompt.stepSvgs.length === expectedPanelCount
    && question.prompt.stepSvgs.every((svg, step) =>
      svg === renderFoldStep(question.prompt.folds, question.prompt.punches, step));
  const checks = [
    questionVersionCheck(question),
    check("fold-count", question.prompt.folds.length >= 1 && question.prompt.folds.length <= 3),
    check("fold-kinds", foldKindsWellFormed(question)),
    check("panel-count", question.prompt.stepSvgs.length === expectedPanelCount
      && question.explanation.panelCount === expectedPanelCount),
    check("panel-sequence", panelSequenceMatches),
    check("effective-folds", foldsEffective(question)),
    check("choice-count", question.choices.length === 5),
    check("unique-choices", new Set(question.choices.map(({ fingerprint }) => fingerprint)).size === 5),
    // Batch-5 questions are judged by the band distance quota (band 5
    // deliberately allows one distance-1 near miss); legacy questions
    // keep the old at-least-two-robust-distractors rule.
    check("choice-diversity", question.metadata.difficultyComponents !== undefined
      ? paperDistanceBandSatisfied(question.difficulty.band, wrongDistances)
      : wrongDistances.every((distance) => distance >= 1)
        && wrongDistances.filter((distance) => distance >= 2).length >= 2),
    check("difficulty-components", difficultyComponentsConsistent(
      question,
      solverHoles.length,
      wrongDistances,
    )),
    check("solver-derivable", solverDerivable),
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("hole-positions", allHoles.every(completeHolePosition)
      && solverHoles.every(completeHolePosition)),
    check("no-half-holes-in-choices", choicesHaveNoHalfHoles(question)),
    check("punch-placement", punchesWellPlaced(question)),
    check("metadata-consistent", metadataConsistent(question)),
    check("renderable", question.prompt.stepSvgs.every((svg) => svg.startsWith("<svg"))
      && question.choices.every(({ svg }) => svg.startsWith("<svg"))),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches };
};
