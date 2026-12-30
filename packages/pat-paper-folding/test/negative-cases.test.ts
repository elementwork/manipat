import { describe, expect, it } from "vitest";
import {
  generatePaperFoldingQuestion,
  validatePaperFoldingQuestion,
  type PaperFoldingQuestion,
} from "../src/index.js";

/** Negative cases (batch 6, audit §7). */
describe("paper folding negative cases", () => {
  it("rejects a punch placed outside the paper", () => {
    const question = generatePaperFoldingQuestion("punch-outside-negative", 3);
    const tampered: PaperFoldingQuestion = {
      ...question,
      prompt: {
        ...question.prompt,
        punches: question.prompt.punches.map((punch, index) =>
          index === 0 ? [9, 9] as const : punch),
      },
    };
    const validation = validatePaperFoldingQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "punch-placement")?.passed)
      .toBe(false);
  });

  it("rejects tampered choice holes that no longer match the solver", () => {
    const question = generatePaperFoldingQuestion("holes-tamper-negative", 3);
    const correct = question.choices[question.correctChoiceIndex]!;
    const tampered: PaperFoldingQuestion = {
      ...question,
      choices: question.choices.map((choice, index) =>
        index === question.correctChoiceIndex
          ? { ...choice, holes: correct.holes.slice(1) }
          : choice),
    };
    const validation = validatePaperFoldingQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.matchingChoiceIndices).not.toContain(question.correctChoiceIndex);
  });

  it("property: same seed regenerates the identical question at every band", () => {
    for (const band of [1, 2, 3, 4, 5] as const) {
      const first = generatePaperFoldingQuestion("paper-determinism", band);
      const second = generatePaperFoldingQuestion("paper-determinism", band);
      expect(second.id).toBe(first.id);
      expect(second.choices.map(({ holes }) => holes))
        .toEqual(first.choices.map(({ holes }) => holes));
      // Same seed at different bands must not collide on id (audit §6.8).
      if (band > 1) {
        const previous = generatePaperFoldingQuestion("paper-determinism", (band - 1) as 1 | 2 | 3 | 4);
        expect(first.id).not.toBe(previous.id);
      }
    }
  });
});
