import { describe, expect, it } from "vitest";
import {
  PAT_CATEGORIES,
  createPatEngine,
  generateBatch,
  plannedDifficultySequence,
  questionContentFingerprint,
  type AnyPatQuestion,
  type BatchResult,
  type DifficultyBand,
  type PatEngine,
} from "../src/index.js";

const letterCounts = (questions: readonly AnyPatQuestion[]): number[] => {
  const choiceCount = questions[0]?.choices.length ?? 0;
  const counts = Array.from({ length: choiceCount }, () => 0);
  for (const question of questions) {
    counts[question.correctChoiceIndex] = (counts[question.correctChoiceIndex] ?? 0) + 1;
  }
  return counts;
};

const sorted = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

/** Band that was requested for a question, undoing any generator downgrade. */
const requestedBand = (question: AnyPatQuestion): number =>
  typeof question.metadata.downgradedFrom === "number"
    ? question.metadata.downgradedFrom
    : question.difficulty.band;

const bandCounts = (bands: readonly number[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const band of bands) counts[String(band)] = (counts[String(band)] ?? 0) + 1;
  return counts;
};

const expectBalancedCategory = (result: BatchResult, type: string): void => {
  const questions = result.questions.filter((question) => question.type === type);
  expect(questions, type).toHaveLength(15);
  const counts = letterCounts(questions);
  // Four-choice categories: 4/4/4/3 in some order. Five-choice: exactly 3 each.
  expect(sorted(counts), `${type} answer letters`).toEqual(
    counts.length === 4 ? [3, 4, 4, 4] : [3, 3, 3, 3, 3],
  );
  const statsLetters = result.stats.acceptedByCategoryAnswerLetter[type];
  expect(statsLetters, `${type} stats letters`).toBeDefined();
  expect(sorted(Object.values(statsLetters ?? {})), `${type} stats letters`).toEqual(sorted(counts));
  expect(
    Object.values(statsLetters ?? {}).reduce((sum, count) => sum + count, 0),
    `${type} stats letter total`,
  ).toBe(15);
};

describe("planned difficulty sequences", () => {
  it("range quotas are near-uniform and remainder bands are seed-chosen, not lowest-first", () => {
    const shortBands = new Set<number>();
    const sequences = new Set<string>();
    for (let index = 0; index < 24; index += 1) {
      const sequence = plannedDifficultySequence([1, 4], 15, `range-seed-${index}`);
      expect(sequence).toHaveLength(15);
      const counts = bandCounts(sequence);
      expect(sorted(Object.values(counts))).toEqual([3, 4, 4, 4]);
      for (const [band, count] of Object.entries(counts)) {
        if (count === 3) shortBands.add(Number(band));
      }
      sequences.add(sequence.join(","));
      // Not the old predictable ascending rotation.
      expect(sequence).not.toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3]);
    }
    // Every band is the short one for some seed: no systematic low-band bias.
    expect(shortBands).toEqual(new Set([1, 2, 3, 4]));
    expect(sequences.size).toBeGreaterThan(20);
  });

  it("range sequence is reproducible for the same seed", () => {
    const first = plannedDifficultySequence([2, 5], 15, "same-seed");
    expect(plannedDifficultySequence([2, 5], 15, "same-seed")).toEqual(first);
    expect(sorted(Object.values(bandCounts(first)))).toEqual([3, 4, 4, 4]);
    expect(plannedDifficultySequence([1, 5], 15, "same-seed")).toHaveLength(15);
    expect(bandCounts(plannedDifficultySequence([1, 5], 15, "same-seed")))
      .toEqual({ 1: 3, 2: 3, 3: 3, 4: 3, 5: 3 });
    // A request smaller than the range still spreads over distinct bands.
    const pair = plannedDifficultySequence([1, 5], 2, "same-seed");
    expect(new Set(pair).size).toBe(2);
  });

  it("mix quotas stay exact while the sequence is seed-shuffled, not a fixed interleave", () => {
    const mix = { kind: "mix", weights: { 1: 1, 3: 2, 5: 1 } } as const;
    const sequences = new Set<string>();
    for (let index = 0; index < 12; index += 1) {
      const sequence = plannedDifficultySequence(mix, 15, `mix-seed-${index}`);
      expect(bandCounts(sequence)).toEqual({ 1: 4, 3: 7, 5: 4 });
      sequences.add(sequence.join(","));
    }
    expect(sequences.size).toBeGreaterThan(8);
    expect(plannedDifficultySequence(mix, 15, "mix-seed-0"))
      .toEqual(plannedDifficultySequence(mix, 15, "mix-seed-0"));
  });

  it("mix remainder ties do not systematically favour the lowest band", () => {
    const mix = { kind: "mix", weights: { 1: 1, 5: 1 } } as const;
    const orientations = new Set<string>();
    for (let index = 0; index < 24; index += 1) {
      const counts = bandCounts(plannedDifficultySequence(mix, 15, `tie-seed-${index}`));
      expect(sorted(Object.values(counts))).toEqual([7, 8]);
      orientations.add(counts["1"] === 8 ? "low-extra" : "high-extra");
    }
    expect(orientations).toEqual(new Set(["low-extra", "high-extra"]));
  });

  it("single band is constant and invalid ranges are rejected", () => {
    expect(plannedDifficultySequence(3, 4, "seed")).toEqual([3, 3, 3, 3]);
    expect(plannedDifficultySequence([2, 4], 0, "seed")).toEqual([]);
    expect(() => plannedDifficultySequence([4, 2], 15, "seed")).toThrow(/exceeds maximum/);
    expect(() => plannedDifficultySequence(6 as DifficultyBand, 15, "seed")).toThrow(/1 to 5/);
  });
});

