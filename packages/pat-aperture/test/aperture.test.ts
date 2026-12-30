import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  apertureContains,
  createApertureGenerator,
  validateApertureQuestion,
} from "../src/index.js";

it("rejects an edge bridging a concave notch even when all vertices fit", () => {
  const bounds = { min: [0, 0], max: [6, 6] } as const;
  const opening = { bounds, polygons: [[[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [2, 2], [2, 6], [0, 6]]] } as const;
  const bridge = { bounds, polygons: [[[1, 1], [5, 1], [5, 5], [1, 5]]] } as const;
  expect(apertureContains(opening, bridge)).toBe(false);
  expect(apertureContains(opening, opening)).toBe(true);
});

describe("ApertureGenerator", () => {
  it("reproduces complete questions from a seed", async () => {
    const generator = await createApertureGenerator();
    const first = generator.generate("aperture-replay-001", 3);
    const second = generator.generate("aperture-replay-001", 3);
    expect(canonicalStringify(first as unknown as JsonValue)).toBe(
      canonicalStringify(second as unknown as JsonValue),
    );
  });

  it("generates 1,000 valid candidates with complex source geometry at hard bands", async () => {
    const generator = await createApertureGenerator();
    const templates = new Set<string>();
    let advancedTemplateCount = 0;
    for (let index = 0; index < 1_000; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generator.generate(`phase1-${index}`, band);
      const validation = validateApertureQuestion(question);
      expect(validation.passed, `seed phase1-${index}`).toBe(true);
      expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      expect(new Set(question.choices.map(({ svg }) => svg)).size).toBe(5);
      expect(Number(question.metadata.pictorialSubdivisions ?? 0)).toBe(12);
      expect(Number(question.metadata.projectionComplexity ?? 0)).toBeGreaterThanOrEqual(
        band === 1 ? 4 : band === 2 ? 5 : 6,
      );
      if (question.metadata.modelTier === "golden-complex-v3") advancedTemplateCount += 1;
      if (band >= 4) {
        expect(question.metadata.modelTier, `seed phase1-${index}`).toBe("golden-complex-v3");
        expect(Number(question.metadata.semanticFeatureCount ?? 0)).toBeGreaterThanOrEqual(4);
      }
      templates.add(question.templateId);
    }
    expect(templates.size).toBeGreaterThanOrEqual(16);
    expect(advancedTemplateCount).toBeGreaterThan(500);
  }, 180_000);

  it("rejects a duplicated choice", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("duplicate-check", 2);
    const tampered = {
      ...question,
      choices: [question.choices[0], question.choices[0], ...question.choices.slice(2)],
    };
    expect(validateApertureQuestion(tampered).passed).toBe(false);
  });
});
it("offers close proportion traps on expert items", async () => {
  const generator = await createApertureGenerator();
  let close = 0;
  for (let i = 0; i < 40; ++i) {
    const q = generator.generate(`close-${i}`, 5);
    close += q.choices.filter(c => c.distractorReason?.details?.mutation === "near-proportion").length;
  }
  expect(close).toBeGreaterThan(40);
});
