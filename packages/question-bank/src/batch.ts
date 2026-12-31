import { performance } from "node:perf_hooks";
import { Xoshiro128StarStar, type PatQuestionType, type RandomSource } from "@manipat/core";
import { ConfigurationError, GenerationTargetError } from "./errors.js";
import { QuestionDuplicateDetector } from "./fingerprints.js";
import type { PatEngine } from "./engine.js";
import { PAT_CATEGORIES, type AnyPatQuestion, type DifficultyBand } from "./types.js";

export interface DifficultyMix {
  readonly kind: "mix";
  readonly weights: Readonly<Partial<Record<DifficultyBand, number>>>;
}

export type DifficultyRequest = DifficultyBand | readonly [DifficultyBand, DifficultyBand] | DifficultyMix;

/**
 * Semantic duplicate handling for a batch:
 * - `"near"` (default): reject exact and near duplicates.
 * - `"exact"`: reject only semantically identical questions; near
 *   duplicates are admitted.
 * - `"off"`: no semantic duplicate rejection at all; repeats may be
 *   emitted. The duplicate-id guard still applies.
 *
 * Relaxing from the default is the escape hatch for large
 * low-difficulty batches whose unique-question space saturates
 * (Paper d1 has only ~10^2 semantically distinct questions, Cube d1
 * fewer still under near matching): with `"near"` such a batch cannot
 * reach its target and fails atomically instead of emitting repeats.
 */
export type DedupMode = "near" | "exact" | "off";

export interface BatchConfig {
  readonly seed: string;
  readonly categories: Readonly<Partial<Record<PatQuestionType, number>>>;
  readonly difficulty: DifficultyRequest;
  readonly categoryDifficulty?: Readonly<Partial<Record<PatQuestionType, DifficultyRequest>>>;
  readonly maxAttemptsPerQuestion?: number;
  /**
   * Questions from earlier batches/banks. They seed the semantic duplicate
   * detector (exact + near) and the id-uniqueness guard, so a new batch
   * never re-emits a question that is already in the bank (batch 6).
   */
  readonly existingQuestions?: readonly AnyPatQuestion[];
  /** Semantic duplicate handling; default `"near"`. See {@link DedupMode}. */
  readonly dedup?: DedupMode;
  /**
   * Multiplier (0..1) on every per-type near-duplicate threshold;
   * default 1. Lower relaxes near rejection, 0 is exact-only. Only
   * meaningful with `dedup: "near"` (the default); combining it with
   * `"exact"`/`"off"` is a configuration error.
   */
  readonly nearThresholdScale?: number;
}

const BATCH_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "seed", "categories", "difficulty", "categoryDifficulty", "maxAttemptsPerQuestion",
  "existingQuestions", "dedup", "nearThresholdScale",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validateDifficultyRequest = (request: unknown, path: string): void => {
  if (typeof request === "number") {
    if (!Number.isInteger(request) || request < 1 || request > 5) {
      throw new ConfigurationError(
        `${path} must be a difficulty band (integer 1-5), a [minimum, maximum] range, or a mix; got ${request}`,
      );
    }
    return;
  }
  if (Array.isArray(request)) {
    if (request.length !== 2) {
      throw new ConfigurationError(`${path} range must have exactly two bands, got ${request.length}`);
    }
    const [minimum, maximum] = request as readonly unknown[];
    validateDifficultyRequest(minimum, `${path}[0]`);
    validateDifficultyRequest(maximum, `${path}[1]`);
    if ((minimum as number) > (maximum as number)) {
      throw new ConfigurationError(
        `${path} range minimum ${String(minimum)} exceeds maximum ${String(maximum)}`,
      );
    }
    return;
  }
  if (isRecord(request) && request.kind === "mix") {
    for (const key of Object.keys(request)) {
      if (key !== "kind" && key !== "weights") {
        throw new ConfigurationError(`${path} has unknown key "${key}"`);
      }
    }
    if (!isRecord(request.weights) || Object.keys(request.weights).length === 0) {
      throw new ConfigurationError(`${path}.weights must be a non-empty object keyed by difficulty band`);
    }
    for (const [band, weight] of Object.entries(request.weights)) {
      if (!/^[1-5]$/u.test(band)) {
        throw new ConfigurationError(`${path}.weights has unknown difficulty band "${band}"`);
      }
      if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
        throw new ConfigurationError(
          `${path}.weights["${band}"] must be a positive finite number, got ${String(weight)}`,
        );
      }
    }
    return;
  }
  throw new ConfigurationError(
    `${path} must be a difficulty band (integer 1-5), a [minimum, maximum] range, or a mix`,
  );
};

