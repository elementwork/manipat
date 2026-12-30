import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  angleLayoutIsIsolated,
  generateAngleQuestion,
  isAngleChoiceSetIdentifiable,
  kendallDistance,
  renderAnglePrompt,
  renderedAngleItems,
  segmentsIntersect,
  validateAngleQuestion,
  type AngleQuestion,
} from "../src/index.js";

const adjacentSwap = (order: readonly number[], index: number): readonly number[] => {
  const result = [...order];
  [result[index], result[index + 1]] = [result[index + 1]!, result[index]!];
  return result;
};

describe("angle discrimination", () => {
  it("is deterministic and independently solvable", () => {
    const first = generateAngleQuestion("angle-replay", 4);
    const second = generateAngleQuestion("angle-replay", 4);
    expect(canonicalStringify(first as unknown as JsonValue)).toBe(
      canonicalStringify(second as unknown as JsonValue),
    );
    expect(validateAngleQuestion(first).matchingChoiceIndices).toEqual([first.correctChoiceIndex]);
  });

  it("rejects the old star-centre choice set that leaked the answer", () => {
    const question = generateAngleQuestion("angle-star-negative", 3);
    const correctOrder = question.choices[question.correctChoiceIndex]!.order;
    // The pre-fix construction: correct order plus all three adjacent swaps.
    const starChoices = [
      { order: adjacentSwap(correctOrder, 0) },
      { order: correctOrder },
      { order: adjacentSwap(correctOrder, 1) },
      { order: adjacentSwap(correctOrder, 2) },
    ];
    expect(isAngleChoiceSetIdentifiable(starChoices.map(({ order }) => order))).toBe(true);
    const leaked: AngleQuestion = {
      ...question,
      choices: starChoices,
      correctChoiceIndex: 1,
    };
    const validation = validateAngleQuestion(leaked);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "choice-set-not-identifiable")?.passed)
      .toBe(false);
    // The leak is the only defect: distractors are still legal near misses.
    expect(validation.checks.find(({ id }) => id === "distractor-distance")?.passed).toBe(true);
    expect(validation.matchingChoiceIndices).toEqual([1]);
  });

  it("never produces an identifiable choice set or crossing layout across seeds", () => {
    let identifiable = 0;
    let crossing = 0;
    for (let index = 0; index < 2_000; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generateAngleQuestion(`angle-distribution-${index}`, band);
      const orders = question.choices.map(({ order }) => order);
      if (isAngleChoiceSetIdentifiable(orders)) identifiable += 1;

      // Independent restatement of the leak: a unique option one adjacent
      // swap from all others, or a unique option within Kendall distance 2
      // of all others, would determine the answer from the set alone.
      const starCentres = orders.filter((order) =>
        orders.every((other) => other === order || kendallDistance(order, other) === 1));
      const plausibleCentres = orders.filter((order) =>
        orders.every((other) => other === order || kendallDistance(order, other) <= 2));
      expect(starCentres.length, `seed ${index}`).not.toBe(1);
      expect(plausibleCentres.length, `seed ${index}`).toBeGreaterThanOrEqual(2);

      const correctOrder = orders[question.correctChoiceIndex]!;
      const distractorDistances = orders
        .filter((_, choiceIndex) => choiceIndex !== question.correctChoiceIndex)
        .map((order) => kendallDistance(correctOrder, order));
      expect(distractorDistances.every((distance) => distance === 1 || distance === 2)).toBe(true);
      expect(distractorDistances).toContain(1);
      expect(distractorDistances).toContain(2);
      expect(orders.every((order) =>
        [...order].sort((a, b) => a - b).join(",") === "1,2,3,4")).toBe(true);

      if (!angleLayoutIsIsolated(question.prompt.items)) crossing += 1;
      // Segment-level restatement: no ray of one angle meets a ray of another,
      // and rendered bounding boxes are pairwise disjoint.
      const rendered = renderedAngleItems(question.prompt.items);
      for (let first = 0; first < rendered.length; first += 1) {
        for (let second = first + 1; second < rendered.length; second += 1) {
          const a = rendered[first]!;
          const b = rendered[second]!;
          const boxesOverlap = a.bounds.minX < b.bounds.maxX && b.bounds.minX < a.bounds.maxX
            && a.bounds.minY < b.bounds.maxY && b.bounds.minY < a.bounds.maxY;
          expect(boxesOverlap, `seed ${index}`).toBe(false);
          for (const aEnd of [a.rayA, a.rayB]) {
            for (const bEnd of [b.rayA, b.rayB]) {
              expect(
                segmentsIntersect(a.vertex, aEnd, b.vertex, bEnd),
                `seed ${index}`,
              ).toBe(false);
            }
          }
        }
      }
    }
    expect(identifiable).toBe(0);
    expect(crossing).toBe(0);
  }, 60_000);

  it("rejects a layout whose angles overlap", () => {
    const question = generateAngleQuestion("angle-layout-negative", 3);
    const [first, second, ...rest] = question.prompt.items;
    // Move the second angle on top of the first, keeping its shape.
    const dx = first!.vertex[0] - second!.vertex[0];
    const dy = first!.vertex[1] - second!.vertex[1];
    const shifted = {
      ...second!,
      vertex: first!.vertex,
      rayA: [second!.rayA[0] + dx, second!.rayA[1] + dy] as const,
      rayB: [second!.rayB[0] + dx, second!.rayB[1] + dy] as const,
    };
    const items = [first!, shifted, ...rest];
    const overlapping: AngleQuestion = {
      ...question,
      prompt: { items, svg: renderAnglePrompt(items) },
    };
    const validation = validateAngleQuestion(overlapping);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "layout-isolated")?.passed).toBe(false);
  });

  it("validates 10,000 seeds across all difficulty bands", () => {
    for (let index = 0; index < 10_000; index += 1) {
      const question = generateAngleQuestion(`angle-${index}`, ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5);
      expect(validateAngleQuestion(question).passed, `angle-${index}`).toBe(true);
    }
  }, 60_000);
});
