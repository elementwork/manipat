import type { Vec2 } from "@manipat/core";
import type { FoldInstruction, PaperFoldingPrompt } from "./types.js";

/**
 * Independent reverse-unfold solver.
 *
 * Input is presentation information only: the fold sequence and the punch
 * positions from the prompt, plus the public sheet model (a `gridSize` x
 * `gridSize` sheet of unit cells). It never reads the annotated answer, the
 * pattern fingerprint, the explanation, or any generator-internal state, and
 * it deliberately re-derives the geometry here instead of reusing the
 * generator's forward layer tracking (`fold.ts`), so a bug in the forward
 * model cannot rubber-stamp itself.
 *
 * Semantics: a punch is a point in the fully folded frame. Walking the fold
 * list backwards, each hole point `p` at stage k has up to two preimages at
 * stage k-1: `p` itself (the layer that stayed put) and its mirror image
 * across fold k's line (the layer that was folded over). A preimage counts
 * only if paper actually occupied that position at stage k-1, which is
 * decided from the fold sequence alone (the footprint of the sheet at each
 * stage). This is what stops a punch in a single-layer region from inventing
 * a mirrored hole in a region the flap never covered.
 *
 * A punch centered exactly on a fold line is its own mirror image, so it
 * contributes exactly one preimage at that step: at the point level this is
 * the mirror-completion rule (half-circle while folded, one complete hole
 * once unfolded, never a mirrored pair and never a half-hole in the final
 * pattern). Punch placement on fold lines is a later batch; nothing here
 * assumes punches avoid fold lines or sit on cell centers.
 */

export interface PaperFoldingSolverPrompt {
  readonly folds: PaperFoldingPrompt["folds"];
  readonly punches: PaperFoldingPrompt["punches"];
}

export interface PaperFoldingSolverInput {
  readonly prompt: PaperFoldingSolverPrompt;
  readonly choices: readonly { readonly holes: readonly Vec2[] }[];
}

const TOLERANCE = 1e-9;

const roundPoint = ([x, y]: Vec2): Vec2 => [
  Math.round(x * 1e9) / 1e9,
  Math.round(y * 1e9) / 1e9,
];

const pointKey = ([x, y]: Vec2): string =>
  `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;

// Signed distance from the fold line, with the same sign convention as
// `FoldInstruction.movingSide`: points whose distance has the moving side's
// sign are the ones that move when the fold is applied.
const signedDistance = (point: Vec2, fold: FoldInstruction): number => {
  const { line } = fold;
  const relative: Vec2 = [point[0] - line.point[0], point[1] - line.point[1]];
  return line.unitDirection[0] * relative[1] - line.unitDirection[1] * relative[0];
};

const reflect = (point: Vec2, fold: FoldInstruction): Vec2 => {
  const { line } = fold;
  const relative: Vec2 = [point[0] - line.point[0], point[1] - line.point[1]];
  const projection = relative[0] * line.unitDirection[0]
    + relative[1] * line.unitDirection[1];
  const foot: Vec2 = [
    line.point[0] + projection * line.unitDirection[0],
    line.point[1] + projection * line.unitDirection[1],
  ];
  return roundPoint([foot[0] * 2 - point[0], foot[1] * 2 - point[1]]);
};

const movesUnder = (point: Vec2, fold: FoldInstruction): boolean => {
  const distance = signedDistance(point, fold);
  return Math.abs(distance) > TOLERANCE && Math.sign(distance) === fold.movingSide;
};

/**
 * Footprint of the sheet at every stage, as the set of occupied unit-cell
 * centers: index 0 is the unfolded sheet, index k is after fold k. Derived
 * from the fold sequence alone.
 */
const stageFootprints = (
  folds: readonly FoldInstruction[],
  gridSize: number,
): readonly (readonly Vec2[])[] => {
  const initial: Vec2[] = Array.from({ length: gridSize * gridSize }, (_, index) => [
    index % gridSize + 0.5,
    Math.floor(index / gridSize) + 0.5,
  ]);
  const footprints: Vec2[][] = [initial];
  for (const fold of folds) {
    const previous = footprints[footprints.length - 1]!;
    const occupied = new Map<string, Vec2>();
    for (const center of previous) {
      const next = movesUnder(center, fold) ? reflect(center, fold) : center;
      occupied.set(pointKey(next), next);
    }
    footprints.push([...occupied.values()]);
  }
  return footprints;
};

/**
 * Whether paper covers `point` given a stage footprint. Paper is the union
 * of the unit squares around the occupied centers, so a point on a shared
 * edge (e.g. a punch centered on a fold line between two cells) counts as
 * covered. For cell-center points this coincides with center membership.
 */
const coveredBy = (point: Vec2, footprint: readonly Vec2[]): boolean =>
  footprint.some(([x, y]) =>
    Math.abs(point[0] - x) <= 0.5 + TOLERANCE
    && Math.abs(point[1] - y) <= 0.5 + TOLERANCE);

/**
 * The unfolded hole positions, derived by reverse-unfolding the punches.
 * Throws if a punch does not land on the folded paper at all.
 */
export const solvePaperFoldingHoles = (
  prompt: PaperFoldingSolverPrompt,
  gridSize = 4,
): readonly Vec2[] => {
  const footprints = stageFootprints(prompt.folds, gridSize);
  const foldedFootprint = footprints[footprints.length - 1]!;
  for (const punch of prompt.punches) {
    if (!coveredBy(punch, foldedFootprint)) {
      throw new RangeError("Punch does not intersect folded paper");
    }
  }

  let holes = new Map<string, Vec2>(
    prompt.punches.map((punch) => [pointKey(punch), roundPoint(punch)]),
  );
  for (let stage = prompt.folds.length; stage >= 1; stage -= 1) {
    const fold = prompt.folds[stage - 1]!;
    const footprintBefore = footprints[stage - 1]!;
    const unfolded = new Map<string, Vec2>();
    for (const point of holes.values()) {
      // Stationary-layer preimage: the point itself, unless it sat on the
      // moving side (paper there would have been carried away by the fold).
      if (!movesUnder(point, fold) && coveredBy(point, footprintBefore)) {
        unfolded.set(pointKey(point), point);
      }
      // Folded-over-layer preimage: the mirror image, which must have sat
      // on the moving side and on paper that existed before the fold. On the
      // fold line the mirror image is the point itself, so the map keeps a
      // single hole (mirror completion, not a pair).
      const mirrored = reflect(point, fold);
      if (movesUnder(mirrored, fold) || Math.abs(signedDistance(point, fold)) <= TOLERANCE) {
        if (coveredBy(mirrored, footprintBefore)) {
          unfolded.set(pointKey(mirrored), mirrored);
        }
      }
    }
    holes = unfolded;
  }
  return [...holes.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
};

const sameHoleSet = (first: readonly Vec2[], second: readonly Vec2[]): boolean => {
  const a = new Set(first.map(pointKey));
  const b = new Set(second.map(pointKey));
  return a.size === b.size && [...a].every((key) => b.has(key));
};

/**
 * Indices of the choices whose hole set equals the solver-derived hole set.
 * Zero indices means no choice is correct; more than one means the question
 * is ambiguous. Both are for the validator to reject.
 */
export const solvePaperFoldingQuestion = (
  input: PaperFoldingSolverInput,
): readonly number[] => {
  const holes = solvePaperFoldingHoles(input.prompt);
  return input.choices.flatMap((choice, index) =>
    sameHoleSet(choice.holes, holes) ? [index] : []);
};