/**
 * Validates a batch configuration before any generation happens, so an
 * invalid config fails atomically with a {@link ConfigurationError} naming
 * the offending field instead of producing a partial or silently
 * mis-scoped batch (unknown category keys, zero/negative/fractional
 * counts, a difficulty override for a category that is not requested,
 * non-positive attempt budgets, …).
 */
export const validateBatchConfig = (config: BatchConfig): void => {
  if (!isRecord(config)) throw new ConfigurationError("Batch config must be an object");
  for (const key of Object.keys(config)) {
    if (!BATCH_CONFIG_KEYS.has(key)) {
      throw new ConfigurationError(`Batch config has unknown key "${key}"`);
    }
  }
  if (typeof config.seed !== "string" || config.seed.trim().length === 0) {
    throw new ConfigurationError("Batch config seed must be a non-empty string");
  }
  if (!isRecord(config.categories) || Object.keys(config.categories).length === 0) {
    throw new ConfigurationError("Batch config categories must be a non-empty object");
  }
  for (const [type, count] of Object.entries(config.categories)) {
    if (!(PAT_CATEGORIES as readonly string[]).includes(type)) {
      throw new ConfigurationError(
        `Batch config categories has unknown category "${type}"; expected one of ${PAT_CATEGORIES.join(", ")}`,
      );
    }
    if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) {
      throw new ConfigurationError(
        `Batch config categories["${type}"] must be a positive integer, got ${String(count)}`,
      );
    }
  }
  validateDifficultyRequest(config.difficulty, "Batch config difficulty");
  if (config.categoryDifficulty !== undefined) {
    if (!isRecord(config.categoryDifficulty)) {
      throw new ConfigurationError("Batch config categoryDifficulty must be an object");
    }
    for (const [type, request] of Object.entries(config.categoryDifficulty)) {
      if (!(PAT_CATEGORIES as readonly string[]).includes(type)) {
        throw new ConfigurationError(
          `Batch config categoryDifficulty has unknown category "${type}"; expected one of ${PAT_CATEGORIES.join(", ")}`,
        );
      }
      if (!(type in config.categories)) {
        throw new ConfigurationError(
          `Batch config categoryDifficulty["${type}"] has no matching entry in categories`,
        );
      }
      validateDifficultyRequest(request, `Batch config categoryDifficulty["${type}"]`);
    }
  }
  if (config.existingQuestions !== undefined) {
    if (!Array.isArray(config.existingQuestions)) {
      throw new ConfigurationError("Batch config existingQuestions must be an array of questions");
    }
    config.existingQuestions.forEach((question, index) => {
      if (!isRecord(question)
        || typeof question.id !== "string" || question.id.length === 0
        || typeof question.type !== "string"
        || !(PAT_CATEGORIES as readonly string[]).includes(question.type)) {
        throw new ConfigurationError(
          `Batch config existingQuestions[${index}] must be a question with a non-empty id and a known type`,
        );
      }
    });
  }
  if (config.maxAttemptsPerQuestion !== undefined
    && (!Number.isInteger(config.maxAttemptsPerQuestion) || config.maxAttemptsPerQuestion < 1)) {
    throw new ConfigurationError(
      `Batch config maxAttemptsPerQuestion must be a positive integer, got ${String(config.maxAttemptsPerQuestion)}`,
    );
  }
  if (config.dedup !== undefined
    && config.dedup !== "near" && config.dedup !== "exact" && config.dedup !== "off") {
    throw new ConfigurationError(
      `Batch config dedup must be "near", "exact", or "off", got ${String(config.dedup)}`,
    );
  }
  if (config.nearThresholdScale !== undefined) {
    if (typeof config.nearThresholdScale !== "number"
      || !Number.isFinite(config.nearThresholdScale)
      || config.nearThresholdScale < 0 || config.nearThresholdScale > 1) {
      throw new ConfigurationError(
        `Batch config nearThresholdScale must be a number from 0 to 1, got ${String(config.nearThresholdScale)}`,
      );
    }
    if (config.dedup !== undefined && config.dedup !== "near") {
      throw new ConfigurationError(
        `Batch config nearThresholdScale only applies with dedup "near", got dedup "${config.dedup}"`,
      );
    }
  }
};

