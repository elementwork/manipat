export type AngleDifficultyBand = 1 | 2 | 3 | 4 | 5;

/**
 * Angle strata, classified by the mean of the four measures. The four
 * angles of one question sit in a narrow cluster (adjacent gaps are a
 * few degrees), so the stratum is where that cluster lives: extreme
 * acute and large obtuse clusters are the perceptually hard locations
 * (a very small opening, or an opening far past a right angle), while
 * near-right clusters can be judged against the right-angle anchor.
 */
export type AngleStratum =
  | "extreme-acute"
  | "acute"
  | "near-right"
  | "obtuse"
  | "large-obtuse";

/** Centre-angle range the generator samples for each stratum. */
export const ANGLE_STRATUM_CENTER_RANGE: Readonly<
  Record<AngleStratum, readonly [number, number]>
> = {
  "extreme-acute": [15, 28],
  acute: [36, 70],
  "near-right": [79, 101],
  obtuse: [109, 131],
  "large-obtuse": [139, 157],
};

/**
 * Classify a cluster by its mean measure. Boundaries sit in the gaps
 * between the centre ranges above, so a generated cluster (whose mean
 * is within ~1.5 degrees of its sampled centre) always classifies as
 * the stratum it was sampled from.
 */
export const angleStratumForMean = (meanDegrees: number): AngleStratum => {
  if (meanDegrees < 32) return "extreme-acute";
  if (meanDegrees < 74.5) return "acute";
  if (meanDegrees < 105) return "near-right";
  if (meanDegrees < 135) return "obtuse";
  return "large-obtuse";
};

export interface AngleDifficultySpec {
  /**
   * Inclusive range every adjacent gap (sorted measures) must fall in.
   * Calibrated to Research §3.3/§7.2: real adjacent gaps run roughly
   * 3-5 degrees, 2 degrees is harder-than-real hard mode, and 8-10+
   * degrees is an easy/intro tier. Band 5 therefore stops at 2.5
   * degrees — gaps are never compressed below the band floor to make
   * a question harder; the other components below carry the top-end
   * difficulty instead.
   */
  readonly gapBandDeg: readonly [number, number];
  /**
   * Design target for the pooled Pearson correlation between an item's
   * measure and its mean ray length, across many questions of the
   * band. Zero at every band: arm lengths are drawn independently of
   * measure (Research §3.3). A systematic anti-correlation (small
   * angles drawn with long arms) was tried as a difficulty knob and
   * removed — it is a learnable signal (at band 5 the longest arm
   * marked the smallest angle in 61% of questions vs 25% by chance),
   * so it made hard questions easier for a trained candidate, not
   * harder. Independent arms still mislead by chance on individual
   * questions, which is the real-exam behaviour.
   */
  readonly armLengthCorrelationTarget: number;
  /**
   * Per-question ceiling on that correlation (four items). Cap 1 at
   * every band = no conditioning. Conditioning on any cap below 1
   * itself manufactures a reverse signal (rejecting positively
   * correlated draws biases the survivors negative: a cap of 0 makes
   * the longest arm mark the smallest angle ~47% of the time), so
   * the only cap compatible with independence is no cap. The field
   * is retained so recorded difficultyComponents stay explicit.
   */
  readonly armCorrelationCap: number;
  /**
   * Total mean-arm-length change across the full measure range.
   * Zero at every band (see armLengthCorrelationTarget): no
   * systematic arm component. Retained as an explicit spec field so
   * a future non-zero value would be a deliberate, reviewed change.
   */
  readonly armAbsoluteSpan: number;
  /**
   * Total mean-arm-length change from the smallest to the largest
   * angle within one question. Zero at every band: within a question
   * arm length carries no rank information beyond chance.
   */
  readonly armRankSpan: number;
  /** Half-width of the uniform noise added to each mean arm length. */
  readonly armNoiseHalfWidth: number;
  /** Inclusive ray-length range; the 48 cap is the layout isolation bound. */
  readonly rayLengthRange: readonly [number, number];
  /** Full-circle rotation at every band (Research §7.1). */
  readonly rotationRangeDeg: readonly [number, number];
  /**
   * Stratum sampling weights (0 = never at this band). Extreme strata
   * enter at band 3 and grow through bands 4-5; the obtuse share
   * (obtuse + large-obtuse) rises monotonically
   * 0.15 / 0.25 / 0.35 / 0.40 / 0.55, one of the measurable
   * band-4-vs-5 differences alongside gap median.
   */
  readonly stratumWeights: Readonly<Record<AngleStratum, number>>;
}

