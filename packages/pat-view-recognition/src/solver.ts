import { canonicalizeOrthographicView } from "@manipat/geometry";
import type { TfeQuestion } from "./types.js";

export const solveTfeQuestion = (question: TfeQuestion): readonly number[] =>
  question.choices.flatMap((choice, index) =>
    canonicalizeOrthographicView(choice.view.frame, choice.view.visible, choice.view.hidden).fingerprint === question.prompt.targetFingerprint ? [index] : [],
  );
