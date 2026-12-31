import type { Segment2, Vec2 } from "@manipat/core";
import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  type ProjectionFrame,
} from "@manipat/geometry";
import { checkOrthogonalSolidConsistency } from "./cell-sat.js";
import {
  detectTfeFeatureGroups,
  tagTfeSegments,
  type TfeFeatureGroup,
} from "./features.js";
import type {
  TfeChoiceAnalysis,
  TfeInconsistency,
  TfePresentedQuestion,
  TfePresentedView,
  TfeViewName,
} from "./types.js";

/**
 * Independent TFE solver (batch 2).
 *
 * Input is only the presented question: the two given views' segment
 * geometry (visible/hidden), the missing view's name, and each choice
 * drawing's segment geometry. Nothing about which choice is intended
 * correct is available to this module.
 *
 * Frame convention (packages/geometry/src/projection/frames.ts, read-only):
 * world axes +X right, +Y depth/back, +Z up.
 *   front: image (X, Z), camera at -Y looking toward +Y
 *   top:   image (X, Y), camera at +Z looking toward -Z
 *   end:   image (Y, Z), camera at +X looking toward -X (right-side view)
 * All views share one model-unit coordinate system and display scale, so
 * coordinates are directly comparable across views: front/top share X
 * (width alignment), front/end share Z (height alignment), top/end share
 * Y (depth alignment), in absolute position, not just extent.
 *
 * A choice is reported consistent only if it survives every check below.
 * Each check is a necessary condition for the choice to be the missing
 * orthographic view of the same solid as the given views, so a failure is
 * a proof of inconsistency with a stated reason:
 *
 * 1. structure: given views are exactly the two non-missing views, the
 *    choice is the missing view, every frame matches the canonical frame
 *    for its name, and all segments are finite and non-degenerate.
 * 2. extent-alignment: the choice's coordinate range on each image axis
 *    equals the range of the given view sharing that axis (absolute
 *    position included, so a translated or rescaled drawing fails).
 * 3. segment-correspondence: every choice segment, split at feature
 *    coordinates of the given views and at junctions with other choice
 *    segments, must admit a depth assignment (depth of its two endpoints
 *    along the missing view's viewing axis) such that its projections
 *    into both given views are covered by those views' segment unions
 *    (visible + hidden). A projection that degenerates to a point (edge
 *    parallel to a given viewing direction draws no line there) must lie
 *    inside that view's silhouette cross-section ranges. This is the
 *    feature-line position correspondence: a line in the missing view
 *    must be the projection of an edge whose other two projections are
 *    present in the given drawings, hidden lines included.
 * 4. given-completeness: conversely, every given segment (split the same
 *    way) must admit an assignment of the free axis such that its
 *    projections into the choice and into the other given view are
 *    covered. A feature shown in a given view may not simply vanish from
 *    the missing view.
 * 5. no-orthogonal-solid: when every segment in the given views and the
 *    choice is axis-aligned, the three drawings must be simultaneously
 *    realizable by an orthogonal (box-cell) solid. This is decided
 *    exactly by a SAT encoding over the coordinate-grid cells: predicted
 *    visible/hidden/none status of every atomic grid segment in all
 *    three views must match the drawings (see cell-sat.ts). This is the
 *    check that decides solid-vs-dashed status and mirrored feature
 *    placement for orthogonal objects, which pure 2D correspondence
 *    (checks 2-4, which ignore which lines are dashed) cannot.
 *
 * Tolerance: TOL = 0.01 model units (the normalized solid spans at most
 * 100 units; segment coordinates are snapped to a 1e-5 grid by the
 * projection code, with visibility-clip artifacts observed up to ~1.4e-4).
 * Correspondence gaps or misalignments larger than TOL are inconsistent;
 * generated distractors miss by whole feature spacings, far above TOL.
 *
 * Boundary: for drawings containing diagonal/curved edges (wedge slope,
 * chamfer, gable, taper, cylinder boss/through-hole circles, rounded-edge
 * arcs — the batch 4 vocabulary), check 5 does not apply and checks 2-4
 * are necessary but not sufficient. Curved surfaces arrive polygonized
 * (32-segment circles, 16-chord quarter arcs), so correspondence reasons
 * about chords and tangent silhouette lines, not analytic curves: it
 * does refute the canonical position errors — a mirrored through-hole
 * or a boss on the wrong side in the diagonal plate composite — because
 * the misplaced circle/wall lines then have no depth assignment covered
 * by the given views (locked by the vocabulary oracle tests). What it
 * Pure solid/dashed status errors on whole feature groups (a hole
 * circle redrawn dashed as if it were an under-plate boss, boss walls
 * redrawn dashed as if they were hole walls) are decided by check 6
 * (feature-status, below) when both given views carry unambiguous
 * wall-pair evidence; a single flipped chord/line, or a mirror whose
 * feature coordinates happen to align, can still pass even though no
 * solid realizes it. The generator therefore only admits distractors this
 * solver proves inconsistent (see distractors.ts), so an emitted
 * question always has exactly one consistent choice; a hand-made
 * question whose distractor is correspondence-consistent but unrealizable
 * in the diagonal/curved case is outside what this solver can refute.
 */
export const TFE_SOLVER_TOLERANCE = 0.01;
const TOL = TFE_SOLVER_TOLERANCE;

type Axis = 0 | 1 | 2;

