import {
  ENGINE_VERSION,
  QUESTION_SCHEMA_VERSION,
  questionVersionCheck,
  questionVersionProblem,
} from "@manipat/core";
import { describe, expect, it } from "vitest";
import { PAT_CATEGORIES, createPatEngine, type AnyPatQuestion } from "../src/index.js";

/**
 * Legacy-question policy (re-audit leftover 5): engine 0.2.0 / schema 2
 * questions carry mandatory difficultyComponents; anything stamped by
 * an older engine is rejected identically by every category validator
 * with a readable regenerate reason. Stored questions must be
 * regenerated, never silently reused.
 */
describe("legacy question version policy", () => {
  it("stamps current versions and validates fresh questions in all categories", async () => {
    const engine = await createPatEngine();
    expect(engine.engineVersion).toBe(ENGINE_VERSION);
    for (const type of PAT_CATEGORIES) {
      const question = await engine.generate({
        type,
        seed: `legacy-version:${type}`,
        difficulty: 3,
      });
      expect(question.engineVersion, type).toBe(ENGINE_VERSION);
      expect(question.schemaVersion, type).toBe(QUESTION_SCHEMA_VERSION);
      expect(question.metadata.difficultyComponents, type).toBeDefined();
      expect(questionVersionProblem(question), type).toBeNull();
      expect(engine.validate(question), type).toMatchObject(
        type === "aperture"
          ? { passed: false, status: "incomplete", type }
          : { passed: true, status: "passed", type },
      );
    }
  }, 120_000);

  it("rejects old-engine, old-schema, and missing-components variants in all categories", async () => {
    const engine = await createPatEngine();
    for (const type of PAT_CATEGORIES) {
      const question = await engine.generate({
        type,
        seed: `legacy-version:${type}`,
        difficulty: 3,
      });
      const metadataWithoutComponents: Record<string, unknown> = {
        ...question.metadata,
      };
      delete metadataWithoutComponents.difficultyComponents;
      const variants: readonly (readonly [string, AnyPatQuestion])[] = [
        ["old engineVersion", { ...question, engineVersion: "0.1.0" }],
        ["missing schemaVersion", {
          ...question,
          schemaVersion: undefined,
        } as unknown as AnyPatQuestion],
        ["old schemaVersion", { ...question, schemaVersion: 1 }],
        ["missing difficultyComponents", {
          ...question,
          metadata: metadataWithoutComponents,
        } as AnyPatQuestion],
        ["fully legacy", {
          ...question,
          engineVersion: "0.1.0",
          schemaVersion: undefined,
          metadata: metadataWithoutComponents,
        } as unknown as AnyPatQuestion],
      ];
      for (const [label, variant] of variants) {
        const result = engine.validate(variant);
        expect(result.passed, `${type} ${label}`).toBe(false);
        expect(result.failures, `${type} ${label}`).toContain("engine-version");
        const check = questionVersionCheck(variant);
        expect(check.passed, `${type} ${label}`).toBe(false);
        expect(
          (check.details as { reason: string }).reason,
          `${type} ${label}`,
        ).toContain("regenerate");
      }
    }
  }, 120_000);

  it("rejects the superseded cube painting convention", async () => {
    const engine = await createPatEngine();
    const question = await engine.generate({
      type: "cube-counting",
      seed: "legacy-version:cube-counting",
      difficulty: 3,
    });
    if (question.type !== "cube-counting") throw new Error("expected cube question");
    const legacy = {
      ...question,
      prompt: {
        ...question.prompt,
        figure: {
          ...question.prompt.figure,
          paintingConvention: "exposed-except-bottom",
        },
      },
    } as unknown as AnyPatQuestion;
    const result = engine.validate(legacy);
    expect(result.passed).toBe(false);
    expect(result.failures).toContain("painting-convention");
  }, 60_000);
});
