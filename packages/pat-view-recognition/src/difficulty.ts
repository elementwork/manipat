import type { Segment2 } from "@manipat/core";
import type { OrthographicView } from "@manipat/geometry";
import type { TfeDistractorMutation, TfeViewName } from "./types.js";

export type TfeDifficultyBand = 1 | 2 | 3 | 4 | 5;

/**
 * Batch-5 difficulty contract for Top-Front-End / view recognition
 * (audit §6.2, §10 batch 5). Difficulty is the combination of object
 * feature count, cylinder vocabulary, logical line count of the
 * missing view, hidden-line share, and distractor mutation subtlety —
 * not atomic segment count, which is not comparable across drawings
 * (a cylinder circle is 32 atomic chords but one logical line; batch 3
 * measured atomic visible medians of 9/21/24 at d1/d3/d5, which mostly
 * reflects polygonization, not student workload).
 *
 * - `perturbationPctRange`: magnitude (percent of view span, or of
 *   segment length for shorten-line) of move-line / shorten-line /
 *   dimension-change / add-edge mutations. Band 5 moves a feature line
 *   by 3.5-7% of the span; band 1 by 14-20%.
 * - `logicalLineRange`: target logical line count of the correct
 *   (missing) view, counting merged collinear runs and merged arc/circle
 *   chord chains as one line each (`tfeViewLineMetrics`). Band 5 is
 *   capped so the drawing stays readable in exam time; its difficulty
 *   comes from mutation subtlety, cylinder features and hidden lines.
 * - `hiddenLineRatioRange`: target hidden share of logical lines.
 *   Band 1 must still test hidden lines (audit: 44% of band-1 correct
 *   views had no dashed line), so missing-view selection strongly
 *   prefers a view with at least one hidden logical line at band 1.
 * - Pool weights: template family weights, a cylinder-template
 *   multiplier and feature-count weights together set the emitted
 *   feature-count / cylinder-feature distribution per band. Band 4 and
 *   5 differ in cylinder multiplier, perturbation range, logical-line
 *   and hidden-ratio targets, and mutation weights — not only in a
 *   segment-count threshold.
 * - `mutationWeights`: selection preference per distractor mutation.
 *   All twelve mutations are produced across the bands; gross errors
 *   (wrong-projection, large dimension change) dominate band 1, while
 *   semantic feature mutations (hole<->boss kind swap, feature
 *   position swap, duplicated feature kind, boss flipped to the other
 *   side), visibility flips and small line moves dominate band 5, so
 *   the composition cannot be learned as mostly move/mirror/dimension
 *   line surgery (re-audit §4.2).
 */
export interface TfeDifficultySpec {
  readonly perturbationPctRange: readonly [number, number];
  readonly logicalLineRange: readonly [number, number];
  readonly hiddenLineRatioRange: readonly [number, number];
  readonly foundationWeight: number;
  readonly curvedFoundationWeight: number;
  readonly advancedWeight: number;
  readonly cylinderMultiplier: number;
  /** Pool multiplier by template feature count 1, 2, 3, 4+. */
  readonly featureCountWeights: readonly [number, number, number, number];
  readonly mutationWeights: Readonly<Record<TfeDistractorMutation, number>>;
}

export const TFE_DIFFICULTY_SPECS: Readonly<
  Record<TfeDifficultyBand, TfeDifficultySpec>
