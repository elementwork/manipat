import { describe, expect, it } from "vitest";
import {
  generateAngleQuestion,
  validateAngleQuestion,
  type AngleQuestion,
} from "../src/index.js";

/** Negative cases (batch 6, audit §7): equal angles have no unique ranking. */
describe("angle negative cases", () => {
  it("rejects a question with two equal angles", () => {
    const question = generateAngleQuestion("equal-angle-negative", 3);
    const source = question.prompt.items[0]!;
    const items = question.prompt.items.map((item, index) =>
      index === 1
        ? {
          ...item,
          angleDegrees: source.angleDegrees,
          // Copy the rendered rays too: the validator measures the drawing,
          // so equal metadata alone would not make the angles equal.
          rayA: [
            item.vertex[0] + (source.rayA[0] - source.vertex[0]),
            item.vertex[1] + (source.rayA[1] - source.vertex[1]),
          ] as const,
          rayB: [
            item.vertex[0] + (source.rayB[0] - source.vertex[0]),
            item.vertex[1] + (source.rayB[1] - source.vertex[1]),
          ] as const,
        }
        : item);
    const tampered: AngleQuestion = {
      ...question,
      prompt: { ...question.prompt, items },
    };
    const validation = validateAngleQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "unique-angle-values")?.passed)
      .toBe(false);
  });

  it("property: generated questions always have distinct angles and one answer", () => {
    for (let index = 0; index < 60; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generateAngleQuestion(`angle-property-${index}`, band);
      const degrees = question.prompt.items.map(({ angleDegrees }) => angleDegrees);
      expect(new Set(degrees).size).toBe(degrees.length);
      expect(validateAngleQuestion(question).matchingChoiceIndices)
        .toEqual([question.correctChoiceIndex]);
    }
  });
});