interface ViewAxes {
  readonly u: Axis;
  readonly v: Axis;
  readonly depth: Axis;
  /** +1 when the camera sits at the positive end of the depth axis. */
  readonly near: 1 | -1;
  readonly frame: ProjectionFrame;
}

const VIEW_AXES: Readonly<Record<TfeViewName, ViewAxes>> = {
  front: { u: 0, v: 2, depth: 1, near: -1, frame: FRONT_FRAME },
  top: { u: 0, v: 1, depth: 2, near: 1, frame: TOP_FRAME },
  end: { u: 1, v: 2, depth: 0, near: 1, frame: RIGHT_END_FRAME },
};

const VIEW_NAMES: readonly TfeViewName[] = ["front", "top", "end"];

interface TaggedSegment extends Segment2 {
  readonly status: "visible" | "hidden";
}

const taggedSegmentsCache = new WeakMap<TfePresentedView, readonly TaggedSegment[]>();
const taggedSegments = (diagram: TfePresentedView): readonly TaggedSegment[] => {
  let segments = taggedSegmentsCache.get(diagram);
  if (segments === undefined) {
    segments = [
      ...diagram.view.visible.map((segment) => ({ ...segment, status: "visible" as const })),
      ...diagram.view.hidden.map((segment) => ({ ...segment, status: "hidden" as const })),
    ];
    taggedSegmentsCache.set(diagram, segments);
  }
  return segments;
};

/** Coordinate of a view-space point along a world axis, or null if the view does not show that axis. */
const axisCoordinate = (name: TfeViewName, axis: Axis, point: Vec2): number | null => {
  const { u, v } = VIEW_AXES[name];
  if (axis === u) return point[0];
  if (axis === v) return point[1];
  return null;
};

/** View-space point for a view from world-axis values (only its two image axes are read). */
const viewPoint = (
  name: TfeViewName,
  values: Readonly<Record<Axis, number>>,
): Vec2 => {
  const { u, v } = VIEW_AXES[name];
  return [values[u], values[v]];
};

const axisCoordinatesCache = new WeakMap<TfePresentedView, Map<Axis, readonly number[]>>();
const axisEndpointCoordinates = (diagram: TfePresentedView, axis: Axis): readonly number[] => {
  let byAxis = axisCoordinatesCache.get(diagram);
  if (byAxis === undefined) {
    byAxis = new Map();
    axisCoordinatesCache.set(diagram, byAxis);
  }
  let coordinates = byAxis.get(axis);
  if (coordinates === undefined) {
    const values = new Set<number>();
    for (const segment of taggedSegments(diagram)) {
      for (const point of [segment.a, segment.b]) {
        const value = axisCoordinate(diagram.name, axis, point);
        if (value !== null) values.add(value);
      }
    }
    coordinates = [...values].sort((a, b) => a - b);
    byAxis.set(axis, coordinates);
  }
  return coordinates;
};

const distancePointToSegment = (point: Vec2, segment: Segment2): number => {
  const dx = segment.b[0] - segment.a[0];
  const dy = segment.b[1] - segment.a[1];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point[0] - segment.a[0]) * dx + (point[1] - segment.a[1]) * dy) / lengthSquared));
  return Math.hypot(point[0] - (segment.a[0] + t * dx), point[1] - (segment.a[1] + t * dy));
};

/**
 * Is segment P-Q covered by the union of `union` segments (within TOL)?
 * Coverage may be piecewise across collinear segments and may pass through
 * crossing points. A degenerate P=Q is a point projection: no line is
 * drawn for it, so it only has to lie on a drawn segment or inside the
 * silhouette cross-section ranges at its coordinates.
 */
