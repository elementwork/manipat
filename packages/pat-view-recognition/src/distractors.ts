import { EPS, type Segment2, type Vec2 } from "@manipat/core";
import {
  canonicalizeOrthographicView,
  type OrthographicView,
} from "@manipat/geometry";
import { analyzeTfeChoice } from "./solver.js";
import type {
  TfeDistractorMutation,
  TfePresentedView,
  TfeViewName,
} from "./types.js";

export interface TfeDistractor {
  readonly view: OrthographicView;
  readonly mutation: TfeDistractorMutation;
}

/** Presented context a distractor must be provably inconsistent with. */
export interface TfeDistractorContext {
  readonly givenViews: readonly TfePresentedView[];
  readonly missingView: TfeViewName;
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

const midpoint = ({ a, b }: Segment2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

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

const rankedFeatureIndices = (
  segments: readonly Segment2[],
  view: OrthographicView,
): readonly number[] => {
  const center: Vec2 = [
    (view.bounds.min[0] + view.bounds.max[0]) / 2,
    (view.bounds.min[1] + view.bounds.max[1]) / 2,
  ];
  return segments.map((segment, index) => {
    const [x, y] = midpoint(segment);
    return {
      index,
      score: envelopeTouchCount(segment, view) * 100 + Math.hypot(x - center[0], y - center[1]),
    };
  }).sort((a, b) => a.score - b.score).map(({ index }) => index);
};

const mapSegment = (
  segment: Segment2,
  mapper: (point: Vec2) => Vec2,
): Segment2 => ({ a: mapper(segment.a), b: mapper(segment.b) });

/**
 * Generate complete, coherent alternative orthographic drawings, admitting
 * only distractors the independent solver proves inconsistent with the
 * given views (batch 2 distractor admission).
 *
 * Candidates are whole-drawing transformations (mirror, dimension change)
 * and single-edge visible/hidden flips, deliberately avoiding local line
 * surgery (shortening, free-floating additions, or shifting one connected
 * segment), because those operations can create open contours and dangling
 * extensions that do not resemble real DAT choices.
 *
 * Admission matters because some candidates are not actually wrong: a
 * mirror of a sufficiently symmetric view, or a dashed/solid flip in a
 * drawing with diagonal or curved edges (wedge slope, cylinder circle,
 * rounded-edge arc — where the solver's exact orthogonal-solid check
 * does not apply and correspondence ignores line status), can be
 * consistent with the given views as far as the solver can prove. Such
 * candidates are rejected by admission, never emitted; the emitted
 * distractors are exactly the ones carrying a named inconsistency. Emitting such a candidate would risk a second
 * defensible answer, so candidates are tried in preference order and only
 * solver-refuted ones are selected, keeping at least two mutation kinds.
 * If the pool cannot supply three refuted distractors with variety, this
 * throws and the seed is rejected by the generator, rather than emitting
 * a question whose uniqueness is unproven.
 */
export const generateTfeDistractorsWithStats = (
  correct: OrthographicView,
  context: TfeDistractorContext,
): TfeDistractorResult => {
  const visible = [...correct.visible];
  const hidden = [...correct.hidden];
  if (visible.length === 0) throw new Error("TFE view has no visible line to mutate");

  const center: Vec2 = [
    (correct.bounds.min[0] + correct.bounds.max[0]) / 2,
    (correct.bounds.min[1] + correct.bounds.max[1]) / 2,
  ];
  const candidates: TfeDistractor[] = [];
  const fingerprints = new Set([correct.fingerprint]);

  const add = (
    mutation: TfeDistractorMutation,
    candidateVisible: readonly Segment2[],
    candidateHidden: readonly Segment2[],
  ): void => {
    const view = canonicalizeOrthographicView(correct.frame, candidateVisible, candidateHidden);
    if (fingerprints.has(view.fingerprint)) return;
    fingerprints.add(view.fingerprint);
    candidates.push({ view, mutation });
  };

  const transformWholeView = (
    mutation: TfeDistractorMutation,
    mapper: (point: Vec2) => Vec2,
  ): void => add(
    mutation,
    visible.map((segment) => mapSegment(segment, mapper)),
    hidden.map((segment) => mapSegment(segment, mapper)),
  );

  const flipCandidates = (
    sourceVisible: readonly Segment2[],
    sourceHidden: readonly Segment2[],
    mutation: TfeDistractorMutation,
    limit: number,
  ): void => {
    const hiddenIndices = rankedFeatureIndices(sourceHidden, correct);
    const visibleIndices = rankedFeatureIndices(sourceVisible, correct);
    let added = 0;
    for (const index of hiddenIndices) {
      if (added >= limit) return;
      const segment = sourceHidden[index];
      if (segment === undefined) continue;
      add(
        mutation,
        [...sourceVisible, segment],
        sourceHidden.filter((_, candidateIndex) => candidateIndex !== index),
      );
      added += 1;
    }
    for (const index of visibleIndices) {
      if (added >= limit) return;
      const segment = sourceVisible[index];
      if (segment === undefined) continue;
      add(
        mutation,
        sourceVisible.filter((_, candidateIndex) => candidateIndex !== index),
        [...sourceHidden, segment],
      );
      added += 1;
    }
  };

  // Preference order: the historical first choices first (mirror, two
  // flips), then dimension changes and further mirrors, then the rest of
  // the flip pool and inverse dimension changes as admission fallbacks.
  transformWholeView("mirror-view", ([x, y]) => [2 * center[0] - x, y]);
  flipCandidates(visible, hidden, "visibility-flip", 2);
  transformWholeView("dimension-change", ([x, y]) => [
    center[0] + (x - center[0]) * 0.86,
    y,
  ]);
  transformWholeView("dimension-change", ([x, y]) => [
    x,
    center[1] + (y - center[1]) * 0.86,
  ]);
  transformWholeView("mirror-view", ([x, y]) => [x, 2 * center[1] - y]);
  transformWholeView("mirror-view", ([x, y]) => [2 * center[0] - x, 2 * center[1] - y]);
  // With diagonal edges present the exact orthogonal-solid check cannot
  // decide a status flip, and correspondence checks ignore status, so
  // further flip candidates cannot be admitted; skip examining them.
  const hasDiagonalSegment = [...context.givenViews.map(({ view }) => view), correct]
    .some((view) => [...view.visible, ...view.hidden].some((segment) =>
      Math.abs(segment.a[0] - segment.b[0]) > 1e-9
      && Math.abs(segment.a[1] - segment.b[1]) > 1e-9));
  if (!hasDiagonalSegment) {
    flipCandidates(visible, hidden, "visibility-flip", Number.POSITIVE_INFINITY);
  }
  transformWholeView("dimension-change", ([x, y]) => [
    center[0] + (x - center[0]) / 0.86,
    y,
  ]);
  transformWholeView("dimension-change", ([x, y]) => [
    x,
    center[1] + (y - center[1]) / 0.86,
  ]);
  // Mirrored drawings with one edge's status also flipped, as further
  // mirror-family fallbacks when plain mirrors align with the given views.
  const mirroredVisible = visible.map((segment) =>
    mapSegment(segment, ([x, y]) => [2 * center[0] - x, y]));
  const mirroredHidden = hidden.map((segment) =>
    mapSegment(segment, ([x, y]) => [2 * center[0] - x, y]));
  flipCandidates(mirroredVisible, mirroredHidden, "mirror-view", 4);

  const admitted: TfeDistractor[] = [];
  let examined = 0;
  let refuted = 0;
  for (const candidate of candidates) {
    if (admitted.length >= 3
      && new Set(admitted.map(({ mutation }) => mutation)).size >= 2) {
      break;
    }
    examined += 1;
    const analysis = analyzeTfeChoice(context.givenViews, context.missingView, {
      name: context.missingView,
      view: candidate.view,
    });
    if (analysis.consistent) continue;
    refuted += 1;
    if (admitted.length < 3) {
      admitted.push(candidate);
    } else if (!admitted.some(({ mutation }) => mutation === candidate.mutation)) {
      // Three admitted but all one mutation kind: swap the last one for
      // this different-kind candidate to keep distractor variety.
      admitted[admitted.length - 1] = candidate;
    }
  }
  if (admitted.length < 3
    || new Set(admitted.map(({ mutation }) => mutation)).size < 2) {
    throw new Error(
      "Could not generate three solver-refuted TFE distractors with variety "
      + `(examined ${examined} candidates, admitted ${admitted.length})`,
    );
  }
  return {
    distractors: admitted,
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
): readonly TfeDistractor[] =>
  generateTfeDistractorsWithStats(correct, context).distractors;