/**
 * Difficulty contract for angle discrimination. Difficulty is the
 * combination of gap band, full-circle rotation, and angle stratum
 * — not gap compression alone, and never arm-length signalling:
 * arms are independent of measure at every band. The
 * generator constructs every component inside its band (redrawing only
 * arm noise, bounded, then throwing: there is no silent downgrade to
 * an easier band), records them in `metadata.difficultyComponents`,
 * and the validator re-checks the recorded values against this table
 * and the drawn geometry.
 */
export const ANGLE_DIFFICULTY_SPECS: Readonly<
  Record<AngleDifficultyBand, AngleDifficultySpec>
> = {
  1: {
    gapBandDeg: [8, 12],
    armLengthCorrelationTarget: 0,
    armCorrelationCap: 1,
    armAbsoluteSpan: 0,
    armRankSpan: 0,
    armNoiseHalfWidth: 9,
    rayLengthRange: [25, 48],
    rotationRangeDeg: [0, 360],
    stratumWeights: {
      "extreme-acute": 0, acute: 0.55, "near-right": 0.3, obtuse: 0.15, "large-obtuse": 0,
    },
  },
  2: {
    gapBandDeg: [5.5, 8],
    armLengthCorrelationTarget: 0,
    armCorrelationCap: 1,
    armAbsoluteSpan: 0,
    armRankSpan: 0,
    armNoiseHalfWidth: 8,
    rayLengthRange: [25, 48],
    rotationRangeDeg: [0, 360],
    stratumWeights: {
      "extreme-acute": 0, acute: 0.45, "near-right": 0.3, obtuse: 0.25, "large-obtuse": 0,
    },
  },
  3: {
    gapBandDeg: [4, 5.5],
    armLengthCorrelationTarget: 0,
    armCorrelationCap: 1,
    armAbsoluteSpan: 0,
    armRankSpan: 0,
    armNoiseHalfWidth: 7,
    rayLengthRange: [25, 48],
    rotationRangeDeg: [0, 360],
    stratumWeights: {
      "extreme-acute": 0.05, acute: 0.35, "near-right": 0.25, obtuse: 0.3, "large-obtuse": 0.05,
    },
  },
  4: {
    gapBandDeg: [3, 4.35],
    armLengthCorrelationTarget: 0,
    armCorrelationCap: 1,
    armAbsoluteSpan: 0,
    armRankSpan: 0,
    armNoiseHalfWidth: 5.5,
    rayLengthRange: [25, 48],
    rotationRangeDeg: [0, 360],
    stratumWeights: {
      "extreme-acute": 0.12, acute: 0.24, "near-right": 0.24, obtuse: 0.28, "large-obtuse": 0.12,
    },
  },
  5: {
    gapBandDeg: [2.5, 3.5],
    armLengthCorrelationTarget: 0,
    armCorrelationCap: 1,
    armAbsoluteSpan: 0,
    armRankSpan: 0,
    armNoiseHalfWidth: 6,
    rayLengthRange: [25, 48],
    rotationRangeDeg: [0, 360],
    stratumWeights: {
      "extreme-acute": 0.18, acute: 0.14, "near-right": 0.13, obtuse: 0.33, "large-obtuse": 0.22,
    },
  },
};

/** Pearson correlation; 0 when either side has no variance. */
export const pearsonCorrelation = (
  xs: readonly number[],
  ys: readonly number[],
): number => {
  const count = Math.min(xs.length, ys.length);
  if (count < 2) return 0;
  const meanX = xs.slice(0, count).reduce((sum, value) => sum + value, 0) / count;
  const meanY = ys.slice(0, count).reduce((sum, value) => sum + value, 0) / count;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < count; index += 1) {
    const dx = (xs[index] as number) - meanX;
    const dy = (ys[index] as number) - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX === 0 || varianceY === 0) return 0;
  return covariance / Math.sqrt(varianceX * varianceY);
};

/**
 * Per-question arm-length correlation: Pearson r between each item's
 * measure and its mean ray length. Negative means the smaller angles
 * were drawn with the longer (perceptually inflating) arms.
 */
export const armLengthCorrelation = (
  items: readonly {
    readonly angleDegrees: number;
    readonly rayLengths: readonly [number, number];
  }[],
): number =>
  pearsonCorrelation(
    items.map(({ angleDegrees }) => angleDegrees),
    items.map(({ rayLengths }) => (rayLengths[0] + rayLengths[1]) / 2),
  );