const coveredByUnion = (p: Vec2, q: Vec2, union: readonly Segment2[]): boolean => {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) {
    if (union.some((segment) => distancePointToSegment(p, segment) <= TOL)) return true;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const segment of union) {
      const [x1, y1] = segment.a;
      const [x2, y2] = segment.b;
      if (Math.abs(y2 - y1) < 1e-9) {
        if (Math.abs(y1 - p[1]) <= TOL) xs.push(x1, x2);
      } else if ((y1 - p[1]) * (y2 - p[1]) <= 0) {
        xs.push(x1 + ((x2 - x1) * (p[1] - y1)) / (y2 - y1));
      }
      if (Math.abs(x2 - x1) < 1e-9) {
        if (Math.abs(x1 - p[0]) <= TOL) ys.push(y1, y2);
      } else if ((x1 - p[0]) * (x2 - p[0]) <= 0) {
        ys.push(y1 + ((y2 - y1) * (p[0] - x1)) / (x2 - x1));
      }
    }
    return xs.length > 0 && ys.length > 0
      && p[0] >= Math.min(...xs) - TOL && p[0] <= Math.max(...xs) + TOL
      && p[1] >= Math.min(...ys) - TOL && p[1] <= Math.max(...ys) + TOL;
  }
  const intervals: Array<readonly [number, number]> = [];
  for (const segment of union) {
    const project = (point: Vec2): readonly [number, number] => {
      const t = ((point[0] - p[0]) * dx + (point[1] - p[1]) * dy) / (length * length);
      return [t, Math.hypot(point[0] - (p[0] + t * dx), point[1] - (p[1] + t * dy))];
    };
    const [ta, da] = project(segment.a);
    const [tb, db] = project(segment.b);
    if (da <= TOL && db <= TOL) {
      intervals.push([Math.min(ta, tb), Math.max(ta, tb)]);
      continue;
    }
    const ex = segment.b[0] - segment.a[0];
    const ey = segment.b[1] - segment.a[1];
    const denominator = dx * ey - dy * ex;
    if (Math.abs(denominator) < 1e-12) continue;
    const t = ((segment.a[0] - p[0]) * ey - (segment.a[1] - p[1]) * ex) / denominator;
    const u = ((segment.a[1] - p[1]) * dx - (segment.a[0] - p[0]) * dy) / denominator;
    if (u >= -1e-6 && u <= 1 + 1e-6) intervals.push([t, t]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const gapTolerance = TOL / length;
  let covered = 0;
  for (const [start, end] of intervals) {
    if (end < 0 || start > 1) continue;
    if (start > covered + gapTolerance) return false;
    covered = Math.max(covered, Math.min(end, 1));
    if (covered >= 1 - gapTolerance) return true;
  }
  return covered >= 1 - gapTolerance;
};

interface SolverContext {
  readonly missingView: TfeViewName;
  /** Given view sharing the missing view's u axis. */
  readonly givenU: TfePresentedView;
  /** Given view sharing the missing view's v axis. */
  readonly givenV: TfePresentedView;
  readonly unionU: readonly Segment2[];
  readonly unionV: readonly Segment2[];
  /** Feature coordinates along the missing view's depth axis. */
  readonly depthCoordinates: readonly number[];
}

const frameMatches = (diagram: TfePresentedView): boolean => {
  const expected = VIEW_AXES[diagram.name].frame;
  const actual = diagram.view.frame;
  const equal = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((value, index) => value === b[index]);
  return equal(actual.viewDirection, expected.viewDirection)
    && equal(actual.imageRight, expected.imageRight)
    && equal(actual.imageUp, expected.imageUp);
};

const structureProblems = (
  givenViews: readonly TfePresentedView[],
  missingView: TfeViewName,
  choice: TfePresentedView,
): readonly string[] => {
  const problems: string[] = [];
  const expectedGiven = VIEW_NAMES.filter((name) => name !== missingView);
  const givenNames = givenViews.map(({ name }) => name).sort();
  if (givenViews.length !== 2 || givenNames.join(",") !== [...expectedGiven].sort().join(",")) {
    problems.push(`given views ${givenNames.join("/")} are not the two views other than ${missingView}`);
  }
  if (choice.name !== missingView) {
    problems.push(`choice is a ${choice.name} view, not the missing ${missingView} view`);
  }
  for (const diagram of [...givenViews, choice]) {
    if (!frameMatches(diagram)) {
      problems.push(`${diagram.name} view frame does not match the canonical ${diagram.name} frame`);
    }
    const segments = taggedSegments(diagram);
    if (segments.length === 0) {
      problems.push(`${diagram.name} view contains no segments`);
    }
    for (const segment of segments) {
      const finite = [...segment.a, ...segment.b].every((value) => Number.isFinite(value));
      const length = Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]);
      if (!finite || length <= TOL) {
        problems.push(`${diagram.name} view contains a degenerate or non-finite segment`);
        break;
      }
    }
  }
  return problems;
};

const extentProblems = (context: SolverContext, choice: TfePresentedView): readonly string[] => {
  const problems: string[] = [];
  const { u, v } = VIEW_AXES[context.missingView];
  const pairs = [
    { axis: u, given: context.givenU, label: "u-axis" },
    { axis: v, given: context.givenV, label: "v-axis" },
  ] as const;
  for (const { axis, given, label } of pairs) {
    const choiceCoordinates = axisEndpointCoordinates(choice, axis);
    const givenCoordinates = axisEndpointCoordinates(given, axis);
    const choiceRange = [Math.min(...choiceCoordinates), Math.max(...choiceCoordinates)] as const;
    const givenRange = [Math.min(...givenCoordinates), Math.max(...givenCoordinates)] as const;
    if (Math.abs(choiceRange[0] - givenRange[0]) > TOL
      || Math.abs(choiceRange[1] - givenRange[1]) > TOL) {
      problems.push(
        `${label} range [${choiceRange[0]}, ${choiceRange[1]}] does not align with `
        + `${given.name} range [${givenRange[0]}, ${givenRange[1]}]`,
      );
    }
  }
  return problems;
};

/**
 * Candidate assignments for the free axis at a subsegment's two endpoints.
 * Candidates come from lines containing segments of the two constraining
 * views (a real edge's projection lies on such a line) and from the grid
 * of feature coordinates on the free axis.
 */
const freeAxisCandidates = (
  constraining: ReadonlyArray<{
    readonly diagram: TfePresentedView;
    readonly knownAxis: Axis;
    readonly known1: number;
    readonly known2: number;
  }>,
  freeAxis: Axis,
  freeCoordinates: readonly number[],
  includeGrid: boolean,
): ReadonlyArray<readonly [number, number]> => {
  const pairs = new Map<string, readonly [number, number]>();
  const add = (first: number, second: number): void => {
    pairs.set(`${first.toFixed(4)},${second.toFixed(4)}`, [first, second]);
  };
  for (const { diagram, knownAxis, known1, known2 } of constraining) {
    if (Math.abs(known2 - known1) < 1e-9) continue;
    for (const segment of taggedSegments(diagram)) {
      const knownA = axisCoordinate(diagram.name, knownAxis, segment.a);
      const freeA = axisCoordinate(diagram.name, freeAxis, segment.a);
      const knownB = axisCoordinate(diagram.name, knownAxis, segment.b);
      const freeB = axisCoordinate(diagram.name, freeAxis, segment.b);
      if (knownA === null || freeA === null || knownB === null || freeB === null) continue;
      if (Math.abs(knownB - knownA) < 1e-9) continue;
      const overlapLow = Math.max(Math.min(knownA, knownB), Math.min(known1, known2));
      const overlapHigh = Math.min(Math.max(knownA, knownB), Math.max(known1, known2));
      if (overlapLow > overlapHigh + TOL) continue;
      const slope = (freeB - freeA) / (knownB - knownA);
      add(freeA + slope * (known1 - knownA), freeA + slope * (known2 - knownA));
    }
  }
  if (includeGrid) {
    for (const first of freeCoordinates) {
      for (const second of freeCoordinates) add(first, second);
    }
  }
  return [...pairs.values()];
};