> = {
  1: {
    perturbationPctRange: [14, 20],
    logicalLineRange: [6, 10],
    hiddenLineRatioRange: [0.03, 0.3],
    foundationWeight: 1,
    curvedFoundationWeight: 1,
    advancedWeight: 0,
    cylinderMultiplier: 2,
    featureCountWeights: [2, 2, 0, 0],
    mutationWeights: {
      "wrong-projection": 0.7,
      "move-line": 0.6,
      "shorten-line": 0.8,
      "visibility-flip": 0.9,
      "mirror-view": 0.8,
      "dimension-change": 1.2,
      "add-edge": 1.1,
      "delete-edge": 1.1,
      "feature-kind-swap": 0.5,
      "feature-swap": 0.5,
      "feature-duplicate": 0.5,
      "feature-flip-side": 0.5,
    },
  },
  2: {
    perturbationPctRange: [11, 16],
    logicalLineRange: [7, 11],
    hiddenLineRatioRange: [0.05, 0.32],
    foundationWeight: 2,
    curvedFoundationWeight: 1,
    advancedWeight: 1,
    cylinderMultiplier: 2,
    featureCountWeights: [1, 2, 2, 1],
    mutationWeights: {
      "wrong-projection": 0.6,
      "move-line": 0.8,
      "shorten-line": 0.7,
      "visibility-flip": 1,
      "mirror-view": 0.8,
      "dimension-change": 1.1,
      "add-edge": 1,
      "delete-edge": 1,
      "feature-kind-swap": 0.8,
      "feature-swap": 0.8,
      "feature-duplicate": 0.8,
      "feature-flip-side": 0.8,
    },
  },
  3: {
    perturbationPctRange: [8, 12],
    logicalLineRange: [8, 12],
    hiddenLineRatioRange: [0.08, 0.35],
    foundationWeight: 1,
    curvedFoundationWeight: 1,
    advancedWeight: 2,
    cylinderMultiplier: 2,
    featureCountWeights: [0, 1, 2, 2],
    mutationWeights: {
      "wrong-projection": 0.5,
      "move-line": 1.1,
      "shorten-line": 1,
      "visibility-flip": 1.25,
      "mirror-view": 0.8,
      "dimension-change": 0.9,
      "add-edge": 1,
      "delete-edge": 1,
      "feature-kind-swap": 1.4,
      "feature-swap": 1.3,
      "feature-duplicate": 1.3,
      "feature-flip-side": 1.2,
    },
  },
  4: {
    perturbationPctRange: [5, 9],
    logicalLineRange: [10, 14],
    hiddenLineRatioRange: [0.1, 0.38],
    foundationWeight: 0,
    curvedFoundationWeight: 1,
    advancedWeight: 2,
    cylinderMultiplier: 2,
    featureCountWeights: [0, 1, 2, 3],
    mutationWeights: {
      "wrong-projection": 0.25,
      "move-line": 1.15,
      "shorten-line": 1.1,
      "visibility-flip": 2.0,
      "mirror-view": 0.7,
      "dimension-change": 0.5,
      "add-edge": 0.95,
      "delete-edge": 0.95,
      "feature-kind-swap": 1.9,
      "feature-swap": 1.8,
      "feature-duplicate": 1.8,
      "feature-flip-side": 1.6,
    },
  },
  5: {
    perturbationPctRange: [3.5, 7],
    logicalLineRange: [10, 15],
    hiddenLineRatioRange: [0.12, 0.4],
    foundationWeight: 0,
    curvedFoundationWeight: 1,
    advancedWeight: 3,
    cylinderMultiplier: 3,
    featureCountWeights: [0, 1, 2, 3],
    mutationWeights: {
      "wrong-projection": 0.1,
      "move-line": 1.2,
      "shorten-line": 1.15,
      "visibility-flip": 3.1,
      "mirror-view": 0.7,
      "dimension-change": 0.4,
      "add-edge": 0.9,
      "delete-edge": 0.9,
      "feature-kind-swap": 2.7,
      "feature-swap": 2.6,
      "feature-duplicate": 2.6,
      "feature-flip-side": 2.4,
    },
  },
};

/**
 * Recorded in `metadata.difficultyComponents` on every generated
 * question. Per-choice arrays align with `choices` and are null at the
 * correct index. `missingViewTargetMet` makes the one soft target
 * explicit: when no view of the object lands in the logical-line /
 * hidden-ratio ranges, the best-scoring view is used and the flag
 * says the target was not met, instead of silently posing as in-band.
 */
export interface TfeDifficultyComponents {
  readonly band: TfeDifficultyBand;
  readonly featureCount: number;
  readonly hasCylinderFeature: boolean;
  readonly perturbationBandPct: readonly [number, number];
  readonly mutationKinds: readonly (TfeDistractorMutation | null)[];
  readonly mutationPerturbationPcts: readonly (number | null)[];
  readonly logicalLineCount: number;
  readonly logicalVisibleLines: number;
  readonly logicalHiddenLines: number;
  readonly atomicLineCount: number;
  readonly hiddenLineRatio: number;
  readonly logicalLineRange: readonly [number, number];
  readonly hiddenLineRatioRange: readonly [number, number];
  readonly lineCountDiffs: readonly (number | null)[];
  readonly missingView: TfeViewName;
  readonly missingViewTargetMet: boolean;
  /** Atomic hidden (dashed) lines across the two given views. */
  readonly givenHiddenLineCount: number;
  /** Band-1 deterministic redraws spent seeking a dashed given view. */
  readonly givenHiddenRetryCount: number;
  readonly dimensionDistractorCount: number;
  readonly sizeFrequencyMax: number;
  readonly lineCountFrequencyMax: number;
}

// ---------------------------------------------------------------------------
// Logical line counting
// ---------------------------------------------------------------------------

export interface TfeViewLineMetrics {
  readonly atomicVisible: number;
  readonly atomicHidden: number;
  readonly atomicTotal: number;
  readonly logicalVisible: number;
  readonly logicalHidden: number;
  readonly logicalTotal: number;
  /** Hidden share of logical lines, in [0, 1]. */
  readonly hiddenLineRatio: number;
}

interface TaggedSegment extends Segment2 {
  readonly status: "visible" | "hidden";
}

const MERGE_TOLERANCE = 0.02;

const isAxisAligned = ({ a, b }: Segment2): boolean =>
  Math.abs(a[0] - b[0]) <= MERGE_TOLERANCE || Math.abs(a[1] - b[1]) <= MERGE_TOLERANCE;

