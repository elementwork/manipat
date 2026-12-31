import { describe, expect, it } from "vitest";
import {
  ConfigurationError,
  GenerationTargetError,
  createPatEngine,
  generateBatch,
  validateBatchConfig,
  type AnyPatQuestion,
  type BatchConfig,
  type DifficultyBand,
  type PatEngine,
} from "../src/index.js";

/** Minimal angle-shaped stub question; only batch-relevant fields matter. */
const stubQuestion = (
  id: string,
  letter: number,
  fingerprint: string,
  type: "angle" | "cube-counting" = "angle",
): AnyPatQuestion => ({
  id,
  engineVersion: "0.2.0",
  schemaVersion: 2,
  type,
  seed: `stub:${id}`,
  templateId: "stub",
  templateVersion: 1,
  // Geometry varies with the fingerprint so distinct stubs are not
  // semantic near-duplicates (batch 6); identical fingerprints stay exact.
  prompt: type === "angle"
    ? {
      items: [0, 1, 2, 3].map((index) => ({
        id: index + 1,
        angleDegrees: 20 + index * 7
          + [...fingerprint].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 5 * 3,
      })),
      svg: "<svg></svg>",
    }
    : {
      figure: {
        id: "fig",
        cubes: Array.from(
          { length: 3 + ([...fingerprint].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4) * 3 },
          (_, index) => ({ x: index, y: 0, z: 0 }),
        ),
        svg: "<svg></svg>", fingerprint: "fig",
        paintingConvention: "exposed-except-ground-bottom", floatingCount: 0,
      },
      targetPaintedFaces: 2,
    },
  choices: type === "angle"
    ? [0, 1, 2, 3].map((index) => ({ order: [index] }))
    : [0, 1, 2, 3, 4],
  correctChoiceIndex: letter,
  explanation: type === "angle"
    ? { type: "angle", measuredDegrees: {}, orderSmallestToLargest: [] }
    : { type: "cube-counting", targetPaintedFaces: 2, matchingCubes: [], count: 0 },
  difficulty: { raw: 0, normalized: 0, band: 3, components: {} },
  validation: { passed: true, checks: [] },
  fingerprints: type === "angle" ? { items: fingerprint } : { figure: fingerprint },
  metadata: {},
}) as unknown as AnyPatQuestion;

interface StubScript {
  /** One entry per attempt: a group to return, or an error to throw. */
  readonly groups: readonly (readonly AnyPatQuestion[] | Error)[];
  readonly invalidIds?: ReadonlySet<string>;
}

const stubEngine = (script: StubScript): PatEngine => {
  let attempt = 0;
  return {
    generateCandidateGroup: async () => {
      const entry = script.groups[attempt];
      attempt += 1;
      if (entry === undefined) throw new Error("stub script exhausted");
      if (entry instanceof Error) throw entry;
      return entry;
    },
    validateAsync: async (question: AnyPatQuestion) => script.invalidIds?.has(question.id)
      ? { passed: false, type: question.type, failures: ["stub-invalid"] }
      : { passed: true, type: question.type, failures: [] },
  } as unknown as PatEngine;
};

const expectAccounting = (stats: {
  generated: number; accepted: number; rejectedTotal: number;
  rejected: Readonly<Record<string, number>>;
}): void => {
  expect(stats.generated).toBe(stats.accepted + stats.rejectedTotal);
  expect(Object.values(stats.rejected).reduce((sum, count) => sum + count, 0))
    .toBe(stats.rejectedTotal);
};