export interface CandidateTrace {
  readonly candidateId: string;
  readonly seed: string;
  readonly type: PatQuestionType;
  readonly durationMs: number;
  readonly accepted: boolean;
  readonly rejectionReason?: string;
}

/**
 * Batch accounting, in two units that must not be mixed:
 *
 * - Candidate questions: `generated` counts every question a generator
 *   actually returned; each one ends up exactly once in `accepted` or in
 *   `rejected` (by reason), so `generated === accepted + rejectedTotal`
 *   always holds. A generator call that throws returned no candidate and
 *   adds nothing to `generated`/`rejected`.
 * - Attempts: `attempts` counts candidate-group calls (one trace each);
 *   `failedAttempts` is the subset that threw (generation error, or a
 *   validation failure that rolled its whole group back).
 */
export interface GenerationStats {
  /** Candidate questions returned by generators (accepted + rejected). */
  readonly generated: number;
  readonly accepted: number;
  /** Candidate questions rejected, by reason; sums to `rejectedTotal`. */
  readonly rejected: Readonly<Record<string, number>>;
  /** Total rejected candidate questions (`generated - accepted`). */
  readonly rejectedTotal: number;
  /** Candidate-group attempts (one per trace). */
  readonly attempts: number;
  /** Attempts that threw; their groups contributed no accepted questions. */
  readonly failedAttempts: number;
  readonly attemptsByCategory: Readonly<Record<string, number>>;
  readonly failedAttemptsByCategory: Readonly<Record<string, number>>;
  /**
   * Duplicate rejections, split by kind. Exact duplicates (same content
   * fingerprint as an accepted/staged question) are recorded under
   * `rejected["duplicate"]`; near duplicates — rejected by the duplicate
   * detector at commit time despite a distinct fingerprint — under
   * `rejected["duplicate-near"]`. `duplicateRejected` is their sum.
   */
  readonly duplicateRejected: number;
  readonly exactDuplicateRejected: number;
  readonly nearDuplicateRejected: number;
  /** Dedup mode the batch ran with (`"near"` unless relaxed). */
  readonly dedupMode: DedupMode;
  /** Near-threshold multiplier the batch ran with (1 unless relaxed). */
  readonly nearThresholdScale: number;
  /** Candidates that failed validation (their group was rolled back). */
  readonly validationRejected: number;
  /**
   * Candidates discarded because another member of their group threw:
   * previously staged accepts and not-yet-evaluated members alike. The
   * throwing candidate itself is counted under its own reason, not here.
   */
  readonly groupRollbackRejected: number;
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
  /**
   * Accepted Aperture questions whose median distractor similarity
   * missed the band's similarity band (`similarityBandMet: false` in
   * their difficulty components). Soft-target misses are accepted but
   * never silent: they are counted here, split by band, with the rate
   * over accepted Aperture questions (0 when none were accepted).
   */
  readonly similarityBandFallbacks: number;
  readonly similarityBandFallbacksByDifficulty: Readonly<Record<string, number>>;
  readonly similarityBandFallbackRate: number;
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
    throw new ConfigurationError(`Difficulty band must be an integer from 1 to 5, got ${band}`);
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
    .map(([band, weight]) => {
      if (!Number.isFinite(weight) || weight <= 0) {
        throw new ConfigurationError(
          `Difficulty mix weight for band ${band} must be a positive finite number, got ${weight}`,
        );
      }
      return { band: assertBand(Number(band)), weight };
    })
    .sort((a, b) => a.band - b.band);
  const totalWeight = entries.reduce((sum, { weight }) => sum + weight, 0);
  if (entries.length === 0 || totalWeight <= 0) {
    throw new ConfigurationError("Difficulty mix has no positive weights");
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
    throw new ConfigurationError(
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

  /** Opaque snapshot for group rollback; restore returns to this state. */
  public snapshot(): { acceptedTotal: number; acceptedInBlock: number; counts: number[] } {
    return {
      acceptedTotal: this.#acceptedTotal,
      acceptedInBlock: this.#acceptedInBlock,
      counts: [...this.#counts],
    };
  }

  public restore(snapshot: { acceptedTotal: number; acceptedInBlock: number; counts: number[] }): void {
    this.#acceptedTotal = snapshot.acceptedTotal;
    this.#acceptedInBlock = snapshot.acceptedInBlock;
    this.#counts = [...snapshot.counts];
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

/**
 * Mutable batch counters. Everything except the attempt/generated tallies
 * lives here so a throwing group can snapshot-and-restore the rejected-side
 * counters; accepted-side counters are only touched at group commit.
 */
interface MutableBatchState {
  rejected: Record<string, number>;
  acceptedByCategory: Record<string, number>;
  acceptedByDifficulty: Record<string, number>;
  rejectedByCategory: Record<string, number>;
  rejectedByDifficulty: Record<string, number>;
  acceptedByAnswerLetter: Record<string, number>;
  acceptedByCategoryAnswerLetter: Record<string, Record<string, number>>;
  acceptedByCategoryDifficulty: Record<string, Record<string, number>>;
  difficultyFallbacksByCategory: Record<string, number>;
  difficultyFallbackTransitions: Record<string, number>;
  similarityBandFallbacksByDifficulty: Record<string, number>;
  rejectedTotal: number;
  answerBalanceRejected: number;
  exactDuplicateRejected: number;
  nearDuplicateRejected: number;
  validationRejected: number;
  groupRollbackRejected: number;
  difficultyFallbacks: number;
  similarityBandFallbacks: number;
}

const newMutableBatchState = (): MutableBatchState => ({
  rejected: {},
  acceptedByCategory: {},
  acceptedByDifficulty: {},
  rejectedByCategory: {},
  rejectedByDifficulty: {},
  acceptedByAnswerLetter: {},
  acceptedByCategoryAnswerLetter: {},
  acceptedByCategoryDifficulty: {},
  difficultyFallbacksByCategory: {},
  difficultyFallbackTransitions: {},
  similarityBandFallbacksByDifficulty: {},
  rejectedTotal: 0,
  answerBalanceRejected: 0,
  exactDuplicateRejected: 0,
  nearDuplicateRejected: 0,
  validationRejected: 0,
  groupRollbackRejected: 0,
  difficultyFallbacks: 0,
  similarityBandFallbacks: 0,
});

/** Human-readable difficulty request for error messages. */
const describeDifficultyRequest = (request: DifficultyRequest): string => {
  if (typeof request === "number") return `difficulty ${request}`;
  if (isDifficultyMix(request)) {
    const weights = Object.entries(request.weights)
      .map(([band, weight]) => `${band}:${weight}`).join(", ");
    return `difficulty mix {${weights}}`;
  }
  return `difficulty ${request[0]}-${request[1]}`;
};

/**
 * Generates a batch category by category. Each candidate group (a single
 * question, or a shared-figure Cube Counting group) is transactional:
 * members are balance-checked, validated, and exact-duplicate-checked into
 * a staging list, and only committed — questions, stats, answer-balance
 * state, difficulty-quota consumption, and duplicate-detector records —
 * once the whole group has been processed without throwing. If a member
 * throws (validation failure, engine error), every staged accept and every
 * not-yet-evaluated member is rolled back and counted under
 * `group-rollback`; the throwing candidate is counted once under its own
 * reason. Rejections recorded earlier in the same group are likewise
 * rolled back into that accounting, so no candidate is ever counted twice
 * and `generated === accepted + rejectedTotal` holds at all times.
 *
 * Duplicate handling is split to keep rollback possible: semantic exact/near
 * duplicates (against committed, existing-bank, and staged questions) and
 * duplicate ids are pre-checked without mutating the detector, and
 * `duplicateDetector.acceptDetailed` is called only at commit.
 *
 * Failure is atomic at batch level too: if a category cannot reach its
 * requested count within the attempt budget, a {@link GenerationTargetError}
 * (with a counts snapshot in `details`) is thrown and no partial result is
 * returned.
 */
export const generateBatch = async (
  engine: PatEngine,
  config: BatchConfig,
): Promise<BatchResult> => {
  validateBatchConfig(config);
  const questions: AnyPatQuestion[] = [];
  const traces: CandidateTrace[] = [];
  const existingQuestions = config.existingQuestions ?? [];
  const dedupMode: DedupMode = config.dedup ?? "near";
  const nearThresholdScale = config.nearThresholdScale ?? 1;
  const detectorOptions = {
    rejectNearDuplicates: dedupMode === "near",
    thresholdScale: nearThresholdScale,
  };
  const duplicateDetector = new QuestionDuplicateDetector(existingQuestions, detectorOptions);
  const committedIds = new Set(existingQuestions.map(({ id }) => id));
  let state = newMutableBatchState();
  let generated = 0;
  let attempts = 0;
  let failedAttempts = 0;
  const attemptsByCategory: Record<string, number> = {};
  const failedAttemptsByCategory: Record<string, number> = {};

  const rejectCandidate = (
    reason: string,
    type: PatQuestionType,
    difficulty: DifficultyBand,
    kind?: "answer-balance" | "exact-duplicate" | "near-duplicate" | "validation" | "group-rollback",
  ): void => {
    increment(state.rejected, reason);
    increment(state.rejectedByCategory, type);
    increment(state.rejectedByDifficulty, String(difficulty));
    state.rejectedTotal += 1;
    if (kind === "answer-balance") state.answerBalanceRejected += 1;
    else if (kind === "exact-duplicate") state.exactDuplicateRejected += 1;
    else if (kind === "near-duplicate") state.nearDuplicateRejected += 1;
    else if (kind === "validation") state.validationRejected += 1;
    else if (kind === "group-rollback") state.groupRollbackRejected += 1;
  };

  const recordAcceptedStats = (
    question: AnyPatQuestion,
    type: PatQuestionType,
    difficulty: DifficultyBand,
  ): void => {
    increment(state.acceptedByCategory, type);
    const bandKey = String(question.difficulty.band);
    increment(state.acceptedByDifficulty, bandKey);
    const categoryDifficultyCounts = state.acceptedByCategoryDifficulty[type] ??= {};
    increment(categoryDifficultyCounts, bandKey);

    const letterCounts = state.acceptedByCategoryAnswerLetter[type] ??= {};
    for (let index = 0; index < question.choices.length; index += 1) {
      letterCounts[answerLetter(index)] ??= 0;
    }
    increment(letterCounts, answerLetter(question.correctChoiceIndex));
    increment(state.acceptedByAnswerLetter, answerLetter(question.correctChoiceIndex));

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
      state.difficultyFallbacks += 1;
      increment(state.difficultyFallbacksByCategory, type);
      increment(state.difficultyFallbackTransitions, `${fallbackFrom}->${fallbackTo}`);
    }

    if (type === "aperture") {
      const components = question.metadata.difficultyComponents as
        | { readonly similarityBandMet?: unknown }
        | undefined;
      if (components?.similarityBandMet === false) {
        state.similarityBandFallbacks += 1;
        increment(state.similarityBandFallbacksByDifficulty, bandKey);
      }
    }
  };

  for (const [type, requested] of Object.entries(config.categories) as Array<[PatQuestionType, number]>) {
    let accepted = 0;
    let categoryAttempts = 0;
    const difficultyRequest = config.categoryDifficulty?.[type] ?? config.difficulty;
    // Remaining requested bands, in planned (seed-shuffled) order. Each
    // committed acceptance consumes one occurrence of the band that was
    // requested for that candidate, so range/mix quotas hold exactly even
    // when a grouped generator (Cube Counting) accepts several questions at
    // one band or a generator reports a downgraded effective band.
    const remainingDifficulties = plannedDifficultySequence(
      difficultyRequest,
      requested,
      `${config.seed}:${type}:difficulty-sequence`,
    );
    const answerBalance = new AnswerBalanceTracker(requested);
    const maximumAttempts = requested * (config.maxAttemptsPerQuestion ?? 20);
    while (accepted < requested && categoryAttempts < maximumAttempts) {
      const candidateSeed = `${config.seed}:${type}:${categoryAttempts}`;
      const difficulty = remainingDifficulties[0];
      if (difficulty === undefined) break;
      const start = performance.now();
      const acceptedBefore = accepted;
      let lastRejectionReason: string | undefined;
      categoryAttempts += 1;
      attempts += 1;
      increment(attemptsByCategory, type);
      // Snapshot for group rollback: rejected-side counters and the
      // tentative balance records of staged members.
      const stateSnapshot = structuredClone(state);
      const balanceSnapshot = answerBalance.snapshot();
      let group: readonly AnyPatQuestion[] | undefined;
      let failingIndex = -1;
      try {
        const remainingTotal = requested - accepted;
        // Cube Counting questions intentionally share one figure in groups of
        // up to four. Cap a group at the current band's remaining quota so
        // the shared-figure optimization cannot distort the requested
        // range/mix distribution.
        const maximumGroupCount = type === "cube-counting"
          ? Math.min(
            remainingTotal,
            remainingDifficulties.filter((band) => band === difficulty).length,
          )
          : 1;
        group = await engine.generateCandidateGroup(
          { type, seed: candidateSeed, difficulty },
          maximumGroupCount,
        );
        generated += group.length;
        if (group.length === 0) {
          failedAttempts += 1;
          increment(failedAttemptsByCategory, type);
          traces.push({
            candidateId: candidateSeed,
            seed: candidateSeed,
            type,
            durationMs: performance.now() - start,
            accepted: false,
            rejectionReason: "empty-group",
          });
          continue;
        }
        const staged: AnyPatQuestion[] = [];
        const stagedIds = new Set<string>();
        for (let index = 0; index < group.length; index += 1) {
          const question = group[index] as AnyPatQuestion;
          failingIndex = index;
          if (accepted + staged.length >= requested) {
            rejectCandidate("surplus", type, difficulty);
            lastRejectionReason = "surplus";
            continue;
          }
          // Balance check first: it is cheap, and a discarded candidate
          // needs no solver validation. Its fingerprint is not recorded, so
          // uniqueness is judged only among accepted questions.
          if (!answerBalance.allows(question)) {
            rejectCandidate("answer-balance", type, difficulty, "answer-balance");
            lastRejectionReason = "answer-balance";
            continue;
          }
          const validation = await engine.validateAsync(question);
          if (!validation.passed) throw new Error(`validation:${validation.failures.join(",")}`);
          // Id uniqueness guard: ids are content fingerprints, so the same
          // seed at another band (or an existing-bank question) can collide
          // even when the semantics differ; never emit a duplicate id.
          if (committedIds.has(question.id) || stagedIds.has(question.id)) {
            rejectCandidate("duplicate-id", type, difficulty, "exact-duplicate");
            lastRejectionReason = "duplicate-id";
            continue;
          }
          // Semantic dedup pre-check (non-mutating): exact and near
          // duplicates of committed/existing questions, plus staged
          // siblings within this group. Skipped entirely when dedup is
          // "off"; in "exact" mode near duplicates are admitted.
          const duplicateStatus = dedupMode === "off"
            ? undefined
            : (() => {
              const duplicate = duplicateDetector.check(question);
              const stagedDuplicate = staged.length === 0
                ? undefined
                : new QuestionDuplicateDetector(staged, detectorOptions).check(question);
              return duplicate.status !== "new" ? duplicate.status : stagedDuplicate?.status;
            })();
          if (duplicateStatus === "exact"
            || (duplicateStatus === "near" && dedupMode === "near")) {
            const reason = duplicateStatus === "exact" ? "duplicate" : "duplicate-near";
            rejectCandidate(
              reason,
              type,
              difficulty,
              duplicateStatus === "exact" ? "exact-duplicate" : "near-duplicate",
            );
            lastRejectionReason = reason;
            continue;
          }
          staged.push(question);
          stagedIds.add(question.id);
          // Tentative: restored on rollback, and re-recorded for survivors
          // only at commit (a near-duplicate drop must not consume balance).
          answerBalance.record(question);
        }
        failingIndex = -1;
        // Commit: pre-checked above, so acceptDetailed should admit every
        // staged question; a refusal here (defensive) is classified by its
        // exact/near status and only that question is dropped.
        const survivors: AnyPatQuestion[] = [];
        for (const question of staged) {
          if (dedupMode === "off") {
            committedIds.add(question.id);
            survivors.push(question);
            continue;
          }
          const result = duplicateDetector.acceptDetailed(question);
          // "near" here means admitted in exact mode (rejectNearDuplicates
          // is off, so acceptDetailed indexed it); only a refusal drops.
          if (result.status === "new"
            || (result.status === "near" && dedupMode === "exact")) {
            committedIds.add(question.id);
            survivors.push(question);
          } else {
            const reason = result.status === "exact" ? "duplicate" : "duplicate-near";
            rejectCandidate(
              reason,
              type,
              difficulty,
              result.status === "exact" ? "exact-duplicate" : "near-duplicate",
            );
            lastRejectionReason = reason;
          }
        }
        answerBalance.restore(balanceSnapshot);
        for (const question of survivors) {
          questions.push(question);
          accepted += 1;
          answerBalance.record(question);
          const consumedIndex = remainingDifficulties.indexOf(difficulty);
          if (consumedIndex >= 0) remainingDifficulties.splice(consumedIndex, 1);
          recordAcceptedStats(question, type, difficulty);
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
        // Roll the whole group back: counters and balance return to their
        // pre-group state (nothing was committed, so questions, difficulty
        // quotas, and the detector need no undo), then each returned
        // candidate is counted exactly once — the throwing one under its
        // own reason, every other member under `group-rollback`. A
        // generation throw returned no candidates, so it counts only as a
        // failed attempt, never as a generated/rejected question.
        state = stateSnapshot;
        answerBalance.restore(balanceSnapshot);
        failedAttempts += 1;
        increment(failedAttemptsByCategory, type);
        const reason = error instanceof Error ? error.message : "unknown-error";
        if (group !== undefined) {
          for (let index = 0; index < group.length; index += 1) {
            if (index === failingIndex) {
              rejectCandidate(
                reason,
                type,
                difficulty,
                reason.startsWith("validation:") ? "validation" : undefined,
              );
            } else {
              rejectCandidate("group-rollback", type, difficulty, "group-rollback");
            }
          }
        }
        traces.push({
          candidateId: group?.[0]?.id ?? candidateSeed,
          seed: candidateSeed,
          type,
          durationMs: performance.now() - start,
          accepted: false,
          rejectionReason: reason,
        });
      }
    }
    if (accepted < requested) {
      const duplicateRejections = state.exactDuplicateRejected + state.nearDuplicateRejected;
      const suggestions = [
        "mix difficulty bands (e.g. --difficulty 1-2 or --difficulty-mix 1:1,2:1) "
          + "so the batch draws on a larger unique-question space",
      ];
      if (duplicateRejections > 0 && dedupMode === "near") {
        suggestions.push(
          "relax duplicate detection (--near-threshold <0..1> to shrink the "
            + "near-duplicate radius, --dedup exact to admit near duplicates, "
            + "or --dedup off to admit repeats)",
        );
      } else if (duplicateRejections > 0 && dedupMode === "exact") {
        suggestions.push(
          "relax duplicate detection further (--dedup off admits repeats; "
            + "the unique-question space at this band may simply be smaller "
            + "than the requested count)",
        );
      }
      throw new GenerationTargetError(
        `Generated ${accepted}/${requested} ${type} questions `
          + `(${describeDifficultyRequest(difficultyRequest)}, dedup ${dedupMode}`
          + `${dedupMode === "near" ? `, near-threshold scale ${nearThresholdScale}` : ""}) `
          + `after ${categoryAttempts} attempts; no partial batch was emitted. `
          + `To reach ${requested}: ${suggestions.join("; or ")}.`,
        {
          category: type,
          requested,
          accepted,
          attempts: categoryAttempts,
          maxAttempts: maximumAttempts,
          generated,
          rejected: { ...state.rejected },
          failedAttempts,
          difficulty: describeDifficultyRequest(difficultyRequest),
          dedupMode,
          nearThresholdScale,
          exactDuplicateRejected: state.exactDuplicateRejected,
          nearDuplicateRejected: state.nearDuplicateRejected,
        },
      );
    }
  }
  return {
    questions,
    stats: {
      generated,
      accepted: questions.length,
      rejected: state.rejected,
      rejectedTotal: state.rejectedTotal,
      attempts,
      failedAttempts,
      attemptsByCategory,
      failedAttemptsByCategory,
      duplicateRejected: state.exactDuplicateRejected + state.nearDuplicateRejected,
      exactDuplicateRejected: state.exactDuplicateRejected,
      nearDuplicateRejected: state.nearDuplicateRejected,
      dedupMode,
      nearThresholdScale,
      validationRejected: state.validationRejected,
      groupRollbackRejected: state.groupRollbackRejected,
      acceptedByCategory: state.acceptedByCategory,
      acceptedByDifficulty: state.acceptedByDifficulty,
      rejectedByCategory: state.rejectedByCategory,
      rejectedByDifficulty: state.rejectedByDifficulty,
      acceptedByAnswerLetter: state.acceptedByAnswerLetter,
      acceptedByCategoryAnswerLetter: state.acceptedByCategoryAnswerLetter,
      acceptedByCategoryDifficulty: state.acceptedByCategoryDifficulty,
      answerBalanceRejected: state.answerBalanceRejected,
      difficultyFallbacks: state.difficultyFallbacks,
      difficultyFallbacksByCategory: state.difficultyFallbacksByCategory,
      difficultyFallbackTransitions: state.difficultyFallbackTransitions,
      similarityBandFallbacks: state.similarityBandFallbacks,
      similarityBandFallbacksByDifficulty: state.similarityBandFallbacksByDifficulty,
      similarityBandFallbackRate: (state.acceptedByCategory.aperture ?? 0) === 0
        ? 0
        : state.similarityBandFallbacks / (state.acceptedByCategory.aperture ?? 1),
    },
    traces,
  };
};