const segmentDirection = ({ a, b }: Segment2): readonly [number, number] => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy) || 1;
  return [dx / length, dy / length];
};

/**
 * Whether two atomic segments belong to one logical line:
 * - collinear segments whose intervals overlap or touch (a straight
 *   edge split at junctions, or a solid-wins overlap of visible over
 *   hidden — overlapping collinear segments merge regardless of status,
 *   end-to-end touching segments merge only within one status, since a
 *   solid-to-dashed transition is itself a feature);
 * - diagonal segments sharing an endpoint with a small direction
 *   change (chords of one circle/arc chain merge into one curve; a
 *   gable roof's two slopes meet at a large angle and stay separate).
 */
const sameLogicalLine = (first: TaggedSegment, second: TaggedSegment): boolean => {
  const [fx, fy] = segmentDirection(first);
  const [sx, sy] = segmentDirection(second);
  const cross = fx * sy - fy * sx;
  const dot = fx * sx + fy * sy;
  if (Math.abs(cross) <= 0.02) {
    // Collinear directions: check offset from the first segment's line.
    const offset = Math.abs(
      (second.a[0] - first.a[0]) * -fy + (second.a[1] - first.a[1]) * fx,
    );
    if (offset > MERGE_TOLERANCE) return false;
    const project = (point: readonly [number, number]): number =>
      (point[0] - first.a[0]) * fx + (point[1] - first.a[1]) * fy;
    const firstLength = Math.hypot(first.b[0] - first.a[0], first.b[1] - first.a[1]);
    const secondStart = project(second.a);
    const secondEnd = project(second.b);
    const overlap = Math.min(firstLength, Math.max(secondStart, secondEnd))
      - Math.max(0, Math.min(secondStart, secondEnd));
    if (overlap > MERGE_TOLERANCE) return true;
    return overlap >= -MERGE_TOLERANCE && first.status === second.status;
  }
  if (isAxisAligned(first) || isAxisAligned(second)) return false;
  if (Math.abs(dot) < Math.cos((50 * Math.PI) / 180)) return false;
  const sharesEndpoint = [first.a, first.b].some((point) =>
    [second.a, second.b].some((other) =>
      Math.hypot(point[0] - other[0], point[1] - other[1]) <= MERGE_TOLERANCE));
  return sharesEndpoint;
};

/**
 * Line metrics for one orthographic view. Logical counts merge atomic
 * segments per `sameLogicalLine` (union-find); a merged component counts
 * as visible if any part is visible. These are the comparable
 * difficulty measures: a through-hole circle contributes one logical
 * line, not 32 atomic chords.
 */
export const tfeViewLineMetrics = (
  view: Pick<OrthographicView, "visible" | "hidden">,
): TfeViewLineMetrics => {
  const segments: TaggedSegment[] = [
    ...view.visible.map((segment) => ({ ...segment, status: "visible" as const })),
    ...view.hidden.map((segment) => ({ ...segment, status: "hidden" as const })),
  ];
  const parent = segments.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const boxes = segments.map(({ a, b }) => ({
    minX: Math.min(a[0], b[0]) - MERGE_TOLERANCE,
    maxX: Math.max(a[0], b[0]) + MERGE_TOLERANCE,
    minY: Math.min(a[1], b[1]) - MERGE_TOLERANCE,
    maxY: Math.max(a[1], b[1]) + MERGE_TOLERANCE,
  }));
  for (let first = 0; first < segments.length; first += 1) {
    for (let second = first + 1; second < segments.length; second += 1) {
      // Merging requires overlapping/touching intervals or a shared
      // endpoint, so separated bounding boxes cannot merge.
      const boxA = boxes[first]!;
      const boxB = boxes[second]!;
      if (boxA.maxX < boxB.minX || boxB.maxX < boxA.minX
        || boxA.maxY < boxB.minY || boxB.maxY < boxA.minY) continue;
      if (!sameLogicalLine(segments[first]!, segments[second]!)) continue;
      const rootFirst = find(first);
      const rootSecond = find(second);
      if (rootFirst !== rootSecond) parent[rootSecond] = rootFirst;
    }
  }
  const components = new Map<number, { visible: boolean }>();
  segments.forEach((segment, index) => {
    const root = find(index);
    const component = components.get(root) ?? { visible: false };
    if (segment.status === "visible") component.visible = true;
    components.set(root, component);
  });
  const logicalVisible = [...components.values()].filter(({ visible }) => visible).length;
  const logicalTotal = components.size;
  const logicalHidden = logicalTotal - logicalVisible;
  return {
    atomicVisible: view.visible.length,
    atomicHidden: view.hidden.length,
    atomicTotal: view.visible.length + view.hidden.length,
    logicalVisible,
    logicalHidden,
    logicalTotal,
    hiddenLineRatio: logicalTotal === 0 ? 0 : logicalHidden / logicalTotal,
  };
};