/**
 * Existence check over free-axis candidates, evaluating line candidates
 * first and only constructing the (quadratic) feature-coordinate grid if
 * none of them works. With curved vocabulary a view carries dozens of
 * feature coordinates, so eagerly building the grid for every
 * subsegment dominated solver time; the candidate set and therefore the
 * verdict are unchanged.
 */
const someFreeAxisCandidate = (
  constraining: Parameters<typeof freeAxisCandidates>[0],
  freeAxis: Axis,
  freeCoordinates: readonly number[],
  predicate: (pair: readonly [number, number]) => boolean,
): boolean =>
  freeAxisCandidates(constraining, freeAxis, freeCoordinates, false).some(predicate)
  || freeAxisCandidates(constraining, freeAxis, freeCoordinates, true).some(predicate);

/** Breakpoints splitting a segment at feature coordinates and junctions. */
const splitParameters = (
  segment: Segment2,
  diagramName: TfeViewName,
  featureCoordinates: ReadonlyArray<{ readonly axis: Axis; readonly values: readonly number[] }>,
  junctionSegments: readonly Segment2[],
): readonly number[] => {
  const parameters = new Set<number>([0, 1]);
  const addParameter = (value: number, first: number, second: number): void => {
    if (Math.abs(second - first) < 1e-9) return;
    const t = (value - first) / (second - first);
    if (t > 1e-6 && t < 1 - 1e-6) parameters.add(t);
  };
  for (const { axis, values } of featureCoordinates) {
    const first = axisCoordinate(diagramName, axis, segment.a);
    const second = axisCoordinate(diagramName, axis, segment.b);
    if (first === null || second === null) continue;
    for (const value of values) addParameter(value, first, second);
  }
  const dx = segment.b[0] - segment.a[0];
  const dy = segment.b[1] - segment.a[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared > 0) {
    for (const other of junctionSegments) {
      for (const point of [other.a, other.b]) {
        const t = ((point[0] - segment.a[0]) * dx + (point[1] - segment.a[1]) * dy) / lengthSquared;
        if (t <= 1e-6 || t >= 1 - 1e-6) continue;
        const offsetX = point[0] - (segment.a[0] + t * dx);
        const offsetY = point[1] - (segment.a[1] + t * dy);
        if (offsetX * offsetX + offsetY * offsetY <= TOL * TOL) parameters.add(t);
      }
    }
  }
  return [...parameters].sort((a, b) => a - b);
};

const interpolate = (first: number, second: number, t: number): number =>
  first + (second - first) * t;

const axisValues = (
  entries: ReadonlyArray<readonly [Axis, number]>,
): Record<Axis, number> => {
  const values = { 0: 0, 1: 0, 2: 0 } as Record<Axis, number>;
  for (const [axis, value] of entries) values[axis] = value;
  return values;
};

/**
 * Check 3: one choice segment must be explainable as the projection of an
 * edge (piecewise, since collinear edges at different depths merge into
 * one drawn segment) whose projections into both given views are present.
 */
const choiceSegmentExplainable = (
  context: SolverContext,
  choice: TfePresentedView,
  segment: TaggedSegment,
): boolean => {
  const { u, v, depth } = VIEW_AXES[context.missingView];
  const u1 = axisCoordinate(context.missingView, u, segment.a)!;
  const v1 = axisCoordinate(context.missingView, v, segment.a)!;
  const u2 = axisCoordinate(context.missingView, u, segment.b)!;
  const v2 = axisCoordinate(context.missingView, v, segment.b)!;
  const parameters = splitParameters(
    segment,
    context.missingView,
    [
      { axis: u, values: axisEndpointCoordinates(context.givenU, u) },
      { axis: v, values: axisEndpointCoordinates(context.givenV, v) },
    ],
    taggedSegments(choice),
  );
  const { depthCoordinates } = context;
  for (let index = 0; index < parameters.length - 1; index += 1) {
    const t1 = parameters[index]!;
    const t2 = parameters[index + 1]!;
    const su1 = interpolate(u1, u2, t1);
    const sv1 = interpolate(v1, v2, t1);
    const su2 = interpolate(u1, u2, t2);
    const sv2 = interpolate(v1, v2, t2);
    if (Math.hypot(su2 - su1, sv2 - sv1) < 1e-6) continue;
    const constraining = [
      { diagram: context.givenU, knownAxis: u, known1: su1, known2: su2 },
      { diagram: context.givenV, knownAxis: v, known1: sv1, known2: sv2 },
    ] as const;
    // Line candidates first (a real edge's projection lies on a drawn
    // segment's line); the full feature-coordinate grid is the fallback.
    const explainable = someFreeAxisCandidate(
      constraining,
      depth,
      depthCoordinates,
      ([d1, d2]) => {
        const first = axisValues([[u, su1], [v, sv1], [depth, d1]]);
        const second = axisValues([[u, su2], [v, sv2], [depth, d2]]);
        return coveredByUnion(
          viewPoint(context.givenU.name, first),
          viewPoint(context.givenU.name, second),
          context.unionU,
        ) && coveredByUnion(
          viewPoint(context.givenV.name, first),
          viewPoint(context.givenV.name, second),
          context.unionV,
        );
      },
    );
    if (!explainable) return false;
  }
  return true;
};

