import { createRandomSource, EPS, type RandomSource, type Segment2, type Vec2 } from "@manipat/core";
import {
  canonicalizeOrthographicView,
  type OrthographicView,
} from "@manipat/geometry";
import {
  TFE_DIFFICULTY_SPECS,
  tfeViewLineMetrics,
  type TfeDifficultyBand,
} from "./difficulty.js";
import {
  detectTfeFeatureGroups,
  type TfeFeatureGroup,
} from "./features.js";
import { analyzeTfeChoice } from "./solver.js";
import type {
  TfeDistractorMutation,
  TfePresentedView,
  TfeViewName,
} from "./types.js";

export interface TfeDistractor {
  readonly view: OrthographicView;
  readonly mutation: TfeDistractorMutation;
  /**
   * Drawn perturbation magnitude in percent (band range, difficulty.ts)
   * for move-line / shorten-line / dimension-change / add-edge; null
   * for mirror-view / visibility-flip / delete-edge / wrong-projection
   * and the semantic feature mutations, which perturb no continuous
   * parameter.
   */
  readonly perturbationPct: number | null;
  /** Logical line-count difference from the correct view (-1, 0 or +1). */
  readonly lineCountDiff: number;
}

/** Presented context a distractor must be provably inconsistent with. */
export interface TfeDistractorContext {
  readonly givenViews: readonly TfePresentedView[];
  readonly missingView: TfeViewName;
}

export interface TfeDistractorOptions {
  /** Difficulty band controlling mutation weights/magnitudes; default 3. */
  readonly difficulty?: TfeDifficultyBand;
  /** Seeded randomness; defaults to a fingerprint seed. */
  readonly random?: RandomSource;
}

/**
 * Admission accounting for one distractor generation: how many candidates
 * were examined, how many the solver proved inconsistent (admitted pool),
 * and how many were rejected because the solver could not refute them
 * (they might be a second defensible answer, e.g. a solid/dashed flip of
 * a curved drawing). Recorded in question metadata so the admission
 * rejection rate is measurable per question and in aggregate.
 */
export interface TfeDistractorAdmissionStats {
  readonly candidatesExamined: number;
  readonly candidatesAdmitted: number;
  readonly candidatesRejectedConsistent: number;
}

export interface TfeDistractorResult {
  readonly distractors: readonly TfeDistractor[];
  readonly admission: TfeDistractorAdmissionStats;
}

interface TaggedSegment extends Segment2 {
  readonly status: "visible" | "hidden";
}

export interface TfeDistractorCandidate {
  readonly view: OrthographicView;
  readonly mutation: TfeDistractorMutation;
  readonly perturbationPct: number | null;
}

const TOL = 0.02;

