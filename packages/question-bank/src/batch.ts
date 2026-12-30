import { performance } from "node:perf_hooks";
import { Xoshiro128StarStar, type PatQuestionType, type RandomSource } from "@manipat/core";
import { GenerationTargetError } from "./errors.js";
import { QuestionDuplicateDetector } from "./fingerprints.js";
import type { PatEngine } from "./engine.js";
import type { AnyPatQuestion, DifficultyBand } from "./types.js";

export interface DifficultyMix {
  readonly kind: "mix";
  readonly weights: Readonly<Partial<Record<DifficultyBand, number>>>;
}

export type DifficultyRequest = DifficultyBand | readonly [DifficultyBand, DifficultyBand] | DifficultyMix;

export interface BatchConfig {
  readonly seed: string;
  readonly categories: Readonly<Partial<Record<PatQuestionType, number>>>;
  readonly difficulty: DifficultyRequest;
  readonly categoryDifficulty?: Readonly<Partial<Record<PatQuestionType, DifficultyRequest>>>;
  readonly maxAttemptsPerQuestion?: number;
}

export interface CandidateTrace {
  readonly candidateId: string;
  readonly seed: string;
  readonly type: PatQuestionType;
  readonly durationMs: number;
  readonly accepted: boolean;
  readonly rejectionReason?: string;
}

export interface GenerationStats {
  readonly generated: number;
  readonly accepted: number;
  readonly rejected: Readonly<Record<string, number>>;
  readonly acceptedByCategory: Readonly<Record<string, number>>;
  /** Accepted questions by their recorded `difficulty.band`. */
  readonly acceptedByDifficulty: Readonly<Record<string, number>>;
  readonly rejectedByCategory: Readonly<Record<string, number>>;
  readonly rejectedByDifficulty: Readonly<Record<string, number>>;
  /** Accepted questions by correct-answer letter (A, B, C, ...), all categories. */
  readonly acceptedByAnswerLetter: Readonly<Record<string, number>>;
  /**
   * Accepted questions by correct-answer letter within each category. Every
   * letter the category offers is present (zero-filled), so a 15-question
   * category reads e.g. `{ A: 4, B: 4, C: 4, D: 3 }` or `{ A: 3, ..., E: 3 }`.
   */
  readonly acceptedByCategoryAnswerLetter: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Accepted questions by recorded difficulty band within each category. */
  readonly acceptedByCategoryDifficulty: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Candidates discarded solely to keep the answer-letter distribution balanced. */
  readonly answerBalanceRejected: number;
  /**
   * Accepted questions whose effective difficulty differs from the requested
   * band (generator fallback / relabelling, read from
   * `metadata.downgradedFrom` / `metadata.effectiveDifficulty` when present,
   * otherwise from a `difficulty.band` mismatch). Zero when generators never
   * downgrade.
   */
  readonly difficultyFallbacks: number;
  readonly difficultyFallbacksByCategory: Readonly<Record<string, number>>;
  /** Fallback transitions keyed `"from->to"` by difficulty band. */
  readonly difficultyFallbackTransitions: Readonly<Record<string, number>>;
}

export interface BatchResult {
  readonly questions: readonly AnyPatQuestion[];
  readonly stats: GenerationStats;
  readonly traces: readonly CandidateTrace[];
}

/** Answer letters are balanced within consecutive blocks of this many accepted questions per category. */
export const ANSWER_BALANCE_BLOCK_SIZE = 15;

const isDifficultyMix = (request: DifficultyRequest): request is DifficultyMix =>
  typeof request !== "number" && "kind" in request;

const assertBand = (band: number): DifficultyBand => {
  if (!Number.isInteger(band) || band < 1 || band > 5) {
    throw new GenerationTargetError(`Difficulty band must be an integer from 1 to 5, got ${band}`);
  }
  return band as DifficultyBand;
};

/**
 * Convert arbitrary positive mix weights into exact integer quotas for this
 * category using largest-remainder allocation. This prevents grouped generators
 * (notably Cube Counting) from overshooting a target band by admitting an
 * entire shared-figure group at once. Remainder ties are broken by the seeded
 * random source, not by band order, so equal weights do not systematically
 * favour the lowest band.
 */