/**
 * Check 4: one given segment must be explainable as the projection of an
 * edge whose projections into the choice and the other given view are
 * present, so the feature it shows does not vanish from the missing view.
 */
const givenSegmentExplainable = (
  context: SolverContext,
  choice: TfePresentedView,
  given: TfePresentedView,
  otherGiven: TfePresentedView,
  sharedAxis: Axis,
  freeAxis: Axis,
  freeCoordinates: readonly number[],
  segment: TaggedSegment,
): boolean => {
  const { depth } = VIEW_AXES[context.missingView];
  const shared1 = axisCoordinate(given.name, sharedAxis, segment.a)!;
  const depth1 = axisCoordinate(given.name, depth, segment.a)!;
  const shared2 = axisCoordinate(given.name, sharedAxis, segment.b)!;
  const depth2 = axisCoordinate(given.name, depth, segment.b)!;
  const parameters = splitParameters(
    segment,
    given.name,
    [
      { axis: sharedAxis, values: axisEndpointCoordinates(choice, sharedAxis) },
      { axis: depth, values: axisEndpointCoordinates(otherGiven, depth) },
    ],
    taggedSegments(given),
  );
  const choiceUnion = taggedSegments(choice);
  const otherUnion = taggedSegments(otherGiven);
  for (let index = 0; index < parameters.length - 1; index += 1) {
    const t1 = parameters[index]!;
    const t2 = parameters[index + 1]!;
    const sShared1 = interpolate(shared1, shared2, t1);
    const sDepth1 = interpolate(depth1, depth2, t1);
    const sShared2 = interpolate(shared1, shared2, t2);
    const sDepth2 = interpolate(depth1, depth2, t2);
    if (Math.hypot(sShared2 - sShared1, sDepth2 - sDepth1) < 1e-6) continue;
    const constraining = [
      { diagram: choice, knownAxis: sharedAxis, known1: sShared1, known2: sShared2 },
      { diagram: otherGiven, knownAxis: depth, known1: sDepth1, known2: sDepth2 },
    ] as const;
    const explainable = someFreeAxisCandidate(
      constraining,
      freeAxis,
      freeCoordinates,
      ([f1, f2]) => {
        const first = axisValues([[sharedAxis, sShared1], [freeAxis, f1], [depth, sDepth1]]);
        const second = axisValues([[sharedAxis, sShared2], [freeAxis, f2], [depth, sDepth2]]);
        return coveredByUnion(
          viewPoint(context.missingView, first),
          viewPoint(context.missingView, second),
          choiceUnion,
        ) && coveredByUnion(
          viewPoint(otherGiven.name, first),
          viewPoint(otherGiven.name, second),
          otherUnion,
        );
      },
    );
    if (!explainable) return false;
  }
  return true;
};

// ---------------------------------------------------------------------------
// Check 6: feature-status correspondence (re-audit leftover 2).
//
// Checks 3-4 ignore which lines are dashed, so in a curved drawing a
// pure solid/dashed error — a through-hole circle redrawn dashed as if
// it were an under-plate boss, boss walls redrawn dashed as if they
// were hole walls — used to be unrefutable and admission filtered such
// candidates out (visibility-flip reached only ~1/90 at band 5).
// This check decides the status of whole feature groups (features.ts)
// from the given views:
//
// - Circle group in the choice: both given views must show the
//   feature's wall pair (lines at centre ± radius along the shared
//   axis, agreeing status and depth interval). The circle is hidden
//   exactly when a covering surface level nearer than the feature
//   covers or brackets its centre in BOTH given views at the same
//   depth level (e.g. the plate-top level over an under-plate boss;
//   bracketing because that line breaks around a rib sitting on the
//   plate). Covering lines at different levels in the two views
//   belong to different features and prove nothing. Otherwise the
//   opening / boss face toward the camera is visible: a through-hole
//   in a plate reads visible even though a rib covers its centre in
//   one given view, because the other view shows the rib beside the
//   hole, not over it.
// - Wall-pair group in the choice: the given view sharing the pair's
//   span axis must show the same feature as a pair with matching span
//   and separation, corroborated by a feature footprint of matching
//   width in the other given view; the pair's solid/dashed status
//   must equal that pair's status (hole walls are dashed in both side
//   views, boss walls solid in both). Mixed-status groups (one wall
//   or a quarter circle flipped) are checked against the same
//   unanimous evidence.
//
// Guards keep the check conservative: ambiguous or disagreeing
// evidence, and drawings where another line crosses the feature's
// bounding box (a possible occluder the rule cannot model), are
// skipped, never refuted. Boundary: a feature covered by a slanted
// surface, or occluded in exactly one side view by a wall whose lines
// do not cross the pair box, is outside this check; such candidates
// remain admission-filtered as before.
// ---------------------------------------------------------------------------