describe("batch answer balancing and difficulty distribution", () => {
  it("balances answer letters and difficulties across multiple full 90-question sets", async () => {
    const engine = await createPatEngine();
    const categories = Object.fromEntries(PAT_CATEGORIES.map((type) => [type, 15]));
    const configs = [
      { seed: "balance-set-range-1", difficulty: [2, 4] as const },
      { seed: "balance-set-range-2", difficulty: [1, 4] as const },
      { seed: "balance-set-mix-1", difficulty: { kind: "mix", weights: { 2: 1, 3: 2, 4: 1 } } as const },
      { seed: "balance-set-mix-2", difficulty: { kind: "mix", weights: { 1: 1, 3: 1, 5: 1 } } as const },
    ];
    for (const config of configs) {
      const result = await generateBatch(engine, { categories, ...config });
      expect(result.questions, config.seed).toHaveLength(90);
      expect(new Set(result.questions.map(questionContentFingerprint)).size).toBe(90);
      for (const type of PAT_CATEGORIES) {
        expectBalancedCategory(result, type);
        const requested = result.questions
          .filter((question) => question.type === type)
          .map(requestedBand);
        if (config.seed.includes("range-1")) {
          expect(bandCounts(requested), `${type} range bands`).toEqual({ 2: 5, 3: 5, 4: 5 });
        } else if (config.seed.includes("range-2")) {
          expect(sorted(Object.values(bandCounts(requested))), `${type} range bands`)
            .toEqual([3, 4, 4, 4]);
        } else if (config.seed.includes("mix-1")) {
          expect(bandCounts(requested), `${type} mix bands`).toEqual({ 2: 4, 3: 7, 4: 4 });
        } else {
          expect(bandCounts(requested), `${type} mix bands`).toEqual({ 1: 5, 3: 5, 5: 5 });
        }
        expect(result.stats.acceptedByCategoryDifficulty[type], `${type} stats bands`)
          .toBeDefined();
      }
      expect(result.stats.answerBalanceRejected)
        .toBe(result.stats.rejected["answer-balance"] ?? 0);
      expect(Object.values(result.stats.acceptedByAnswerLetter)
        .reduce((sum, count) => sum + count, 0)).toBe(90);
      expect(Object.values(result.stats.difficultyFallbackTransitions)
        .reduce((sum, count) => sum + count, 0)).toBe(result.stats.difficultyFallbacks);
      expect(Object.values(result.stats.difficultyFallbacksByCategory)
        .reduce((sum, count) => sum + count, 0)).toBe(result.stats.difficultyFallbacks);
    }
  }, 180_000);

  it("accepted questions still pass full validation (no choice permutation is applied)", async () => {
    const engine = await createPatEngine();
    const categories = Object.fromEntries(PAT_CATEGORIES.map((type) => [type, 15]));
    const result = await generateBatch(engine, {
      seed: "balance-validate",
      categories,
      difficulty: [2, 4],
    });
    for (const type of PAT_CATEGORIES) expectBalancedCategory(result, type);
    for (const question of result.questions) {
      expect(await engine.validateAsync(question), question.id)
        .toMatchObject({ passed: true, type: question.type });
    }
  }, 180_000);

  it("balances each consecutive block of 15 and partial final blocks", async () => {
    const engine = await createPatEngine();
    const thirty = await generateBatch(engine, {
      seed: "balance-blocks",
      categories: { angle: 30 },
      difficulty: 3,
    });
    expect(sorted(letterCounts(thirty.questions.slice(0, 15)))).toEqual([3, 4, 4, 4]);
    expect(sorted(letterCounts(thirty.questions.slice(15)))).toEqual([3, 4, 4, 4]);

    const ten = await generateBatch(engine, {
      seed: "balance-partial",
      categories: { angle: 10, "paper-folding": 7 },
      difficulty: 3,
    });
    expect(sorted(letterCounts(ten.questions.filter(({ type }) => type === "angle"))))
      .toEqual([2, 2, 3, 3]);
    expect(sorted(letterCounts(ten.questions.filter(({ type }) => type === "paper-folding"))))
      .toEqual([1, 1, 1, 2, 2]);

    const single = await generateBatch(engine, {
      seed: "balance-single",
      categories: { angle: 1 },
      difficulty: 3,
    });
    expect(single.questions).toHaveLength(1);
    expect(single.stats.answerBalanceRejected).toBe(0);
  }, 60_000);

  it("is deterministic for the same seed and follows the planned mix sequence", async () => {
    const engine = await createPatEngine();
    const mix = { kind: "mix", weights: { 1: 1, 5: 1 } } as const;
    const config = { seed: "balance-deterministic", categories: { angle: 15 }, difficulty: mix };
    const first = await generateBatch(engine, config);
    const second = await generateBatch(engine, config);
    expect(second.questions.map(({ id }) => id)).toEqual(first.questions.map(({ id }) => id));
    expect(second.questions.map(({ correctChoiceIndex }) => correctChoiceIndex))
      .toEqual(first.questions.map(({ correctChoiceIndex }) => correctChoiceIndex));
    // Accepted order requests exactly the seed-planned sequence (the same
    // derivation the worker path uses), which is shuffled rather than the
    // old largest-remaining interleave.
    expect(first.questions.map(requestedBand)).toEqual(
      plannedDifficultySequence(mix, 15, "balance-deterministic:angle:difficulty-sequence"),
    );
    const bands = first.questions.map(requestedBand);
    const strictlyAlternating = bands.every((band, index) => index === 0 || band !== bands[index - 1]);
    expect(strictlyAlternating).toBe(false);
  }, 60_000);

  it("worker batches merge answer-letter and fallback stats", async () => {
    // The worker entry point is resolved relative to the compiled module, so
    // this exercises the dist build (the root test script builds first).
    const { generateBatchWithWorkers } = await import("../dist/index.js");
    const result = await generateBatchWithWorkers({
      seed: "balance-workers",
      categories: { angle: 15, "paper-folding": 15 },
      difficulty: [2, 4],
    }, 2);
    expect(result.questions).toHaveLength(30);
    expectBalancedCategory(result, "angle");
    expectBalancedCategory(result, "paper-folding");
    expect(result.stats.answerBalanceRejected)
      .toBe(result.stats.rejected["answer-balance"] ?? 0);
    expect(Object.values(result.stats.acceptedByAnswerLetter)
      .reduce((sum, count) => sum + count, 0)).toBe(30);
    expect(result.stats.acceptedByCategoryDifficulty["angle"]).toBeDefined();
  }, 60_000);

  it("summarizes generator difficulty fallbacks from question metadata", async () => {
    let candidate = 0;
    const letters = [0, 1, 2, 3];
    const stubEngine = {
      generateCandidateGroup: async (request: { seed: string; difficulty?: DifficultyBand }) => {
        const index = candidate;
        candidate += 1;
        const downgraded = index % 5 === 0;
        const question = {
          id: `stub-${index}`,
          engineVersion: "0.2.0",
          schemaVersion: 2,
          type: "angle",
          seed: request.seed,
          templateId: "stub",
          templateVersion: 1,
          prompt: {
            // Distinct angle sets per candidate: identical stubs would be
            // semantic near-duplicates under batch-6 dedup.
            items: [0, 1, 2, 3].map((item) => ({
              id: item + 1,
              angleDegrees: 18 + item * 9 + index * 3,
            })),
            svg: "<svg></svg>",
          },
          choices: letters.map((letter) => ({ order: [letter] })),
          correctChoiceIndex: letters[index % letters.length],
          explanation: { type: "angle", measuredDegrees: {}, orderSmallestToLargest: [] },
          difficulty: {
            raw: 0,
            normalized: 0,
            band: downgraded ? 3 : (request.difficulty ?? 3),
            components: {},
          },
          validation: { passed: true, checks: [] },
          fingerprints: { items: `stub-items-${index}` },
          metadata: downgraded
            ? { downgradedFrom: request.difficulty ?? 3, effectiveDifficulty: 3 }
            : {},
        };
        return [question];
      },
      validateAsync: async () => ({ passed: true, type: "angle", failures: [] }),
    } as unknown as PatEngine;

    const result = await generateBatch(stubEngine, {
      seed: "fallback-stub",
      categories: { angle: 15 },
      difficulty: 5,
    });
    expect(sorted(letterCounts(result.questions))).toEqual([3, 4, 4, 4]);
    expect(result.stats.difficultyFallbacks).toBeGreaterThan(0);
    expect(result.stats.difficultyFallbackTransitions).toEqual({
      "5->3": result.stats.difficultyFallbacks,
    });
    expect(result.stats.difficultyFallbacksByCategory).toEqual({
      angle: result.stats.difficultyFallbacks,
    });
    expect(result.stats.acceptedByCategoryDifficulty["angle"]?.["3"])
      .toBe(result.stats.difficultyFallbacks);
  });
});

describe("aperture similarity-band fallback stats", () => {
  it("counts soft similarity-band misses instead of hiding them", async () => {
    const engine = await createPatEngine();
    const result = await generateBatch(engine, {
      seed: "similarity-stats",
      categories: { aperture: 15 },
      difficulty: 4,
    });
    const missed = result.questions.filter((question) => {
      const components = question.metadata.difficultyComponents as
        | { readonly similarityBandMet?: unknown }
        | undefined;
      return components?.similarityBandMet === false;
    }).length;
    expect(result.stats.similarityBandFallbacks).toBe(missed);
    expect(Object.values(result.stats.similarityBandFallbacksByDifficulty)
      .reduce((sum, count) => sum + count, 0)).toBe(missed);
    expect(result.stats.similarityBandFallbackRate).toBeCloseTo(missed / 15, 10);
  }, 120_000);
});