describe("batch config validation", () => {
  const valid: BatchConfig = { seed: "seed", categories: { angle: 2 }, difficulty: 3 };

  it("accepts valid configs, including range/mix/category overrides", () => {
    expect(() => validateBatchConfig(valid)).not.toThrow();
    expect(() => validateBatchConfig({ ...valid, difficulty: [1, 5] })).not.toThrow();
    expect(() => validateBatchConfig({
      ...valid,
      difficulty: { kind: "mix", weights: { 1: 0.5, 5: 2 } },
      categoryDifficulty: { angle: [2, 4] },
      maxAttemptsPerQuestion: 1,
    })).not.toThrow();
  });

  it.each([
    ["empty seed", { ...valid, seed: "" }, /seed/],
    ["blank seed", { ...valid, seed: "   " }, /seed/],
    ["non-string seed", { ...valid, seed: 42 }, /seed/],
    ["empty categories", { ...valid, categories: {} }, /categories/],
    ["unknown category", { ...valid, categories: { bogus: 1 } }, /unknown category "bogus"/],
    ["zero count", { ...valid, categories: { angle: 0 } }, /positive integer/],
    ["negative count", { ...valid, categories: { angle: -2 } }, /positive integer/],
    ["fractional count", { ...valid, categories: { angle: 1.5 } }, /positive integer/],
    ["NaN count", { ...valid, categories: { angle: Number.NaN } }, /positive integer/],
    ["difficulty 0", { ...valid, difficulty: 0 }, /difficulty/],
    ["difficulty 6", { ...valid, difficulty: 6 }, /difficulty/],
    ["fractional difficulty", { ...valid, difficulty: 2.5 }, /difficulty/],
    ["reversed range", { ...valid, difficulty: [4, 2] }, /exceeds maximum/],
    ["one-band range", { ...valid, difficulty: [3] }, /exactly two/],
    ["three-band range", { ...valid, difficulty: [1, 3, 5] }, /exactly two/],
    ["range band out of bounds", { ...valid, difficulty: [1, 6] }, /difficulty\[1\]/],
    ["mix without weights", { ...valid, difficulty: { kind: "mix", weights: {} } }, /weights/],
    ["mix zero weight", { ...valid, difficulty: { kind: "mix", weights: { 3: 0 } } }, /positive finite/],
    ["mix negative weight", { ...valid, difficulty: { kind: "mix", weights: { 3: -1 } } }, /positive finite/],
    ["mix NaN weight", { ...valid, difficulty: { kind: "mix", weights: { 3: Number.NaN } } }, /positive finite/],
    ["mix unknown band", { ...valid, difficulty: { kind: "mix", weights: { 9: 1 } } }, /unknown difficulty band "9"/],
    ["mix unknown key", { ...valid, difficulty: { kind: "mix", weights: { 3: 1 }, extra: true } }, /unknown key "extra"/],
    ["unknown difficulty shape", { ...valid, difficulty: "hard" }, /difficulty/],
    ["categoryDifficulty unknown category", { ...valid, categoryDifficulty: { bogus: 3 } }, /unknown category "bogus"/],
    ["categoryDifficulty not requested", { ...valid, categoryDifficulty: { aperture: 3 } }, /no matching entry/],
    ["categoryDifficulty bad value", { ...valid, categoryDifficulty: { angle: 9 } }, /categoryDifficulty/],
    ["maxAttempts 0", { ...valid, maxAttemptsPerQuestion: 0 }, /maxAttemptsPerQuestion/],
    ["maxAttempts negative", { ...valid, maxAttemptsPerQuestion: -3 }, /maxAttemptsPerQuestion/],
    ["maxAttempts fractional", { ...valid, maxAttemptsPerQuestion: 1.5 }, /maxAttemptsPerQuestion/],
    ["unknown top-level key", { ...valid, seeds: "x" }, /unknown key "seeds"/],
    ["dedup bogus", { ...valid, dedup: "fuzzy" }, /dedup must be/],
    ["nearThresholdScale above 1", { ...valid, nearThresholdScale: 1.5 }, /nearThresholdScale/],
    ["nearThresholdScale negative", { ...valid, nearThresholdScale: -0.1 }, /nearThresholdScale/],
    ["nearThresholdScale NaN", { ...valid, nearThresholdScale: Number.NaN }, /nearThresholdScale/],
    ["nearThresholdScale with dedup exact", { ...valid, dedup: "exact", nearThresholdScale: 0.5 }, /only applies/],
    ["nearThresholdScale with dedup off", { ...valid, dedup: "off", nearThresholdScale: 0 }, /only applies/],
  ])("rejects %s before generating anything", async (_label, config, pattern) => {
    let generated = false;
    const engine = {
      generateCandidateGroup: async () => {
        generated = true;
        return [];
      },
      validateAsync: async () => ({ passed: true, type: "angle", failures: [] }),
    } as unknown as PatEngine;
    await expect(generateBatch(engine, config as BatchConfig))
      .rejects.toThrow(ConfigurationError);
    await expect(generateBatch(engine, config as BatchConfig)).rejects.toThrow(pattern);
    expect(generated).toBe(false);
  });
});