const FEATURE_TOL = 1.5;
/** Wall lines sit exactly at centre ± radius in model units. */
const PAIR_COORD_TOL = 0.75;

interface PairEvidence {
  readonly interval: readonly [number, number];
  readonly status: "visible" | "hidden";
}

/**
 * Wall-pair evidence for a circle in one given view: axis-aligned
 * lines at shared-coordinate centre ± radius, spanning a common depth
 * interval with one agreed status. The interval is the overlap of the
 * two sides' spans, so an unrelated line near one wall's coordinate
 * (a rib wall a unit away) cannot stretch the feature interval.
 */
const circlePairEvidence = (
  diagram: TfePresentedView,
  sharedAxis: Axis,
  depthAxis: Axis,
  centerShared: number,
  radius: number,
): PairEvidence | null => {
  const sides: Array<PairEvidence | null> = [];
  for (const side of [-1, 1] as const) {
    const target = centerShared + side * radius;
    const byStatus = new Map<string, Array<readonly [number, number]>>();
    for (const segment of taggedSegments(diagram)) {
      const sharedA = axisCoordinate(diagram.name, sharedAxis, segment.a);
      const sharedB = axisCoordinate(diagram.name, sharedAxis, segment.b);
      const depthA = axisCoordinate(diagram.name, depthAxis, segment.a);
      const depthB = axisCoordinate(diagram.name, depthAxis, segment.b);
      if (sharedA === null || sharedB === null || depthA === null || depthB === null) continue;
      if (Math.abs(sharedA - target) > PAIR_COORD_TOL
        || Math.abs(sharedB - target) > PAIR_COORD_TOL) continue;
      const interval: readonly [number, number] = [
        Math.min(depthA, depthB),
        Math.max(depthA, depthB),
      ];
      if (interval[1] - interval[0] < Math.max(4, radius * 0.35)) continue;
      byStatus.set(segment.status, [...(byStatus.get(segment.status) ?? []), interval]);
    }
    let best: PairEvidence | null = null;
    let bestLength = 0;
    for (const [status, intervals] of byStatus) {
      const interval: readonly [number, number] = [
        Math.min(...intervals.map(([low]) => low)),
        Math.max(...intervals.map(([, high]) => high)),
      ];
      const length = intervals.reduce((sum, [low, high]) => sum + high - low, 0);
      if (length > bestLength) {
        bestLength = length;
        best = { interval, status: status as PairEvidence["status"] };
      }
    }
    sides.push(best);
  }
  const [first, second] = sides;
  if (first === null || second === null || first === undefined || second === undefined) return null;
  if (first.status !== second.status) return null;
  const overlap: readonly [number, number] = [
    Math.max(first.interval[0], second.interval[0]),
    Math.min(first.interval[1], second.interval[1]),
  ];
  const shorter = Math.min(
    first.interval[1] - first.interval[0],
    second.interval[1] - second.interval[0],
  );
  if (overlap[1] - overlap[0] < shorter * 0.5) return null;
  return { interval: overlap, status: first.status };
};

/**
 * Depth levels (camera-side transformed, larger = nearer) at which a
 * visible surface line covers or brackets the feature centre in this
 * view. Bracketing counts because the covering surface's line is
 * interrupted where another feature sits on it (the plate-top line
 * breaks around a rib, but the plate still covers an under-plate
 * boss). A level only proves occlusion when BOTH given views show it
 * at the same depth: covering lines at different levels belong to
 * different features (a boss top in front, a wedge top in end) and
 * neither covers the feature.
 */
const coveringLevels = (
  diagram: TfePresentedView,
  sharedAxis: Axis,
  depthAxis: Axis,
  centerShared: number,
  nearSign: 1 | -1,
): readonly number[] => {
  const byLevel = new Map<number, Array<readonly [number, number]>>();
  for (const segment of taggedSegments(diagram)) {
    if (segment.status !== "visible") continue;
    const sharedA = axisCoordinate(diagram.name, sharedAxis, segment.a);
    const sharedB = axisCoordinate(diagram.name, sharedAxis, segment.b);
    const depthA = axisCoordinate(diagram.name, depthAxis, segment.a);
    const depthB = axisCoordinate(diagram.name, depthAxis, segment.b);
    if (sharedA === null || sharedB === null || depthA === null || depthB === null) continue;
    if (Math.abs(depthA - depthB) > FEATURE_TOL) continue;
    if (Math.abs(sharedB - sharedA) < 4) continue;
    const level = nearSign * (depthA + depthB) / 2;
    const interval: readonly [number, number] = [
      Math.min(sharedA, sharedB),
      Math.max(sharedA, sharedB),
    ];
    byLevel.set(level, [...(byLevel.get(level) ?? []), interval]);
  }
  const levels: number[] = [];
  for (const [level, intervals] of byLevel) {
    const covers = intervals.some(([low, high]) =>
      centerShared >= low - TOL && centerShared <= high + TOL);
    const brackets = intervals.some(([, high]) => high < centerShared)
      && intervals.some(([low]) => low > centerShared);
    if (covers || brackets) levels.push(level);
  }
  return levels;
};

/** Another line crossing the group's box interior: unmodelled occluder. */
const hasInteriorCrossing = (
  segments: readonly { readonly a: Vec2; readonly b: Vec2 }[],
  group: TfeFeatureGroup,
): boolean => {
  const members = new Set(group.segmentIndices);
  const { min, max } = group.bbox;
  return segments.some((segment, index) => {
    if (members.has(index)) return false;
    const mid: Vec2 = [(segment.a[0] + segment.b[0]) / 2, (segment.a[1] + segment.b[1]) / 2];
    return mid[0] > min[0] + 1 && mid[0] < max[0] - 1
      && mid[1] > min[1] + 1 && mid[1] < max[1] - 1;
  });
};

