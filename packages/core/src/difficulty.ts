/**
 * Difficulty score derived from measured difficulty components.
 *
 * Before the re-audit P2-15 fix, `difficulty.raw`/`normalized` were label
 * functions of the requested band (e.g. `band * 10 + size / 5`,
 * `normalized = band / 5`): two questions in one band with very different
 * measured components scored almost identically, and the score added no
 * information beyond the band label. The score is now a weighted mean of
 * per-category subscores, each computed from the question's actual
 * `difficultyComponents` measurements (gap size, distractor similarity,
 * cube count, fold count, …) and normalized to [0, 1] by that category's
 * documented caps. `raw` is the same value on a 0–100 scale.
 *
 * The band remains the authoritative difficulty contract (enforced by
 * each category's difficulty spec/validator); this score is descriptive
 * metadata for sorting/filtering within and across bands, not a gate.
 * Changing it does not change question identity, answers, or schema:
 * `difficulty.raw`/`normalized` keep their types and ranges, so no
 * schemaVersion bump is required (engine 0.2.0 / schema 2 unchanged).
 */
export interface DifficultySubscore {
  /** Measured component mapped to [0, 1]; values outside are clamped. */
  readonly value: number;
  /** Relative weight; defaults to 1. Must be positive. */
  readonly weight?: number;
}

export interface DerivedDifficultyScore {
  /** 0–100 scale. */
  readonly raw: number;
  /** 0–1 scale; `raw / 100`. */
  readonly normalized: number;
}

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

export const deriveDifficultyScore = (
  subscores: readonly DifficultySubscore[],
): DerivedDifficultyScore => {
  if (subscores.length === 0) {
    throw new RangeError("deriveDifficultyScore requires at least one subscore");
  }
  let weighted = 0;
  let totalWeight = 0;
  for (const { value, weight = 1 } of subscores) {
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new RangeError("Difficulty subscore weights must be positive");
    }
    weighted += clamp01(value) * weight;
    totalWeight += weight;
  }
  const normalized = clamp01(weighted / totalWeight);
  return { raw: normalized * 100, normalized };
};

/** Linear map of a measured value onto [0, 1] between floor and cap. */
export const difficultyRamp = (value: number, floor: number, cap: number): number => {
  if (!(cap > floor)) throw new RangeError("difficultyRamp requires cap > floor");
  return clamp01((value - floor) / (cap - floor));
};