const mixTargets = (
  request: DifficultyMix,
  requested: number,
  random: RandomSource,
): ReadonlyMap<DifficultyBand, number> => {
  const entries = (Object.entries(request.weights) as Array<[string, number]>)
    .map(([band, weight]) => ({ band: assertBand(Number(band)), weight }))
    .filter(({ weight }) => Number.isFinite(weight) && weight > 0)
    .sort((a, b) => a.band - b.band);
  const totalWeight = entries.reduce((sum, { weight }) => sum + weight, 0);
  if (entries.length === 0 || totalWeight <= 0) {
    throw new GenerationTargetError("Difficulty mix has no positive weights");
  }

  const allocations = entries.map(({ band, weight }) => {
    const exact = requested * weight / totalWeight;
    const count = Math.floor(exact);
    return { band, count, remainder: exact - count, tieBreak: random.next() };
  });
  let remaining = requested - allocations.reduce((sum, { count }) => sum + count, 0);
  const remainderOrder = [...allocations].sort((a, b) =>
    b.remainder - a.remainder || a.tieBreak - b.tieBreak);
  for (const allocation of remainderOrder) {
    if (remaining <= 0) break;
    allocation.count += 1;
    remaining -= 1;
  }
  return new Map(allocations.map(({ band, count }) => [band, count]));
};

/**
 * Near-uniform quotas for a difficulty range: every band in `[minimum,
 * maximum]` receives `floor(requested / bands)` questions and the remainder
 * goes to seed-chosen bands — never systematically to the lowest bands.
 */
const rangeTargets = (
  minimum: DifficultyBand,
  maximum: DifficultyBand,
  requested: number,
  random: RandomSource,
): ReadonlyMap<DifficultyBand, number> => {
  if (minimum > maximum) {
    throw new GenerationTargetError(
      `Difficulty range minimum ${minimum} exceeds maximum ${maximum}`,
    );
  }
  const bands: DifficultyBand[] = [];
  for (let band = minimum; band <= maximum; band += 1) bands.push(band as DifficultyBand);
  const base = Math.floor(requested / bands.length);
  const remainder = requested - base * bands.length;
  const extraBands = new Set(random.shuffle(bands).slice(0, remainder));
  return new Map(bands.map((band) => [band, base + (extraBands.has(band) ? 1 : 0)]));
};

/**
 * The exact difficulty sequence a category batch will request, in order.
 *
 * Single-band requests are constant. Range requests get near-uniform band
 * quotas (counts differ by at most one, remainder bands seed-chosen) and mix
 * requests keep their exact largest-remainder quotas; in both cases the
 * quota multiset is shuffled with a seed-derived random source, so the
 * sequence is neither a predictable rotation/interleave nor biased toward
 * low bands, while the same seed always reproduces the same sequence.
 *
 * `seed` should already be scoped by the caller (batch generation uses
 * `${batchSeed}:${category}:difficulty-sequence`, which also makes the
 * worker and in-process paths agree per category).
 */
export const plannedDifficultySequence = (
  request: DifficultyRequest,
  requested: number,
  seed: string,
): DifficultyBand[] => {
  if (!Number.isInteger(requested) || requested <= 0) return [];
  if (typeof request === "number") {
    return Array.from({ length: requested }, () => assertBand(request));
  }
  const random = new Xoshiro128StarStar(seed);
  const targets = isDifficultyMix(request)
    ? mixTargets(request, requested, random)
    : rangeTargets(assertBand(request[0]), assertBand(request[1]), requested, random);
  const sequence: DifficultyBand[] = [];
  for (const [band, count] of targets) {
    for (let index = 0; index < count; index += 1) sequence.push(band);
  }
  return random.shuffle(sequence);
};

/**
 * Answer-letter balancing by quota-feasible acceptance (rejection sampling).
 *
 * Within each block of {@link ANSWER_BALANCE_BLOCK_SIZE} accepted questions
 * of a category (the final partial block uses its actual size), the correct
 * answer letters must end as evenly distributed as arithmetic allows: every
 * letter between `floor(block / choices)` and `ceil(block / choices)` times
 * — 4/4/4/3 for a 15-question four-choice category, exactly 3 each for five
 * choices. A candidate is accepted only if its letter is below the ceiling
 * and accepting it still leaves enough slots for every letter to reach the
 * floor; otherwise it is discarded and the next candidate seed is tried.
 * Which letters receive the extra count is decided by the candidate stream,
 * not pre-assigned, so small batches are not forced to hunt for one specific
 * letter (a one-question batch accepts its first valid candidate).
 *
 * Rejection sampling is deliberately chosen over permuting a generated
 * question's choices into a target slot. Permuting would have to rewrite
 * every index-keyed field — `correctChoiceIndex`, the Aperture/TFE
 * `explanation.correctChoice` and `wrongChoices` keys, Aperture's
 * choice-aligned `metadata.distractorKinds` and `choice-N` ids, the letter
 * labels embedded in Aperture/TFE/Form/Paper choice SVGs (Paper's validator
 * exact-matches its SVG against a re-render with the letter), stored
 * validation-check details — and the result would no longer equal what the
 * generator produces from the question's seed, breaking
 * `PatEngine.regenerate` reproducibility. A quota-accepted question is
 * byte-identical to generator output, so solver uniqueness, SVG labels,
 * explanation references, fingerprints, and seed regeneration are untouched.
 * The cost is extra candidates: with uniform generator letter placement the
 * expected overhead is ~1.4x (four choices) to ~1.7x (five choices) per
 * 15-question block, far below the ~4-5x of demanding a fixed target letter
 * per slot.
 */