const featureStatusProblems = (
  context: SolverContext,
  choice: TfePresentedView,
): readonly string[] => {
  const problems: string[] = [];
  const { u, v, depth, near } = VIEW_AXES[context.missingView];
  const choiceSegments = tagTfeSegments(choice.view);
  const groups = detectTfeFeatureGroups(choiceSegments, choice.view.bounds);

  for (const group of groups) {
    // Mixed-status groups are checked too: one flipped wall/chord
    // against unanimous given-view evidence is the visibility error.
    // The interior-crossing guard skips groups another line crosses,
    // where partial occlusion could legitimately mix status.
    if (hasInteriorCrossing(choiceSegments, group)) continue;
    if (group.kind === "circle" && group.radius !== undefined) {
      const evidenceU = circlePairEvidence(
        context.givenU, u, depth, group.center[0], group.radius,
      );
      const evidenceV = circlePairEvidence(
        context.givenV, v, depth, group.center[1], group.radius,
      );
      if (evidenceU === null || evidenceV === null) continue;
      if (evidenceU.status !== evidenceV.status) continue;
      const interval: readonly [number, number] = [
        Math.max(evidenceU.interval[0], evidenceV.interval[0]),
        Math.min(evidenceU.interval[1], evidenceV.interval[1]),
      ];
      if (interval[1] - interval[0]
        < Math.min(
          evidenceU.interval[1] - evidenceU.interval[0],
          evidenceV.interval[1] - evidenceV.interval[0],
        ) * 0.4) continue;
      const nearEnd = Math.max(near * interval[0], near * interval[1]);
      const levelsU = coveringLevels(context.givenU, u, depth, group.center[0], near)
        .filter((level) => level > nearEnd + 1);
      const levelsV = coveringLevels(context.givenV, v, depth, group.center[1], near)
        .filter((level) => level > nearEnd + 1);
      const occluded = levelsU.some((levelU) =>
        levelsV.some((levelV) => Math.abs(levelU - levelV) <= FEATURE_TOL));
      const expected = occluded ? "hidden" : "visible";
      if (group.status !== expected) {
        problems.push(
          `feature circle at (${group.center[0].toFixed(1)}, ${group.center[1].toFixed(1)}) `
          + `is drawn ${group.status} but the given views show the feature `
          + `${occluded ? "covered by nearer material" : "open toward the camera"}, `
          + `so it must be ${expected}`,
        );
      }
      continue;
    }
    if (group.kind === "pair" && group.separation !== undefined && group.span !== undefined) {
      const vertical = group.orientation === "vertical";
      const evidenceView = vertical ? context.givenV : context.givenU;
      const corroborationView = vertical ? context.givenU : context.givenV;
      const evidenceSegments = tagTfeSegments(evidenceView.view);
      const evidenceGroups = detectTfeFeatureGroups(evidenceSegments, evidenceView.view.bounds)
        .filter((candidate) => candidate.kind === "pair"
          && candidate.orientation === group.orientation
          && candidate.status !== "mixed"
          && candidate.separation !== undefined
          && Math.abs(candidate.separation - group.separation!) <= FEATURE_TOL
          && candidate.span !== undefined
          && Math.abs(candidate.span[0] - group.span![0]) <= FEATURE_TOL
          && Math.abs(candidate.span[1] - group.span![1]) <= FEATURE_TOL
          && !hasInteriorCrossing(evidenceSegments, candidate));
      const evidenceStatuses = new Set(evidenceGroups.map(({ status }) => status));
      if (evidenceStatuses.size !== 1) continue;
      const corroborationSegments = tagTfeSegments(corroborationView.view);
      const corroborated = detectTfeFeatureGroups(
        corroborationSegments,
        corroborationView.view.bounds,
      ).some((candidate) => {
        const range = vertical
          ? [candidate.bbox.min[0], candidate.bbox.max[0]] as const
          : [candidate.bbox.min[1], candidate.bbox.max[1]] as const;
        const groupRange = vertical
          ? [group.bbox.min[0], group.bbox.max[0]] as const
          : [group.bbox.min[1], group.bbox.max[1]] as const;
        return Math.abs(range[0] - groupRange[0]) <= FEATURE_TOL
          && Math.abs(range[1] - groupRange[1]) <= FEATURE_TOL;
      });
      if (!corroborated) continue;
      const expected = [...evidenceStatuses][0]!;
      if (group.status !== expected) {
        problems.push(
          `feature wall pair at (${group.center[0].toFixed(1)}, ${group.center[1].toFixed(1)}) `
          + `is drawn ${group.status} but the ${evidenceView.name} view shows the same `
          + `feature's walls ${expected} (hole walls dashed in both side views, `
          + "boss walls solid in both)",
        );
      }
    }
  }
  return problems;
};

