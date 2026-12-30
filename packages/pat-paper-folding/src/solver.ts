import { EPS, type Vec2 } from "@manipat/core";
import { reflectPoint, signedDistanceFromFold } from "./fold.js";
import type { PaperFoldingPrompt, PaperFoldingQuestion } from "./types.js";

export const holeKey = (holes: readonly Vec2[]): string =>
  holes.map(p => p.join(",")).sort().join("|");

// Invert the fold map, independently of the generator's layer IDs. A point
// on the vacated half has no preimage. Discard branches outside the sheet.
export const tracePunch = (folds: PaperFoldingPrompt["folds"], punch: Vec2): readonly Vec2[] => {
  let paths = [{ point: punch, crease: false }];
  for (const { line, movingSide } of [...folds].reverse()) {
    paths = paths.flatMap(({ point, crease }) => {
      const d = movingSide * signedDistanceFromFold(point, line);
      if (d > EPS.point) return [];
      if (Math.abs(d) <= EPS.point) return [{ point, crease: true }];
      return [{ point, crease }, { point: reflectPoint(point, line), crease }];
    }).filter(({ point: [x, y] }) => x > 0 && y > 0 && x < 4 && y < 4);
  }
  return paths.some(p => p.crease) ? [] : paths.map(p => p.point);
};

export const solvePaperFoldingQuestion = (
  question: PaperFoldingQuestion,
): readonly number[] => {
  const { folds, punches } = question.prompt;
  if (folds.length > 3 || !punches.length || punches.length > 2) return [];
  const paths = punches.map(point => tracePunch(folds, point));
  if (paths.some(path => !path.length)) return [];
  const expected = holeKey(paths.flat());
  return question.choices.flatMap((choice, index) => holeKey(choice.holes) === expected ? [index] : []);
};