const midpoint = ({ a, b }: Segment2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const segmentLength = ({ a, b }: Segment2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const isAxisAligned = ({ a, b }: Segment2): boolean =>
  Math.abs(a[0] - b[0]) <= TOL || Math.abs(a[1] - b[1]) <= TOL;
const isVertical = ({ a, b }: Segment2): boolean => Math.abs(a[0] - b[0]) <= TOL;
const samePoint = (a: Vec2, b: Vec2): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOL;

/** Segment lying on the view envelope (both endpoints on one bound line). */
const isEnvelopeSegment = (segment: Segment2, view: OrthographicView): boolean => {
  const { min, max } = view.bounds;
  const onLine = (value: number, bound: number): boolean => Math.abs(value - bound) <= TOL;
  return (onLine(segment.a[0], min[0]) && onLine(segment.b[0], min[0]))
    || (onLine(segment.a[0], max[0]) && onLine(segment.b[0], max[0]))
    || (onLine(segment.a[1], min[1]) && onLine(segment.b[1], min[1]))
    || (onLine(segment.a[1], max[1]) && onLine(segment.b[1], max[1]));
};

/**
 * Interior feature segments eligible for line surgery (move / shorten /
 * delete / copy for add), longest first: envelope lines are never
 * touched, so every such distractor keeps the correct bounding box and
 * line count within ±1 — size and line count cannot eliminate it.
 */
const interiorSegments = (
  segments: readonly TaggedSegment[],
  view: OrthographicView,
): readonly TaggedSegment[] => segments
  .filter((segment) => isAxisAligned(segment) && !isEnvelopeSegment(segment, view))
  .sort((a, b) => segmentLength(b) - segmentLength(a));

const envelopeTouchCount = (segment: Segment2, view: OrthographicView): number => {
  const span = Math.max(
    view.bounds.max[0] - view.bounds.min[0],
    view.bounds.max[1] - view.bounds.min[1],
    EPS.length,
  );
  const tolerance = span * 0.025;
  return [segment.a, segment.b].reduce((count, [x, y]) => count
    + (Math.abs(x - view.bounds.min[0]) <= tolerance ? 1 : 0)
    + (Math.abs(x - view.bounds.max[0]) <= tolerance ? 1 : 0)
    + (Math.abs(y - view.bounds.min[1]) <= tolerance ? 1 : 0)
    + (Math.abs(y - view.bounds.max[1]) <= tolerance ? 1 : 0), 0);
};

/** Feature segments ranked most-interior first (for visibility flips). */
const rankedFeatureSegments = (
  segments: readonly TaggedSegment[],
  view: OrthographicView,
): readonly TaggedSegment[] => {
  const center: Vec2 = [
    (view.bounds.min[0] + view.bounds.max[0]) / 2,
    (view.bounds.min[1] + view.bounds.max[1]) / 2,
  ];
  return [...segments].sort((a, b) => {
    const score = (segment: TaggedSegment): number => {
      const [x, y] = midpoint(segment);
      return envelopeTouchCount(segment, view) * 100 + Math.hypot(x - center[0], y - center[1]);
    };
    return score(a) - score(b);
  });
};

const mapSegment = (
  segment: Segment2,
  mapper: (point: Vec2) => Vec2,
): Segment2 => ({ a: mapper(segment.a), b: mapper(segment.b) });

/**
 * Generate complete, coherent alternative orthographic drawings, admitting
 * only distractors the independent solver proves inconsistent with the
 * given views (batch 2 distractor admission), and selecting a set that
 * cannot be cracked by majority size or majority line count (batch 5).
 *
 * All twelve mutation kinds are constructed (audit §6.2; semantic
 * feature mutations added in re-audit leftover 2):
 * - mirror-view: whole drawing mirrored (feature on the wrong side);
 * - visibility-flip: one interior line, or one whole feature group
 *   (circle chain / wall pair), solid<->dashed;
 * - dimension-change: whole drawing rescaled (both axes, or one axis);
 * - move-line: one interior feature line displaced sideways, connected
 *   perpendicular lines extended/shortened so the drawing stays coherent;
 * - shorten-line: one interior line stops short of its junction;
 * - add-edge: an extra interior feature line parallel to a real one;
 * - delete-edge: one interior feature line omitted;
 * - wrong-projection: another projection's drawing (a given view, or
 *   the transposed correct view) presented at the correct size;
 * - feature-kind-swap: a hole drawn as a boss or a boss as a hole
 *   (feature group's solid/dashed status inverted as a unit);
 * - feature-swap: two features exchange positions (the diagonal
 *   hole/boss pair swapped left-right / front-back);
 * - feature-duplicate: one feature redrawn in another feature's kind
 *   (two bosses and no hole, or two holes and no boss);
 * - feature-flip-side: a feature reflected to the opposite side of
 *   the drawing (boss above the plate instead of below, or vice versa).
 *
 * Magnitude ladder: move/shorten/dimension/add magnitudes are drawn
 * from the band's perturbation range (difficulty.ts), and mutation
 * selection weights shift from gross errors at band 1 to subtle
 * flip/move/shorten errors at band 5.
 *
 * Majority-crack elimination: the selected set must satisfy, for width,
 * height and total line count, that no value occurs exactly 3 times
 * among the 4 choices. A single dimension-change distractor (the old
 * pattern: correct + mirror + flip share a size, dimension differs, so
 * "pick the majority size" eliminates it and identifies the correct
 * size) is therefore impossible: dimension distractors come in pairs
 * with distinct sizes, or not at all; add-edge and delete-edge likewise
 * pair up so line counts are {n, n, n+1, n-1} or all equal. Every
 * distractor's line count is within ±1 of the correct view.
 *
 * Admission matters because some candidates are not actually wrong: a
 * mirror of a sufficiently symmetric view, or a dashed/solid flip in a
 * drawing with diagonal or curved edges (wedge slope, cylinder circle,
 * rounded-edge arc — where the solver's exact orthogonal-solid check
 * does not apply and correspondence ignores line status), can be
 * consistent with the given views as far as the solver can prove. Such
 * candidates are rejected by admission, never emitted. If the pool
 * cannot supply three refuted distractors satisfying the constraints,
 * this throws and the seed is rejected by the generator, rather than
 * emitting a question whose uniqueness or difficulty is unproven.
 */
export const generateTfeDistractorsWithStats = (
  correct: OrthographicView,
  context: TfeDistractorContext,
  options: TfeDistractorOptions = {},
): TfeDistractorResult => {
  const spec = TFE_DIFFICULTY_SPECS[options.difficulty ?? 3];
  const random = options.random
    ?? createRandomSource(`tfe-distractors:${correct.fingerprint}`);
  const candidates = tfeDistractorCandidates(correct, context, {
    difficulty: options.difficulty ?? 3,
    random,
  });
  return admitAndSelectTfeDistractors(
    correct, context, candidates, spec, random, options.difficulty ?? 3,
  );
};

const segmentKeys = (view: OrthographicView): Set<string> => {
  const key = (kind: string, { a, b }: Segment2): string => {
    const first = `${a[0].toFixed(4)},${a[1].toFixed(4)}`;
    const second = `${b[0].toFixed(4)},${b[1].toFixed(4)}`;
    return `${kind}:${first < second ? `${first}|${second}` : `${second}|${first}`}`;
  };
  return new Set([
    ...view.visible.map((segment) => key("v", segment)),
    ...view.hidden.map((segment) => key("h", segment)),
  ]);
};

const segmentKeyDifference = (first: OrthographicView, second: OrthographicView): number => {
  const a = segmentKeys(first);
  const b = segmentKeys(second);
  let difference = 0;
  for (const key of a) if (!b.has(key)) difference += 1;
  for (const key of b) if (!a.has(key)) difference += 1;
  return difference;
};

/**
 * Builds the (unfiltered) mutation candidate pool for a correct view.
 * Exported for oracle tests: admission (solver refutation) and the
 * majority-crack selection constraints are applied by
 * `generateTfeDistractorsWithStats`, not here.
 */
export const tfeDistractorCandidates = (
  correct: OrthographicView,
  context: TfeDistractorContext,
  options: TfeDistractorOptions = {},
): readonly TfeDistractorCandidate[] => {
  const spec = TFE_DIFFICULTY_SPECS[options.difficulty ?? 3];
  const random = options.random
    ?? createRandomSource(`tfe-distractors:${correct.fingerprint}`);
  const segments: TaggedSegment[] = [
    ...correct.visible.map((segment) => ({ ...segment, status: "visible" as const })),
    ...correct.hidden.map((segment) => ({ ...segment, status: "hidden" as const })),
  ];
  if (correct.visible.length === 0) throw new Error("TFE view has no visible line to mutate");

  const center: Vec2 = [
    (correct.bounds.min[0] + correct.bounds.max[0]) / 2,
    (correct.bounds.min[1] + correct.bounds.max[1]) / 2,
  ];
  const spanX = correct.bounds.max[0] - correct.bounds.min[0];
  const spanY = correct.bounds.max[1] - correct.bounds.min[1];
  const [perturbationMin, perturbationMax] = spec.perturbationPctRange;
  const drawPerturbation = (): { fraction: number; pct: number } => {
    const pct = random.float(perturbationMin, perturbationMax);
    return { fraction: pct / 100, pct };
  };

  const candidates: TfeDistractorCandidate[] = [];
  const correctLogicalLines = tfeViewLineMetrics(correct).logicalTotal;
  const fingerprints = new Set([correct.fingerprint]);
  const add = (
    mutation: TfeDistractorMutation,
    candidateSegments: readonly TaggedSegment[],
    perturbationPct: number | null,
    knownLineCountDiff?: number,
  ): void => {
    const view = canonicalizeOrthographicView(
      correct.frame,
      candidateSegments.filter(({ status }) => status === "visible"),
      candidateSegments.filter(({ status }) => status === "hidden"),
    );
    // Line counts are logical, not atomic: canonicalization splits
    // segments at intersections, but a student sees one line crossing
    // another as one line, and collinear pieces merge back into one
    // logical line (tfeViewLineMetrics). Every emitted distractor's
    // logical line count is within ±1 of the correct view, so line
    // count alone cannot eliminate it. Likewise a candidate differing
    // from the correct drawing in fewer than two segment keys is too
    // subtle to present (validator separation floor).
    const lineCountDiff = knownLineCountDiff
      ?? tfeViewLineMetrics(view).logicalTotal - correctLogicalLines;
    if (Math.abs(lineCountDiff) > 1) return;
    if (segmentKeyDifference(correct, view) < 2) return;
    if (fingerprints.has(view.fingerprint)) return;
    fingerprints.add(view.fingerprint);
    candidates.push({ view, mutation, perturbationPct });
  };
  const transformWholeView = (
    mutation: TfeDistractorMutation,
    mapper: (point: Vec2) => Vec2,
    perturbationPct: number | null,
  ): void => add(
    mutation,
    segments.map((segment) => ({ ...mapSegment(segment, mapper), status: segment.status })),
    perturbationPct,
    // Whole-drawing transforms preserve logical line count, except
    // wrong-projection transposition which can merge/split collinear
    // runs; that one is measured.
    mutation === "wrong-projection" ? undefined : 0,
  );

  // Feature groups (circle / wall pair / rectangle) for the semantic
  // mutations and group visibility flips below.
  const featureGroups = detectTfeFeatureGroups(segments, correct.bounds);
  const flipStatus = (status: TaggedSegment["status"]): TaggedSegment["status"] =>
    status === "visible" ? "hidden" : "visible";
  const withGroupTransformed = (
    group: TfeFeatureGroup,
    mapper: (segment: TaggedSegment) => TaggedSegment,
  ): readonly TaggedSegment[] => {
    const members = new Set(group.segmentIndices);
    return segments.map((segment, index) =>
      members.has(index) ? mapper(segment) : segment);
  };

  // --- mirror-view -------------------------------------------------------
  transformWholeView("mirror-view", ([x, y]) => [2 * center[0] - x, y], null);
  transformWholeView("mirror-view", ([x, y]) => [x, 2 * center[1] - y], null);
  transformWholeView(
    "mirror-view",
    ([x, y]) => [2 * center[0] - x, 2 * center[1] - y],
    null,
  );

  // --- visibility-flip ---------------------------------------------------
  // Single interior line flips (decided by the orthogonal-solid SAT in
  // axis-aligned drawings), plus feature-group flips the solver's
  // feature-status check can decide in curved drawings: one wall of a
  // pair flipped against its mate, a quarter of a circle chain
  // flipped, or a whole rectangle (pocket) flipped. Whole circle/pair
  // flips are labelled feature-kind-swap below, not visibility-flip.
  const hasDiagonalSegment = [...context.givenViews.map(({ view }) => view), correct]
    .some((view) => [...view.visible, ...view.hidden].some((segment) =>
      Math.abs(segment.a[0] - segment.b[0]) > 1e-9
      && Math.abs(segment.a[1] - segment.b[1]) > 1e-9));
  {
    for (const group of featureGroups) {
      if (group.kind === "rectangle") {
        add(
          "visibility-flip",
          withGroupTransformed(group, (segment) => ({
            ...segment,
            status: flipStatus(segment.status),
          })),
          null,
        );
      } else if (group.kind === "pair") {
        const wall = group.segmentIndices
          .map((index) => segments[index]!)
          .sort((a, b) => segmentLength(b) - segmentLength(a))[0]!;
        add(
          "visibility-flip",
          segments.map((segment) => segment === wall
            ? { ...segment, status: flipStatus(segment.status) }
            : segment),
          null,
        );
      } else {
        const byAngle = [...group.segmentIndices].sort((first, second) => {
          const angle = (index: number): number => {
            const [x, y] = midpoint(segments[index]!);
            return Math.atan2(y - group.center[1], x - group.center[0]);
          };
          return angle(first) - angle(second);
        });
        const quarter = new Set(byAngle.slice(0, Math.max(2, Math.floor(byAngle.length / 4))));
        add(
          "visibility-flip",
          segments.map((segment, index) => quarter.has(index)
            ? { ...segment, status: flipStatus(segment.status) }
            : segment),
          null,
        );
      }
    }
    const ranked = rankedFeatureSegments(segments, correct);
    for (const target of ranked.slice(0, hasDiagonalSegment ? 2 : 4)) {
      add(
        "visibility-flip",
        segments.map((segment) => segment === target
          ? { ...segment, status: flipStatus(segment.status) }
          : segment),
        null,
      );
    }
  }

  // --- semantic feature mutations ----------------------------------------
  // Whole feature groups transformed as units (features.ts). Admission
  // still requires a solver refutation with a named reason: kind-swap
  // and duplicate-by-status are decided by feature-status, position
  // swap / flip-side / duplicate-by-shape by segment correspondence
  // and given-completeness.
  {
    const insideBounds = (group: TfeFeatureGroup, delta: Vec2): boolean =>
      group.bbox.min[0] + delta[0] >= correct.bounds.min[0] - TOL
      && group.bbox.max[0] + delta[0] <= correct.bounds.max[0] + TOL
      && group.bbox.min[1] + delta[1] >= correct.bounds.min[1] - TOL
      && group.bbox.max[1] + delta[1] <= correct.bounds.max[1] + TOL;

    // feature-kind-swap: hole <-> boss (group status inverted).
    for (const group of featureGroups) {
      if (group.kind === "rectangle") continue;
      add(
        "feature-kind-swap",
        withGroupTransformed(group, (segment) => ({
          ...segment,
          status: flipStatus(segment.status),
        })),
        null,
      );
    }

    const bboxOverlapRatio = (
      first: TfeFeatureGroup["bbox"],
      second: TfeFeatureGroup["bbox"],
    ): number => {
      const overlapX = Math.min(first.max[0], second.max[0])
        - Math.max(first.min[0], second.min[0]);
      const overlapY = Math.min(first.max[1], second.max[1])
        - Math.max(first.min[1], second.min[1]);
      if (overlapX <= 0 || overlapY <= 0) return 0;
      const area = (box: TfeFeatureGroup["bbox"]): number =>
        (box.max[0] - box.min[0]) * (box.max[1] - box.min[1]);
      return (overlapX * overlapY) / Math.min(area(first), area(second));
    };
    const sizeRatioOk = (first: TfeFeatureGroup, second: TfeFeatureGroup): boolean => {
      const ratio = (a: number, b: number): boolean => a / b >= 0.4 && a / b <= 2.5;
      return ratio(
        first.bbox.max[0] - first.bbox.min[0],
        second.bbox.max[0] - second.bbox.min[0],
      ) && ratio(
        first.bbox.max[1] - first.bbox.min[1],
        second.bbox.max[1] - second.bbox.min[1],
      );
    };

    // feature-flip-side: reflect the group across the drawing's
    // horizontal centreline (boss below the plate -> above it).
    // Groups touching the envelope are partial features (a step whose
    // sides are body lines) and reflect into fragments, so they are
    // skipped, as are reflections landing on another feature.
    for (const group of featureGroups) {
      if (Math.abs(group.center[1] - center[1]) < spanY * 0.08) continue;
      if (group.kind === "rectangle"
        && (group.bbox.min[1] <= correct.bounds.min[1] + 1
          || group.bbox.max[1] >= correct.bounds.max[1] - 1)) continue;
      const reflected: TfeFeatureGroup["bbox"] = {
        min: [group.bbox.min[0], 2 * center[1] - group.bbox.max[1]],
        max: [group.bbox.max[0], 2 * center[1] - group.bbox.min[1]],
      };
      if (featureGroups.some((other) => other !== group
        && bboxOverlapRatio(reflected, other.bbox) > 0.35)) continue;
      add(
        "feature-flip-side",
        withGroupTransformed(group, (segment) => ({
          ...segment,
          a: [segment.a[0], 2 * center[1] - segment.a[1]] as Vec2,
          b: [segment.b[0], 2 * center[1] - segment.b[1]] as Vec2,
        })),
        null,
      );
    }

    // feature-flip-side (horizontal variant): reflect across the
    // vertical centreline (feature on the wrong left/right side).
    for (const group of featureGroups) {
      if (Math.abs(group.center[0] - center[0]) < spanX * 0.08) continue;
      const reflected: TfeFeatureGroup["bbox"] = {
        min: [2 * center[0] - group.bbox.max[0], group.bbox.min[1]],
        max: [2 * center[0] - group.bbox.min[0], group.bbox.max[1]],
      };
      if (featureGroups.some((other) => other !== group
        && bboxOverlapRatio(reflected, other.bbox) > 0.35)) continue;
      add(
        "feature-flip-side",
        withGroupTransformed(group, (segment) => ({
          ...segment,
          a: [2 * center[0] - segment.a[0], segment.a[1]] as Vec2,
          b: [2 * center[0] - segment.b[0], segment.b[1]] as Vec2,
        })),
        null,
      );
    }

    // feature-duplicate (additive variant): a second copy of the
    // feature mirrored to the opposite side — two bosses / two holes
    // where the object has one. Logical line count rises by one
    // group, within the ±1 contract.
    for (const group of featureGroups) {
      if (group.kind === "rectangle") continue;
      const delta: Vec2 = [2 * (center[0] - group.center[0]), 0];
      if (Math.abs(delta[0]) < 12) continue;
      if (!insideBounds(group, delta)) continue;
      const copiedBox: TfeFeatureGroup["bbox"] = {
        min: [group.bbox.min[0] + delta[0], group.bbox.min[1]],
        max: [group.bbox.max[0] + delta[0], group.bbox.max[1]],
      };
      if (featureGroups.some((other) =>
        bboxOverlapRatio(copiedBox, other.bbox) > 0.2)) continue;
      add(
        "feature-duplicate",
        [
          ...segments,
          ...group.segmentIndices.map((index) => {
            const segment = segments[index]!;
            return {
              ...segment,
              a: [segment.a[0] + delta[0], segment.a[1]] as Vec2,
              b: [segment.b[0] + delta[0], segment.b[1]] as Vec2,
            };
          }),
        ],
        null,
      );
    }

    // feature-kind-swap (extent variant, wall pairs): hole walls
    // redrawn as boss walls protruding past the face, or boss walls
    // extended as through-hole walls — status inverted and span
    // extended with a cap, so correspondence also refutes it when
    // feature-status evidence is ambiguous.
    for (const group of featureGroups) {
      if (group.kind !== "pair" || group.span === undefined) continue;
      const vertical = group.orientation === "vertical";
      const spanLength = group.span[1] - group.span[0];
      const extension = spanLength * 0.4;
      const boundMax = vertical ? correct.bounds.max[1] : correct.bounds.max[0];
      const boundMin = vertical ? correct.bounds.min[1] : correct.bounds.min[0];
      const extendHigh = group.span[1] + extension <= boundMax + TOL;
      const extendLow = group.span[0] - extension >= boundMin - TOL;
      if (!extendHigh && !extendLow) continue;
      const direction = extendHigh ? 1 : -1;
      const members = new Set(group.segmentIndices);
      const transformed = segments.map((segment, index) => {
        if (!members.has(index)) return segment;
        const flipped = { ...segment, status: flipStatus(segment.status) };
        const extendPoint = (point: Vec2): Vec2 => {
          const coordinate = vertical ? point[1] : point[0];
          const atEnd = direction === 1
            ? Math.abs(coordinate - group.span![1]) <= 0.75
            : Math.abs(coordinate - group.span![0]) <= 0.75;
          if (!atEnd) return point;
          return vertical
            ? [point[0], point[1] + direction * extension] as Vec2
            : [point[0] + direction * extension, point[1]] as Vec2;
        };
        return { ...flipped, a: extendPoint(segment.a), b: extendPoint(segment.b) };
      });
      const capCoordinate = direction === 1
        ? group.span[1] + extension
        : group.span[0] - extension;
      const cap: TaggedSegment = vertical
        ? {
          a: [group.bbox.min[0], capCoordinate],
          b: [group.bbox.max[0], capCoordinate],
          status: flipStatus(group.status === "hidden" ? "hidden" : "visible"),
        }
        : {
          a: [capCoordinate, group.bbox.min[1]],
          b: [capCoordinate, group.bbox.max[1]],
          status: flipStatus(group.status === "hidden" ? "hidden" : "visible"),
        };
      add("feature-kind-swap", [...transformed, cap], null);
    }

    // feature-swap + feature-duplicate over group pairs.
    for (let first = 0; first < featureGroups.length; first += 1) {
      for (let second = first + 1; second < featureGroups.length; second += 1) {
        const groupA = featureGroups[first]!;
        const groupB = featureGroups[second]!;
        const deltaA: Vec2 = [
          groupB.center[0] - groupA.center[0],
          groupB.center[1] - groupA.center[1],
        ];
        const deltaB: Vec2 = [-deltaA[0], -deltaA[1]];
        if (Math.hypot(deltaA[0], deltaA[1]) < 8) continue;
        if (insideBounds(groupA, deltaA) && insideBounds(groupB, deltaB)) {
          const membersA = new Set(groupA.segmentIndices);
          const membersB = new Set(groupB.segmentIndices);
          add(
            "feature-swap",
            segments.map((segment, index) => {
              const delta = membersA.has(index) ? deltaA
                : membersB.has(index) ? deltaB : null;
              return delta === null ? segment : {
                ...segment,
                a: [segment.a[0] + delta[0], segment.a[1] + delta[1]] as Vec2,
                b: [segment.b[0] + delta[0], segment.b[1] + delta[1]] as Vec2,
              };
            }),
            null,
          );
        }
        // Duplicate: redraw B in A's kind (shape + status copied to
        // B's centre, B's own lines removed) and vice versa. Same-kind
        // groups with equal status would reproduce the drawing and are
        // filtered by fingerprint/separation in add().
        for (const [source, target] of [[groupA, groupB], [groupB, groupA]] as const) {
          // Copying a feature onto a much larger/smaller feature
          // leaves stray fragments, not a coherent doubled feature.
          if (!sizeRatioOk(source, target)) continue;
          const delta: Vec2 = [
            target.center[0] - source.center[0],
            target.center[1] - source.center[1],
          ];
          if (!insideBounds(source, delta)) continue;
          const targetMembers = new Set(target.segmentIndices);
          const copied = source.segmentIndices.map((index) => {
            const segment = segments[index]!;
            return {
              ...segment,
              a: [segment.a[0] + delta[0], segment.a[1] + delta[1]] as Vec2,
              b: [segment.b[0] + delta[0], segment.b[1] + delta[1]] as Vec2,
            };
          });
          add(
            "feature-duplicate",
            [
              ...segments.filter((_, index) => !targetMembers.has(index)),
              ...copied,
            ],
            null,
          );
        }
      }
    }
  }

  // --- dimension-change --------------------------------------------------
  // Pairs with distinct sizes (both-axis shrinks, width shrink/grow,
  // height shrink/grow) so selection can satisfy the no-majority-size
  // constraint; a lone dimension distractor is never selected.
  const dimensionCandidates: Array<{
    readonly scaleX: number;
    readonly scaleY: number;
    readonly pct: number;
  }> = [];
  for (let index = 0; index < 2; index += 1) {
    const { fraction, pct } = drawPerturbation();
    dimensionCandidates.push({ scaleX: 1 - fraction, scaleY: 1 - fraction, pct });
  }
  {
    const shrink = drawPerturbation();
    const grow = drawPerturbation();
    dimensionCandidates.push(
      { scaleX: 1 - shrink.fraction, scaleY: 1, pct: shrink.pct },
      { scaleX: 1 + grow.fraction, scaleY: 1, pct: grow.pct },
    );
  }
  {
    const shrink = drawPerturbation();
    const grow = drawPerturbation();
    dimensionCandidates.push(
      { scaleX: 1, scaleY: 1 - shrink.fraction, pct: shrink.pct },
      { scaleX: 1, scaleY: 1 + grow.fraction, pct: grow.pct },
    );
  }
  for (const { scaleX, scaleY, pct } of dimensionCandidates) {
    transformWholeView(
      "dimension-change",
      ([x, y]) => [
        center[0] + (x - center[0]) * scaleX,
        center[1] + (y - center[1]) * scaleY,
      ],
      pct,
    );
  }

  // --- interior line surgery ---------------------------------------------
  const interior = interiorSegments(segments, correct);
  const parallelCoordinates = (vertical: boolean): readonly number[] => [
    ...new Set(segments
      .filter((segment) => isAxisAligned(segment) && isVertical(segment) === vertical)
      .map((segment) => vertical ? segment.a[0] : segment.a[1])),
  ];

  // move-line: displace one interior feature line perpendicular to
  // itself; perpendicular segments joined at its endpoints follow, and
  // collinear continuations move with it, keeping the drawing coherent.
  for (const target of interior.slice(0, 6)) {
    const vertical = isVertical(target);
    const span = vertical ? spanX : spanY;
    const coordinate = vertical ? target.a[0] : target.a[1];
    const boundMin = vertical ? correct.bounds.min[0] : correct.bounds.min[1];
    const boundMax = vertical ? correct.bounds.max[0] : correct.bounds.max[1];
    for (const direction of [1, -1] as const) {
      const { fraction, pct } = drawPerturbation();
      const delta = direction * span * fraction;
      const moved = coordinate + delta;
      if (moved <= boundMin + TOL || moved >= boundMax - TOL) continue;
      // Landing on another feature line would merge two lines into one
      // (line count -1 and a different error); skip those placements.
      if (parallelCoordinates(vertical).some((other) =>
        Math.abs(other - coordinate) > TOL && Math.abs(other - moved) <= 1)) continue;
      const shift: Vec2 = vertical ? [delta, 0] : [0, delta];
      add(
        "move-line",
        segments.map((segment) => {
          if (segment === target) {
            return {
              ...segment,
              a: [segment.a[0] + shift[0], segment.a[1] + shift[1]] as Vec2,
              b: [segment.b[0] + shift[0], segment.b[1] + shift[1]] as Vec2,
            };
          }
          if (!isAxisAligned(segment)) return segment;
          if (isVertical(segment) === vertical) {
            // Collinear continuation of the moved line moves with it.
            const segmentCoordinate = vertical ? segment.a[0] : segment.a[1];
            if (Math.abs(segmentCoordinate - coordinate) > TOL) return segment;
            const touches = [segment.a, segment.b].some((point) =>
              samePoint(point, target.a) || samePoint(point, target.b));
            if (!touches) return segment;
            return {
              ...segment,
              a: [segment.a[0] + shift[0], segment.a[1] + shift[1]] as Vec2,
              b: [segment.b[0] + shift[0], segment.b[1] + shift[1]] as Vec2,
            };
          }
          // Perpendicular segment joined at a moved endpoint follows it.
          const moveEndpoint = (point: Vec2): Vec2 =>
            samePoint(point, target.a) || samePoint(point, target.b)
              ? [point[0] + shift[0], point[1] + shift[1]]
              : point;
          return { ...segment, a: moveEndpoint(segment.a), b: moveEndpoint(segment.b) };
        }),
        pct,
      );
      break; // one direction per target line is enough pool depth
    }
  }

  // shorten-line: one interior line stops short of its junction.
  for (const target of interior.slice(0, 4)) {
    const { fraction, pct } = drawPerturbation();
    const shortenFraction = Math.min(0.45, Math.max(0.08, fraction * 2.2));
    const length = segmentLength(target);
    if (length <= EPS.length) continue;
    // Shorten from the end that joins another segment, if any.
    const joinsAt = (point: Vec2): boolean => segments.some((segment) =>
      segment !== target
      && (samePoint(segment.a, point) || samePoint(segment.b, point)));
    const fromB = joinsAt(target.b) || !joinsAt(target.a);
    const shortened: TaggedSegment = fromB
      ? {
        ...target,
        b: [
          target.b[0] - (target.b[0] - target.a[0]) * shortenFraction,
          target.b[1] - (target.b[1] - target.a[1]) * shortenFraction,
        ],
      }
      : {
        ...target,
        a: [
          target.a[0] + (target.b[0] - target.a[0]) * shortenFraction,
          target.a[1] + (target.b[1] - target.a[1]) * shortenFraction,
        ],
      };
    add(
      "shorten-line",
      segments.map((segment) => segment === target ? shortened : segment),
      pct,
    );
  }

  // add-edge: extra interior line parallel to a real feature line.
  for (const target of interior.slice(0, 6)) {
    const vertical = isVertical(target);
    const span = vertical ? spanX : spanY;
    const coordinate = vertical ? target.a[0] : target.a[1];
    const boundMin = vertical ? correct.bounds.min[0] : correct.bounds.min[1];
    const boundMax = vertical ? correct.bounds.max[0] : correct.bounds.max[1];
    for (const direction of [1, -1] as const) {
      const { fraction, pct } = drawPerturbation();
      const added = coordinate + direction * span * fraction;
      if (added <= boundMin + TOL || added >= boundMax - TOL) continue;
      if (parallelCoordinates(vertical).some((other) =>
        Math.abs(other - added) <= 1)) continue;
      const shift: Vec2 = vertical
        ? [added - coordinate, 0]
        : [0, added - coordinate];
      add(
        "add-edge",
        [
          ...segments,
          {
            a: [target.a[0] + shift[0], target.a[1] + shift[1]] as Vec2,
            b: [target.b[0] + shift[0], target.b[1] + shift[1]] as Vec2,
            // At the top bands the phantom line is sometimes dashed
            // (a hidden feature that is not there).
            status: (options.difficulty ?? 3) >= 4 && random.float(0, 1) < 0.4
              ? "hidden" as const
              : "visible" as const,
          },
        ],
        pct,
      );
      break;
    }
  }

  // delete-edge: one interior feature line omitted.
  for (const target of interior.slice(0, 6)) {
    add(
      "delete-edge",
      segments.filter((segment) => segment !== target),
      null,
    );
  }

  // --- wrong-projection --------------------------------------------------
  // A given view's drawing affine-mapped onto the correct bounds (right
  // size, wrong projection), and the transposed correct view (adjacent
  // projection confusion at identical size and line count).
  for (const given of context.givenViews) {
    const givenSpanX = given.view.bounds.max[0] - given.view.bounds.min[0];
    const givenSpanY = given.view.bounds.max[1] - given.view.bounds.min[1];
    if (givenSpanX <= EPS.length || givenSpanY <= EPS.length) continue;
    const mapPoint = ([x, y]: Vec2): Vec2 => [
      correct.bounds.min[0] + ((x - given.view.bounds.min[0]) / givenSpanX) * spanX,
      correct.bounds.min[1] + ((y - given.view.bounds.min[1]) / givenSpanY) * spanY,
    ];
    add(
      "wrong-projection",
      [
        ...given.view.visible.map((segment) => ({
          ...mapSegment(segment, mapPoint),
          status: "visible" as const,
        })),
        ...given.view.hidden.map((segment) => ({
          ...mapSegment(segment, mapPoint),
          status: "hidden" as const,
        })),
      ],
      null,
    );
  }
  transformWholeView(
    "wrong-projection",
    ([x, y]) => [
      correct.bounds.min[0] + ((y - correct.bounds.min[1]) / Math.max(spanY, EPS.length)) * spanX,
      correct.bounds.min[1] + ((x - correct.bounds.min[0]) / Math.max(spanX, EPS.length)) * spanY,
    ],
    null,
  );

  return candidates;
};

const SEMANTIC_MUTATIONS: ReadonlySet<TfeDistractorMutation> = new Set([
  "feature-kind-swap",
  "feature-swap",
  "feature-duplicate",
  "feature-flip-side",
]);

const admitAndSelectTfeDistractors = (
  correct: OrthographicView,
  context: TfeDistractorContext,
  candidates: readonly TfeDistractorCandidate[],
  spec: (typeof TFE_DIFFICULTY_SPECS)[TfeDifficultyBand],
  random: RandomSource,
  band: TfeDifficultyBand,
): TfeDistractorResult => {
  // --- admission + constrained selection ---------------------------------
  const correctLineCount = tfeViewLineMetrics(correct).logicalTotal;
  const lineCountOf = (view: OrthographicView): number =>
    tfeViewLineMetrics(view).logicalTotal;
  const widthOf = (view: OrthographicView): number =>
    view.bounds.max[0] - view.bounds.min[0];
  const heightOf = (view: OrthographicView): number =>
    view.bounds.max[1] - view.bounds.min[1];

  const kindRank = new Map<string, number>();
  const ordered = candidates
    .map((entry, index) => {
      const rank = kindRank.get(entry.mutation) ?? 0;
      kindRank.set(entry.mutation, rank + 1);
      return {
        entry,
        index,
        // Rank-major ordering: the best candidate of every mutation
        // kind is examined before second candidates, so the admitted
        // pool covers all kinds (add/delete pairs included) instead of
        // filling with mirrors and dimension changes. Band mutation
        // weights order candidates within each rank.
        score: -rank * 2
          + spec.mutationWeights[entry.mutation]
          // Examine semantic/flip candidates early at the top bands so
          // the admitted pool is not filled by mirror/dimension first.
          + (band >= 3 && SEMANTIC_MUTATIONS.has(entry.mutation) ? 1.2 : 0)
          + (band >= 3 && entry.mutation === "visibility-flip" ? 0.8 : 0)
          + random.float(0, 0.25),
      };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ entry }) => entry);

  const admitted: TfeDistractor[] = [];
  let examined = 0;
  let refuted = 0;
  let cursor = 0;
  const admitMore = (targetAdmitted: number, maxExamined: number): void => {
    while (cursor < ordered.length
      && admitted.length < targetAdmitted
      && examined < maxExamined) {
      const candidate = ordered[cursor]!;
      cursor += 1;
      examined += 1;
      const analysis = analyzeTfeChoice(context.givenViews, context.missingView, {
        name: context.missingView,
        view: candidate.view,
      });
      if (analysis.consistent) continue;
      refuted += 1;
      admitted.push({
        ...candidate,
        lineCountDiff: lineCountOf(candidate.view) - correctLineCount,
      });
    }
  };

  const frequencyMax = (values: readonly number[]): number => {
    const counts = new Map<string, number>();
    for (const value of values) {
      const key = value.toFixed(2);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Math.max(...counts.values());
  };

  /**
   * Best feasible distractor set: line counts within ±1, at least two
   * mutation kinds, and no width/height/line-count value occurring
   * exactly 3 times among the 4 choices (majority-crack elimination).
   */
  const selectSet = (): TfeDistractor[] | undefined => {
    let best: TfeDistractor[] | undefined;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let first = 0; first < admitted.length; first += 1) {
      for (let second = first + 1; second < admitted.length; second += 1) {
        for (let third = second + 1; third < admitted.length; third += 1) {
          const set = [admitted[first]!, admitted[second]!, admitted[third]!];
          if (set.some(({ lineCountDiff }) => Math.abs(lineCountDiff) > 1)) continue;
          const kinds = new Set(set.map(({ mutation }) => mutation));
          if (kinds.size < 2) continue;
          // Per-kind caps: at most one mirror and one wrong-projection
          // per question, so selection must use the subtler line
          // mutations (add/delete/shorten/flip) when they are admitted
          // instead of filling the set with whole-drawing transforms.
          const kindCap: Partial<Record<TfeDistractorMutation, number>> = {
            "mirror-view": 1,
            "wrong-projection": 1,
            "add-edge": 1,
            "delete-edge": 1,
            "dimension-change": 2,
            "feature-kind-swap": 1,
            "feature-swap": 1,
            "feature-duplicate": 1,
            "feature-flip-side": 1,
          };
          const counts = new Map<string, number>();
          for (const { mutation } of set) {
            counts.set(mutation, (counts.get(mutation) ?? 0) + 1);
          }
          if ([...counts].some(([mutation, count]) =>
            count > (kindCap[mutation as TfeDistractorMutation] ?? 2))) continue;
          const widths = [widthOf(correct), ...set.map(({ view }) => widthOf(view))];
          const heights = [heightOf(correct), ...set.map(({ view }) => heightOf(view))];
          const lineCounts = [
            correctLineCount,
            ...set.map(({ view }) => lineCountOf(view)),
          ];
          if (frequencyMax(widths) === 3
            || frequencyMax(heights) === 3
            || frequencyMax(lineCounts) === 3) continue;
          const kindCounts = new Map<string, number>();
          let weighted = 0;
          for (const entry of set) {
            const seen = kindCounts.get(entry.mutation) ?? 0;
            kindCounts.set(entry.mutation, seen + 1);
            // Diminishing returns per kind: two mirrors or a dimension
            // pair must beat a diverse set on merit, not by repetition.
            weighted += spec.mutationWeights[entry.mutation] * (seen === 0 ? 1 : 0.45);
          }
          // Composition contract (re-audit §4.2): at band >= 3 a set
          // containing semantic feature mutations and a visibility
          // flip beats a move/mirror/dimension set on merit, keeping
          // semantic share >= ~30% in cylinder questions and flip
          // share >= ~10% at band 5 without hard quotas that could
          // make selection infeasible.
          const semanticCount = set.filter(({ mutation }) =>
            SEMANTIC_MUTATIONS.has(mutation)).length;
          const flipCount = set.filter(({ mutation }) =>
            mutation === "visibility-flip").length;
          const compositionBonus = band >= 4
            ? semanticCount * 1.6 + flipCount * 1.3
            : band === 3
              ? semanticCount * 0.9 + flipCount * 0.7
              : 0;
          const score = weighted + kinds.size * 0.55 + compositionBonus;
          if (score > bestScore) {
            bestScore = score;
            best = set;
          }
        }
      }
    }
    return best;
  };

  // Twelve mutation kinds now compete for the admitted pool; examine
  // deeper so semantic/flip candidates are not starved by the first
  // mirror/dimension candidates (re-audit §4.2 composition skew).
  admitMore(12, 32);
  let selected = selectSet();
  if (selected === undefined) {
    admitMore(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    selected = selectSet();
  }
  if (selected === undefined) {
    throw new Error(
      "Could not generate three solver-refuted TFE distractors satisfying "
      + "line-count/size majority constraints "
      + `(examined ${examined} candidates, admitted ${admitted.length})`,
    );
  }
  return {
    distractors: selected,
    admission: {
      candidatesExamined: examined,
      candidatesAdmitted: refuted,
      candidatesRejectedConsistent: examined - refuted,
    },
  };
};

export const generateTfeDistractors = (
  correct: OrthographicView,
  context: TfeDistractorContext,
  options: TfeDistractorOptions = {},
): readonly TfeDistractor[] =>
  generateTfeDistractorsWithStats(correct, context, options).distractors;