const buildContext = (
  givenViews: readonly TfePresentedView[],
  missingView: TfeViewName,
): SolverContext | null => {
  const { u, v } = VIEW_AXES[missingView];
  const givenU = givenViews.find(
    ({ name }) => VIEW_AXES[name].u === u || VIEW_AXES[name].v === u,
  );
  const givenV = givenViews.find(
    ({ name }) => VIEW_AXES[name].u === v || VIEW_AXES[name].v === v,
  );
  if (givenU === undefined || givenV === undefined || givenU === givenV) return null;
  const { depth } = VIEW_AXES[missingView];
  return {
    missingView,
    givenU,
    givenV,
    unionU: taggedSegments(givenU),
    unionV: taggedSegments(givenV),
    depthCoordinates: [
      ...new Set([
        ...axisEndpointCoordinates(givenU, depth),
        ...axisEndpointCoordinates(givenV, depth),
      ]),
    ],
  };
};

/**
 * Analyze one choice drawing against the given views. Returns every
 * inconsistency found (a structural failure stops further analysis because
 * axis correspondence is then meaningless). The orthogonal-solid check
 * runs only when the cheaper correspondence checks pass.
 */
const analyzeTfeChoiceUncached = (
  givenViews: readonly TfePresentedView[],
  missingView: TfeViewName,
  choice: TfePresentedView,
): TfeChoiceAnalysis => {
  const structure = structureProblems(givenViews, missingView, choice);
  if (structure.length > 0) {
    return {
      consistent: false,
      inconsistencies: structure.map((detail) => ({ kind: "structure" as const, detail })),
    };
  }
  const context = buildContext(givenViews, missingView);
  if (context === null) {
    return {
      consistent: false,
      inconsistencies: [{ kind: "structure", detail: "given views do not cover the missing view axes" }],
    };
  }
  const inconsistencies: TfeInconsistency[] = [];
  for (const detail of extentProblems(context, choice)) {
    inconsistencies.push({ kind: "extent-alignment", detail });
  }
  if (inconsistencies.length > 0) return { consistent: false, inconsistencies };
  for (const detail of featureStatusProblems(context, choice)) {
    inconsistencies.push({ kind: "feature-status", detail });
  }
  if (inconsistencies.length > 0) return { consistent: false, inconsistencies };
  const { u, v } = VIEW_AXES[missingView];
  for (const segment of taggedSegments(choice)) {
    if (!choiceSegmentExplainable(context, choice, segment)) {
      inconsistencies.push({
        kind: "segment-correspondence",
        detail: `${segment.status} choice segment (${segment.a})-(${segment.b}) has no depth `
          + "assignment whose projections are present in both given views",
      });
      break;
    }
  }
  if (inconsistencies.length > 0) return { consistent: false, inconsistencies };
  const givenChecks = [
    { given: context.givenU, other: context.givenV, sharedAxis: u, freeAxis: v },
    { given: context.givenV, other: context.givenU, sharedAxis: v, freeAxis: u },
  ] as const;
  for (const { given, other, sharedAxis, freeAxis } of givenChecks) {
    const freeCoordinates = [
      ...new Set([
        ...axisEndpointCoordinates(other, freeAxis),
        ...axisEndpointCoordinates(choice, freeAxis),
      ]),
    ];
    const unexplained = taggedSegments(given).find(
      (segment) => !givenSegmentExplainable(
        context, choice, given, other, sharedAxis, freeAxis, freeCoordinates, segment,
      ),
    );
    if (unexplained !== undefined) {
      inconsistencies.push({
        kind: "given-completeness",
        detail: `${unexplained.status} ${given.name} segment (${unexplained.a})-(${unexplained.b}) `
          + "cannot be explained with this choice as the missing view",
      });
      break;
    }
  }
  if (inconsistencies.length === 0
    && checkOrthogonalSolidConsistency(givenViews, missingView, choice) === "inconsistent") {
    inconsistencies.push({
      kind: "no-orthogonal-solid",
      detail: "no orthogonal solid realizes the given views together with this choice "
        + "(visible/hidden line status in the three views is jointly unrealizable)",
    });
  }
  return { consistent: inconsistencies.length === 0, inconsistencies };
};

/**
 * Analysis cache: distractor admission and question validation analyze
 * the same presented drawings, and the analysis is a pure function of
 * the presented geometry, so results are memoized by exact geometry.
 * Bounded; cleared when full.
 */
const analysisCache = new Map<string, TfeChoiceAnalysis>();
const ANALYSIS_CACHE_LIMIT = 1024;

export const analyzeTfeChoice = (
  givenViews: readonly TfePresentedView[],
  missingView: TfeViewName,
  choice: TfePresentedView,
): TfeChoiceAnalysis => {
  const key = JSON.stringify([
    missingView,
    givenViews.map((diagram) => [
      diagram.name, diagram.view.frame, diagram.view.visible, diagram.view.hidden,
    ]),
    [choice.name, choice.view.frame, choice.view.visible, choice.view.hidden],
  ]);
  const cached = analysisCache.get(key);
  if (cached !== undefined) return cached;
  const analysis = analyzeTfeChoiceUncached(givenViews, missingView, choice);
  if (analysisCache.size >= ANALYSIS_CACHE_LIMIT) analysisCache.clear();
  analysisCache.set(key, analysis);
  return analysis;
};

export const analyzeTfeChoices = (
  question: TfePresentedQuestion,
): readonly TfeChoiceAnalysis[] =>
  question.choices.map((choice) =>
    analyzeTfeChoice(question.givenViews, question.missingView, choice));

/** Indices of choices consistent with the given views, from presented information only. */
export const solveTfeQuestion = (question: TfePresentedQuestion): readonly number[] =>
  analyzeTfeChoices(question).flatMap((analysis, index) =>
    analysis.consistent ? [index] : []);