describe("batch failure accounting and group rollback", () => {
  it("a throwing generator counts as a failed attempt, not a generated/rejected candidate", async () => {
    const engine = stubEngine({
      groups: [
        new Error("generator exploded"),
        [stubQuestion("a", 0, "fp-a")],
        [stubQuestion("b", 1, "fp-b")],
      ],
    });
    const result = await generateBatch(engine, {
      seed: "throw-then-ok", categories: { angle: 2 }, difficulty: 3,
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(result.stats.generated).toBe(2);
    expect(result.stats.accepted).toBe(2);
    expect(result.stats.rejectedTotal).toBe(0);
    expect(result.stats.rejected).toEqual({});
    expect(result.stats.attempts).toBe(3);
    expect(result.stats.failedAttempts).toBe(1);
    expect(result.stats.attemptsByCategory).toEqual({ angle: 3 });
    expect(result.stats.failedAttemptsByCategory).toEqual({ angle: 1 });
    expect(result.traces).toHaveLength(3);
    expect(result.traces[0]).toMatchObject({ accepted: false, rejectionReason: "generator exploded" });
    expectAccounting(result.stats);
  });

  it("validation failure rolls back the whole group (questions, stats, balance, detector)", async () => {
    const first = stubQuestion("g1-a", 0, "fp-shared", "cube-counting");
    const engine = stubEngine({
      groups: [
        // g1-a stages as an accept, g1-b fails validation, g1-c is never
        // evaluated: all three must roll back.
        [first, stubQuestion("g1-b", 1, "fp-b", "cube-counting"),
          stubQuestion("g1-c", 2, "fp-c", "cube-counting")],
        // Re-offering g1-a proves the detector and balance tracker were
        // rolled back: same fingerprint and same answer letter as the
        // staged accept, yet it must be accepted, not duplicate/balance
        // rejected.
        [first, stubQuestion("g2-b", 1, "fp-d", "cube-counting"),
          stubQuestion("g2-c", 2, "fp-e", "cube-counting")],
      ],
      invalidIds: new Set(["g1-b"]),
    });
    const result = await generateBatch(engine, {
      seed: "rollback", categories: { "cube-counting": 3 }, difficulty: 3,
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["g1-a", "g2-b", "g2-c"]);
    expect(result.stats.generated).toBe(6);
    expect(result.stats.accepted).toBe(3);
    expect(result.stats.rejectedTotal).toBe(3);
    expect(result.stats.rejected).toEqual({
      "validation:stub-invalid": 1,
      "group-rollback": 2,
    });
    expect(result.stats.validationRejected).toBe(1);
    expect(result.stats.groupRollbackRejected).toBe(2);
    expect(result.stats.exactDuplicateRejected).toBe(0);
    expect(result.stats.answerBalanceRejected).toBe(0);
    expect(result.stats.attempts).toBe(2);
    expect(result.stats.failedAttempts).toBe(1);
    expect(result.stats.acceptedByCategory).toEqual({ "cube-counting": 3 });
    expect(result.stats.rejectedByCategory).toEqual({ "cube-counting": 3 });
    expect(result.traces[0]).toMatchObject({
      accepted: false, rejectionReason: "validation:stub-invalid",
    });
    expectAccounting(result.stats);
  });

  it("counts exact duplicates separately and keeps candidate accounting exact", async () => {
    const engine = stubEngine({
      groups: [
        [stubQuestion("a", 0, "fp-x")],
        [stubQuestion("a-copy", 1, "fp-x")],
        [stubQuestion("b", 1, "fp-y")],
      ],
    });
    const result = await generateBatch(engine, {
      seed: "dup", categories: { angle: 2 }, difficulty: 3,
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(result.stats.generated).toBe(3);
    expect(result.stats.rejected).toEqual({ duplicate: 1 });
    expect(result.stats.duplicateRejected).toBe(1);
    expect(result.stats.exactDuplicateRejected).toBe(1);
    expect(result.stats.nearDuplicateRejected).toBe(0);
    expectAccounting(result.stats);
  });

  it("empty groups and surplus members are accounted, not silently dropped", async () => {
    const engine = stubEngine({
      groups: [
        [],
        [stubQuestion("a", 0, "fp-a"), stubQuestion("extra", 1, "fp-extra")],
      ],
    });
    const result = await generateBatch(engine, {
      seed: "empty-surplus", categories: { angle: 1 }, difficulty: 3,
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["a"]);
    expect(result.stats.generated).toBe(2);
    expect(result.stats.rejected).toEqual({ surplus: 1 });
    expect(result.stats.attempts).toBe(2);
    expect(result.stats.failedAttempts).toBe(1);
    expect(result.traces[0]).toMatchObject({ accepted: false, rejectionReason: "empty-group" });
    expectAccounting(result.stats);
  });

  it("unreachable target throws atomically with a counts snapshot, no partial result", async () => {
    const alwaysThrows = stubEngine({
      groups: Array.from({ length: 10 }, () => new Error("always fails")),
    });
    const failure = await generateBatch(alwaysThrows, {
      seed: "unreachable",
      categories: { angle: 2 },
      difficulty: 3 as DifficultyBand,
      maxAttemptsPerQuestion: 2,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GenerationTargetError);
    expect((failure as GenerationTargetError).details).toEqual({
      category: "angle",
      requested: 2,
      accepted: 0,
      attempts: 4,
      maxAttempts: 4,
      generated: 0,
      rejected: {},
      failedAttempts: 4,
      difficulty: "difficulty 3",
      dedupMode: "near",
      nearThresholdScale: 1,
      exactDuplicateRejected: 0,
      nearDuplicateRejected: 0,
    });
    expect((failure as Error).message).toContain("0/2 angle questions");
    expect((failure as Error).message).toContain("difficulty 3");
    expect((failure as Error).message).toContain("no partial batch was emitted");
    expect((failure as Error).message).toContain("mix difficulty bands");

    // Validation-failure variant: every generated candidate is rejected
    // exactly once in the snapshot (no double counting).
    const alwaysInvalid = stubEngine({
      groups: Array.from({ length: 10 }, (_, index) => [stubQuestion(`q${index}`, 0, `fp-${index}`)]),
      invalidIds: new Set(Array.from({ length: 10 }, (_, index) => `q${index}`)),
    });
    const invalidFailure = await generateBatch(alwaysInvalid, {
      seed: "unreachable-invalid",
      categories: { angle: 1 },
      difficulty: 3,
      maxAttemptsPerQuestion: 3,
    }).catch((error: unknown) => error);
    expect(invalidFailure).toBeInstanceOf(GenerationTargetError);
    const details = (invalidFailure as GenerationTargetError).details;
    expect(details?.generated).toBe(3);
    expect(details?.rejected).toEqual({ "validation:stub-invalid": 3 });
    expect(details?.failedAttempts).toBe(3);
  });
});

describe("dedup modes and near-threshold scale (d1 saturation escape hatch)", () => {
  /** Angle stub jittered by 0.01°: a semantic near-duplicate, not exact. */
  const nearStub = (base: AnyPatQuestion, id: string): AnyPatQuestion => {
    const prompt = base.prompt as { items: Array<{ id: number; angleDegrees: number }> };
    return {
      ...base,
      id,
      correctChoiceIndex: 1,
      seed: `stub:${id}`,
      prompt: {
        ...prompt,
        items: prompt.items.map((item) => ({ ...item, angleDegrees: item.angleDegrees + 0.01 })),
      },
    } as unknown as AnyPatQuestion;
  };

  it("default near mode rejects near duplicates and reports its settings in stats", async () => {
    const a = stubQuestion("a", 0, "fp-x");
    const engine = stubEngine({
      groups: [[a], [nearStub(a, "a-near")], [stubQuestion("b", 1, "fp-y")]],
    });
    const result = await generateBatch(engine, {
      seed: "dedup-default", categories: { angle: 2 }, difficulty: 3,
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(result.stats.rejected).toEqual({ "duplicate-near": 1 });
    expect(result.stats.nearDuplicateRejected).toBe(1);
    expect(result.stats.dedupMode).toBe("near");
    expect(result.stats.nearThresholdScale).toBe(1);
    expectAccounting(result.stats);
  });

  it("dedup exact admits near duplicates but still rejects exact ones", async () => {
    const a = stubQuestion("a", 0, "fp-x");
    const engine = stubEngine({
      groups: [[a], [nearStub(a, "a-near")], [stubQuestion("a-copy", 2, "fp-x")],
        [stubQuestion("b", 2, "fp-y")]],
    });
    const result = await generateBatch(engine, {
      seed: "dedup-exact", categories: { angle: 3 }, difficulty: 3, dedup: "exact",
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["a", "a-near", "b"]);
    expect(result.stats.rejected).toEqual({ duplicate: 1 });
    expect(result.stats.nearDuplicateRejected).toBe(0);
    expect(result.stats.dedupMode).toBe("exact");
    expectAccounting(result.stats);
  });

  it("nearThresholdScale 0 is exact-only; a small scale admits the 0.01° jitter", async () => {
    const a = stubQuestion("a", 0, "fp-x");
    for (const scale of [0, 0.1]) {
      const engine = stubEngine({ groups: [[a], [nearStub(a, "a-near")]] });
      const result = await generateBatch(engine, {
        seed: `dedup-scale-${scale}`, categories: { angle: 2 }, difficulty: 3,
        nearThresholdScale: scale,
      });
      expect(result.questions.map(({ id }) => id)).toEqual(["a", "a-near"]);
      expect(result.stats.dedupMode).toBe("near");
      expect(result.stats.nearThresholdScale).toBe(scale);
      expectAccounting(result.stats);
    }
  });

  it("dedup off admits exact repeats but the duplicate-id guard still applies", async () => {
    const engine = stubEngine({
      groups: [
        [stubQuestion("a", 0, "fp-x")],
        [stubQuestion("a-copy", 1, "fp-x")],
        [stubQuestion("a", 2, "fp-z")],
        [stubQuestion("b", 2, "fp-y")],
      ],
    });
    const result = await generateBatch(engine, {
      seed: "dedup-off", categories: { angle: 3 }, difficulty: 3, dedup: "off",
    });
    expect(result.questions.map(({ id }) => id)).toEqual(["a", "a-copy", "b"]);
    expect(result.stats.rejected).toEqual({ "duplicate-id": 1 });
    expect(result.stats.dedupMode).toBe("off");
    expectAccounting(result.stats);
  });

  it("saturation error names delivered/target, category, band, and both remedies", async () => {
    // Every candidate is the same semantic question: the d1-style
    // saturated space. Default near mode must fail atomically with
    // actionable guidance, never emit a partial batch.
    const engine = stubEngine({
      groups: Array.from({ length: 40 }, (_, index) => [stubQuestion(`q${index}`, index % 4, "fp-same")]),
    });
    const failure = await generateBatch(engine, {
      seed: "saturated", categories: { angle: 5 }, difficulty: 1,
      maxAttemptsPerQuestion: 4,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GenerationTargetError);
    const message = (failure as Error).message;
    expect(message).toContain("1/5 angle questions");
    expect(message).toContain("difficulty 1");
    expect(message).toContain("no partial batch was emitted");
    expect(message).toContain("mix difficulty bands");
    expect(message).toContain("--near-threshold");
    expect(message).toContain("--dedup exact");
    expect(message).toContain("--dedup off");
    const details = (failure as GenerationTargetError).details;
    expect(details).toMatchObject({
      category: "angle", requested: 5, accepted: 1,
      difficulty: "difficulty 1", dedupMode: "near", nearThresholdScale: 1,
    });
    expect(details?.exactDuplicateRejected).toBeGreaterThan(0);
  });
});

describe("Paper d1 saturation (real engine)", () => {
  it("dedup off delivers 300 Paper difficulty-1 questions that near/exact cannot", async () => {
    const engine = await createPatEngine();
    // The Paper d1 semantic space holds only ~250 distinct questions
    // (re-audit: 109/300 distinct semantic keys in a raw sample), so a
    // 300-question single-band batch is unreachable under exact or near
    // dedup and fails atomically; dedup off is the documented escape.
    const result = await generateBatch(engine, {
      seed: "d1-saturation-probe",
      categories: { "paper-folding": 300 },
      difficulty: 1,
      dedup: "off",
    });
    expect(result.questions).toHaveLength(300);
    expect(result.stats.accepted).toBe(300);
    expect(result.stats.dedupMode).toBe("off");
    expect(new Set(result.questions.map(({ id }) => id)).size).toBe(300);
    expectAccounting(result.stats);
  }, 60_000);
});
