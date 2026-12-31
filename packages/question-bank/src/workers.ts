import { Worker } from "node:worker_threads";
import type { PatQuestionType } from "@manipat/core";
import type { BatchConfig, BatchResult, GenerationStats } from "./batch.js";

const addCounts = (
  target: Record<string, number>,
  source: Readonly<Record<string, number>>,
): void => {
  for (const [key, value] of Object.entries(source)) target[key] = (target[key] ?? 0) + value;
};

const addNestedCounts = (
  target: Record<string, Record<string, number>>,
  source: Readonly<Record<string, Readonly<Record<string, number>>>>,
): void => {
  for (const [key, counts] of Object.entries(source)) {
    addCounts(target[key] ??= {}, counts);
  }
};

const mergeResults = (results: readonly BatchResult[]): BatchResult => {
  const rejected: Record<string, number> = {};
  const acceptedByCategory: Record<string, number> = {};
  const acceptedByDifficulty: Record<string, number> = {};
  const rejectedByCategory: Record<string, number> = {};
  const rejectedByDifficulty: Record<string, number> = {};
  const acceptedByAnswerLetter: Record<string, number> = {};
  const acceptedByCategoryAnswerLetter: Record<string, Record<string, number>> = {};
  const acceptedByCategoryDifficulty: Record<string, Record<string, number>> = {};
  const difficultyFallbacksByCategory: Record<string, number> = {};
  const difficultyFallbackTransitions: Record<string, number> = {};
  const similarityBandFallbacksByDifficulty: Record<string, number> = {};
  const attemptsByCategory: Record<string, number> = {};
  const failedAttemptsByCategory: Record<string, number> = {};
  let generated = 0;
  let rejectedTotal = 0;
  let attempts = 0;
  let failedAttempts = 0;
  let duplicateRejected = 0;
  let exactDuplicateRejected = 0;
  let nearDuplicateRejected = 0;
  let validationRejected = 0;
  let groupRollbackRejected = 0;
  let accepted = 0;
  let answerBalanceRejected = 0;
  let difficultyFallbacks = 0;
  let similarityBandFallbacks = 0;
  for (const { stats } of results) {
    generated += stats.generated;
    rejectedTotal += stats.rejectedTotal;
    attempts += stats.attempts;
    failedAttempts += stats.failedAttempts;
    duplicateRejected += stats.duplicateRejected;
    exactDuplicateRejected += stats.exactDuplicateRejected;
    nearDuplicateRejected += stats.nearDuplicateRejected;
    validationRejected += stats.validationRejected;
    groupRollbackRejected += stats.groupRollbackRejected;
    accepted += stats.accepted;
    answerBalanceRejected += stats.answerBalanceRejected;
    difficultyFallbacks += stats.difficultyFallbacks;
    similarityBandFallbacks += stats.similarityBandFallbacks;
    addCounts(rejected, stats.rejected);
    addCounts(acceptedByCategory, stats.acceptedByCategory);
    addCounts(acceptedByDifficulty, stats.acceptedByDifficulty);
    addCounts(rejectedByCategory, stats.rejectedByCategory);
    addCounts(rejectedByDifficulty, stats.rejectedByDifficulty);
    addCounts(acceptedByAnswerLetter, stats.acceptedByAnswerLetter);
    addNestedCounts(acceptedByCategoryAnswerLetter, stats.acceptedByCategoryAnswerLetter);
    addNestedCounts(acceptedByCategoryDifficulty, stats.acceptedByCategoryDifficulty);
    addCounts(difficultyFallbacksByCategory, stats.difficultyFallbacksByCategory);
    addCounts(difficultyFallbackTransitions, stats.difficultyFallbackTransitions);
    addCounts(similarityBandFallbacksByDifficulty, stats.similarityBandFallbacksByDifficulty);
    addCounts(attemptsByCategory, stats.attemptsByCategory);
    addCounts(failedAttemptsByCategory, stats.failedAttemptsByCategory);
  }
  const stats: GenerationStats = {
    generated,
    rejectedTotal,
    attempts,
    failedAttempts,
    attemptsByCategory,
    failedAttemptsByCategory,
    duplicateRejected,
    exactDuplicateRejected,
    nearDuplicateRejected,
    // Every worker ran the same dedup settings; report them once.
    dedupMode: results[0]?.stats.dedupMode ?? "near",
    nearThresholdScale: results[0]?.stats.nearThresholdScale ?? 1,
    validationRejected,
    groupRollbackRejected,
    accepted,
    rejected,
    acceptedByCategory,
    acceptedByDifficulty,
    rejectedByCategory,
    rejectedByDifficulty,
    acceptedByAnswerLetter,
    acceptedByCategoryAnswerLetter,
    acceptedByCategoryDifficulty,
    answerBalanceRejected,
    difficultyFallbacks,
    difficultyFallbacksByCategory,
    difficultyFallbackTransitions,
    similarityBandFallbacks,
    similarityBandFallbacksByDifficulty,
    similarityBandFallbackRate: (acceptedByCategory.aperture ?? 0) === 0
      ? 0
      : similarityBandFallbacks / (acceptedByCategory.aperture ?? 1),
  };
  return {
    questions: results.flatMap(({ questions }) => questions),
    traces: results.flatMap(({ traces }) => traces),
    stats,
  };
};

/**
 * Resolve only after a worker has both posted a result and exited successfully.
 * A clean exit without a message is an orchestration failure; treating it as a
 * pending promise would otherwise make CLI generation hang indefinitely.
 */
const runWorker = (config: BatchConfig): Promise<BatchResult> => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./batch-worker.js", import.meta.url), { workerData: config });
  let result: BatchResult | undefined;
  let settled = false;

  const rejectOnce = (error: Error): void => {
    if (settled) return;
    settled = true;
    reject(error);
  };

  worker.once("message", (message: BatchResult) => {
    result = message;
  });
  worker.once("error", (error: unknown) => rejectOnce(
    error instanceof Error ? error : new Error(String(error)),
  ));
  worker.once("exit", (code) => {
    if (settled) return;
    if (code !== 0) {
      rejectOnce(new Error(`Batch worker exited with code ${code}`));
      return;
    }
    if (result === undefined) {
      rejectOnce(new Error("Batch worker exited successfully without returning a result"));
      return;
    }
    settled = true;
    resolve(result);
  });
});

/**
 * Generates independent category batches in worker threads. Each worker creates
 * its own Manifold WASM context; result ordering remains the configuration order.
 */
export const generateBatchWithWorkers = async (
  config: BatchConfig,
  maximumWorkers: number,
): Promise<BatchResult> => {
  if (!Number.isInteger(maximumWorkers) || maximumWorkers < 1) {
    throw new RangeError("maximumWorkers must be a positive integer");
  }
  const entries = Object.entries(config.categories) as Array<[PatQuestionType, number]>;
  const results: BatchResult[] = new Array(entries.length);
  let nextIndex = 0;
  const runner = async (): Promise<void> => {
    while (nextIndex < entries.length) {
      const index = nextIndex;
      nextIndex += 1;
      const [type, count] = entries[index] as [PatQuestionType, number];
      const { categoryDifficulty, ...sharedConfig } = config;
      const requestedDifficulty = categoryDifficulty?.[type];
      results[index] = await runWorker({
        ...sharedConfig,
        categories: { [type]: count },
        ...(requestedDifficulty === undefined
          ? {}
          : { categoryDifficulty: { [type]: requestedDifficulty } }),
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(maximumWorkers, entries.length) }, runner));
  return mergeResults(results);
};
