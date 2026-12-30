import type { Vec2 } from "@manipat/core";
import type { FoldInstruction, PaperFoldingPrompt } from "./types.js";

/**
 * Independent reverse-unfold solver.
 *
 * Input is presentation information only: the fold sequence and the punch
 * positions from the prompt, plus the public sheet model (a `gridSize` x
 * `gridSize` sheet of unit cells). It never reads the annotated answer, the
 * pattern fingerprint, the explanation, or any generator-internal state, and
 * it deliberately re-derives the layer-stack geometry here instead of
 * reusing the generator's forward layer tracking (`fold.ts`), so a bug in
 * the forward model cannot rubber-stamp itself.
 *
 * Why a layer stack, not just hole points: partial folds and peel-back
 * folds move only some of the layers at a position, so a hole point alone
 * does not determine its preimages (after a peel-back, the layer that left
 * a position must not invent a mirrored hole, and the layers that stayed
 * must not be mirrored either). The solver therefore rebuilds the stack
 * from the fold instructions alone — one token per source cell, ordered
 * bottom-to-top at each occupied position — records which folds moved each
 * token, then reverse-unfolds: every token pierced by a punch carries the
 * punch point back through the folds that moved it, in reverse order, to
 * its source position on the unfolded sheet.
 *
 * Fold semantics re-derived here:
 * - full: every token on the moving side reflects across the line;
 * - partial: only tokens on the moving side inside the crease segment
 *   (`extent`) reflect; the rest of that side stays put;
 * - peel-back: only the topmost token at each position reflects, and only
 *   where another token stays underneath.
 * Moving tokens land on top of their destination stack with their relative
 * order reversed, as a physical flap does.
 *
 * Half-holes: a punch centered exactly on a fold line is its own mirror
 * image across that line, so the stationary token and the folded-over token
 * carry it back to the same source point — exactly one complete hole once
 * unfolded (mirror completion), never a mirrored pair and never a half-hole
 * in the final pattern.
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

/** On the moving side of the crease and inside its segment, if restricted. */
const inMovingRegion = (point: Vec2, fold: FoldInstruction): boolean => {
  const distance = signedDistance(point, fold);
  if (Math.abs(distance) <= TOLERANCE || Math.sign(distance) !== fold.movingSide) {
    return false;
  }
  if (fold.extent === undefined) return true;
  const projection = (point[0] - fold.line.point[0]) * fold.line.unitDirection[0]
    + (point[1] - fold.line.point[1]) * fold.line.unitDirection[1];
  return projection >= fold.extent.min - TOLERANCE
    && projection <= fold.extent.max + TOLERANCE;
};

interface Token {
  /** Current cell center. */
  position: Vec2;
  /** Per fold, whether that fold moved this token. */
  readonly movedBy: boolean[];
}

/**
 * Rebuild the layer stack from the fold sequence alone. Tokens start one
 * per source cell; the returned array order is bottom-to-top wherever
 * tokens share a position.
 */
const buildStack = (
  folds: readonly FoldInstruction[],
  gridSize: number,
): readonly Token[] => {
  let tokens: Token[] = Array.from({ length: gridSize * gridSize }, (_, index) => ({
    position: [index % gridSize + 0.5, Math.floor(index / gridSize) + 0.5] as Vec2,
    movedBy: [],
  }));
  for (const fold of folds) {
    const peelBack = (fold.kind ?? "full") === "peel-back";
    // Topmost token at each position, and whether anything stays under it.
    const topAt = new Map<string, Token>();
    const countAt = new Map<string, number>();
    for (const token of tokens) {
      const key = pointKey(token.position);
      topAt.set(key, token);
      countAt.set(key, (countAt.get(key) ?? 0) + 1);
    }
    const moving: Token[] = [];
    const stationary: Token[] = [];
    for (const token of tokens) {
      const key = pointKey(token.position);
      const moves = inMovingRegion(token.position, fold)
        && (!peelBack || (topAt.get(key) === token && (countAt.get(key) ?? 0) >= 2));
      token.movedBy.push(moves);
      if (moves) {
        token.position = reflect(token.position, fold);
        moving.push(token);
      } else {
        stationary.push(token);
      }
    }
    // The flap lands on top, its layer order reversed.
    tokens = [...stationary, ...moving.reverse()];
  }
  return tokens;
};

/**
 * The unfolded hole positions, derived by reverse-unfolding the punches
 * through the layer stack. Throws if a punch does not land on the folded
 * paper at all.
 */
export const solvePaperFoldingHoles = (
  prompt: PaperFoldingSolverPrompt,
  gridSize = 4,
): readonly Vec2[] => {
  const tokens = buildStack(prompt.folds, gridSize);
  const holes = new Map<string, Vec2>();
  for (const punch of prompt.punches) {
    // A punch pierces every token whose unit tile contains its center: the
    // stack at a cell center for an interior punch, or the stacks of the
    // tiles touching a fold line / folded edge for a half-hole punch.
    const pierced = tokens.filter(({ position }) =>
      Math.abs(punch[0] - position[0]) <= 0.5 + TOLERANCE
      && Math.abs(punch[1] - position[1]) <= 0.5 + TOLERANCE);
    if (pierced.length === 0) {
      throw new RangeError("Punch does not intersect folded paper");
    }
    for (const token of pierced) {
      let point: Vec2 = roundPoint(punch);
      for (let index = prompt.folds.length - 1; index >= 0; index -= 1) {
        if (token.movedBy[index] === true) point = reflect(point, prompt.folds[index]!);
      }
      holes.set(pointKey(point), point);
    }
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
