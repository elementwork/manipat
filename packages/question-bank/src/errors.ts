/** Snapshot of a failed batch at the moment its target became unreachable. */
export interface GenerationTargetDetails {
  readonly category: string;
  readonly requested: number;
  readonly accepted: number;
  /** Candidate-group attempts made for `category` (not candidate questions). */
  readonly attempts: number;
  readonly maxAttempts: number;
  /** Candidate questions returned by the generator across the whole batch. */
  readonly generated: number;
  /** Candidate questions rejected across the whole batch, by reason. */
  readonly rejected: Readonly<Record<string, number>>;
  /** Attempts that threw (generation or validation) across the whole batch. */
  readonly failedAttempts: number;
  /** Human-readable difficulty request for `category` (e.g. "difficulty 1"). */
  readonly difficulty: string;
  /** Dedup mode the batch ran with ("near" | "exact" | "off"). */
  readonly dedupMode: string;
  /** Near-threshold multiplier the batch ran with (1 unless relaxed). */
  readonly nearThresholdScale: number;
  /** Exact-duplicate rejections across the whole batch. */
  readonly exactDuplicateRejected: number;
  /** Near-duplicate rejections across the whole batch. */
  readonly nearDuplicateRejected: number;
}

/**
 * A batch could not reach its requested count within the attempt budget.
 * Throwing is atomic: `generateBatch` returns no partial `BatchResult`, so
 * callers never receive a half-finished set; `details` carries the counts
 * for reporting instead.
 */
export class GenerationTargetError extends Error {
  public override readonly name = "GenerationTargetError";
  public readonly details?: GenerationTargetDetails;

  public constructor(message: string, details?: GenerationTargetDetails) {
    super(message);
    if (details !== undefined) this.details = details;
  }
}

export class PersistedValidationError extends Error {
  public override readonly name = "PersistedValidationError";
}

export class ConfigurationError extends Error {
  public override readonly name = "ConfigurationError";
}