class AnswerBalanceTracker {
  readonly #requested: number;
  #acceptedTotal = 0;
  #acceptedInBlock = 0;
  #counts: number[] = [];

  public constructor(requested: number) {
    this.#requested = requested;
  }

  #blockSize(): number {
    const blockStart = this.#acceptedTotal - this.#acceptedInBlock;
    return Math.min(ANSWER_BALANCE_BLOCK_SIZE, this.#requested - blockStart);
  }

  public allows(question: AnyPatQuestion): boolean {
    const choiceCount = question.choices.length;
    const letter = question.correctChoiceIndex;
    // Malformed questions are left for validation to reject with its own
    // failure, not silently discarded as balance rejects.
    if (choiceCount === 0 || !Number.isInteger(letter) || letter < 0 || letter >= choiceCount) {
      return true;
    }
    while (this.#counts.length < choiceCount) this.#counts.push(0);
    const blockSize = this.#blockSize();
    if (blockSize <= 0) return true;
    const floor = Math.floor(blockSize / choiceCount);
    const ceiling = Math.ceil(blockSize / choiceCount);
    if ((this.#counts[letter] ?? 0) >= ceiling) return false;
    const remainingAfter = blockSize - this.#acceptedInBlock - 1;
    let deficit = 0;
    for (let index = 0; index < choiceCount; index += 1) {
      const count = (this.#counts[index] ?? 0) + (index === letter ? 1 : 0);
      deficit += Math.max(0, floor - count);
    }
    return deficit <= remainingAfter;
  }

  public record(question: AnyPatQuestion): void {
    const letter = question.correctChoiceIndex;
    while (this.#counts.length <= letter) this.#counts.push(0);
    this.#counts[letter] = (this.#counts[letter] ?? 0) + 1;
    this.#acceptedTotal += 1;
    this.#acceptedInBlock += 1;
    if (this.#acceptedInBlock >= this.#blockSize()) {
      this.#acceptedInBlock = 0;
      this.#counts = [];
    }
  }
}

const answerLetter = (index: number): string => String.fromCharCode(65 + index);

const increment = (counts: Record<string, number>, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

export const generateBatch = async (
  engine: PatEngine,
  config: BatchConfig,
): Promise<BatchResult> => {
  const questions: AnyPatQuestion[] = [];
  const traces: CandidateTrace[] = [];
  const duplicateDetector = new QuestionDuplicateDetector();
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
  let generated = 0;
  let answerBalanceRejected = 0;
  let difficultyFallbacks = 0;

  for (const [type, requested] of Object.entries(config.categories) as Array<[PatQuestionType, number]>) {
    let accepted = 0;
    let attempts = 0;
    const difficultyRequest = config.categoryDifficulty?.[type] ?? config.difficulty;
    // Remaining requested bands, in planned (seed-shuffled) order. Each
    // acceptance consumes one occurrence of the band that was requested for
    // that candidate, so range/mix quotas hold exactly even when a grouped
    // generator (Cube Counting) accepts several questions at one band or a
    // generator reports a downgraded effective band.
    const remainingDifficulties = plannedDifficultySequence(
      difficultyRequest,
      requested,
      `${config.seed}:${type}:difficulty-sequence`,
    );
    const answerBalance = new AnswerBalanceTracker(requested);
    const maximumAttempts = requested * (config.maxAttemptsPerQuestion ?? 20);
    while (accepted < requested && attempts < maximumAttempts) {
      const candidateSeed = `${config.seed}:${type}:${attempts}`;
      const difficulty = remainingDifficulties[0];
      if (difficulty === undefined) break;
      const start = performance.now();
      const acceptedBefore = accepted;
      let lastRejectionReason: string | undefined;
      attempts += 1;
      try {
        const remainingTotal = requested - accepted;
        // Cube Counting questions intentionally share one figure in groups of
        // up to three. Cap a group at the current band's remaining quota so
        // the shared-figure optimization cannot distort the requested
        // range/mix distribution.
        const maximumGroupCount = type === "cube-counting"
          ? Math.min(
            remainingTotal,
            remainingDifficulties.filter((band) => band === difficulty).length,
          )
          : 1;
        const group = await engine.generateCandidateGroup(
          { type, seed: candidateSeed, difficulty },
          maximumGroupCount,
        );
        generated += group.length;
        for (const question of group) {
          if (accepted >= requested) break;
          // Balance check first: it is cheap, and a discarded candidate
          // needs no solver validation. Its fingerprint is not recorded, so
          // uniqueness is judged only among accepted questions.
          if (!answerBalance.allows(question)) {
            answerBalanceRejected += 1;
            increment(rejected, "answer-balance");
            increment(rejectedByCategory, type);
            increment(rejectedByDifficulty, String(difficulty));
            lastRejectionReason = "answer-balance";
            continue;
          }
          const validation = await engine.validateAsync(question);
          if (!validation.passed) throw new Error(`validation:${validation.failures.join(",")}`);
          if (!duplicateDetector.accept(question)) {
            increment(rejected, "duplicate");
            increment(rejectedByCategory, type);
            increment(rejectedByDifficulty, String(difficulty));
            lastRejectionReason = "duplicate";
            continue;
          }
          questions.push(question);
          accepted += 1;
          answerBalance.record(question);
          const consumedIndex = remainingDifficulties.indexOf(difficulty);
          if (consumedIndex >= 0) remainingDifficulties.splice(consumedIndex, 1);

          increment(acceptedByCategory, type);
          const bandKey = String(question.difficulty.band);
          increment(acceptedByDifficulty, bandKey);
          const categoryDifficultyCounts = acceptedByCategoryDifficulty[type] ??= {};
          increment(categoryDifficultyCounts, bandKey);

          const letterCounts = acceptedByCategoryAnswerLetter[type] ??= {};
          for (let index = 0; index < question.choices.length; index += 1) {
            letterCounts[answerLetter(index)] ??= 0;
          }
          increment(letterCounts, answerLetter(question.correctChoiceIndex));
          increment(acceptedByAnswerLetter, answerLetter(question.correctChoiceIndex));

          const downgradedFrom = typeof question.metadata.downgradedFrom === "number"
            ? question.metadata.downgradedFrom
            : undefined;
          const effectiveDifficulty = typeof question.metadata.effectiveDifficulty === "number"
            ? question.metadata.effectiveDifficulty
            : undefined;
          const fallbackFrom = downgradedFrom ?? difficulty;
          const fallbackTo = effectiveDifficulty ?? question.difficulty.band;
          const isFallback = (downgradedFrom !== undefined && downgradedFrom !== fallbackTo)
            || (effectiveDifficulty !== undefined && effectiveDifficulty !== difficulty)
            || question.difficulty.band !== difficulty;
          if (isFallback) {
            difficultyFallbacks += 1;
            increment(difficultyFallbacksByCategory, type);
            increment(difficultyFallbackTransitions, `${fallbackFrom}->${fallbackTo}`);
          }
        }
        traces.push({
          candidateId: group[0]?.id ?? candidateSeed,
          seed: candidateSeed,
          type,
          durationMs: performance.now() - start,
          accepted: accepted > acceptedBefore,
          ...(accepted > acceptedBefore
            ? {}
            : { rejectionReason: lastRejectionReason ?? "duplicate" }),
        });
      } catch (error) {
        generated += 1;
        const reason = error instanceof Error ? error.message : "unknown-error";
        increment(rejected, reason);
        increment(rejectedByCategory, type);
        increment(rejectedByDifficulty, String(difficulty));
        traces.push({
          candidateId: candidateSeed,
          seed: candidateSeed,
          type,
          durationMs: performance.now() - start,
          accepted: false,
          rejectionReason: reason,
        });
      }
    }
    if (accepted < requested) {
      throw new GenerationTargetError(`Generated ${accepted}/${requested} ${type} questions after ${attempts} attempts`);
    }
  }
  return {
    questions,
    stats: {
      generated,
      accepted: questions.length,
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
    },
    traces,
  };
};
