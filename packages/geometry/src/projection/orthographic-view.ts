import {
  canonicalStringify,
  dot3,
  fingerprint64,
  type JsonValue,
  type Segment2,
  type Vec2,
  type Vec3,
} from "@manipat/core";
import type { CanonicalMesh } from "../kernel/types.js";
import type { ProjectionFrame } from "./frames.js";
import {
  extractLogicalTopology,
  type LogicalEdge,
  type LogicalFace,
} from "../topology/logical-edges.js";

export interface OrthographicView {
  readonly frame: ProjectionFrame;
  readonly visible: readonly Segment2[];
  readonly hidden: readonly Segment2[];
  readonly bounds: { readonly min: Vec2; readonly max: Vec2 };
  readonly fingerprint: string;
}

export interface OrthographicViewOptions {
  /**
   * Deprecated compatibility field, ignored. Visibility is computed exactly
   * as parameter intervals along each edge (see `occludedIntervals`), so no
   * subdivision count can change the result.
   */
  readonly subdivisions?: number;
  /**
   * Deprecated compatibility field, ignored for the same reason as
   * `subdivisions`; there is no sampling rule anymore.
   */
  readonly visibilityRule?: "any-sample" | "midpoint";
  /**
   * Suppress shallow mesh/facet creases below this angle unless the edge is a
   * true view silhouette (adjacent face normals straddle the view direction,
   * or one face is edge-on). Defaults to 32° to suppress polygonized
   * cylinders while preserving normal DAT chamfers and corners. Silhouette
   * edges are always displayed, however shallow the facet angle.
   */
  readonly displayCreaseAngleDegrees?: number;
}

const DEFAULT_DISPLAY_CREASE_ANGLE_DEGREES = 32;

/**
 * Relative tolerance factor. All length tolerances in this module are
 * `scale * RELATIVE_TOLERANCE`, where scale is the model diagonal (for
 * visibility) or the segment-set extent (for arrangement canonicalization).
 * Mesh positions are Float32, whose quantization step is ~6e-8 of the
 * coordinate magnitude, so 1e-7 of scale is just above representation noise:
 * features larger than that are classified exactly, features at or below it
 * are indistinguishable from noise in the source data. Because the tolerance
 * scales with the model, the same solid scaled by 0.1 or 10 produces the
 * same classification and segment topology.
 */
const RELATIVE_TOLERANCE = 1e-7;

/**
 * Relative weld tolerance for arrangement event points: points closer than
 * `extent * WELD_RELATIVE_TOLERANCE` (extent = larger drawing dimension)
 * are the same event point and are welded to one representative vertex
 * instead of leaving a micro-segment between them. This is the drawing's
 * feature resolution, and it sets the minimum emitted segment length.
 *
 * Why 1e-4 of extent: coincident points computed along different paths
 * (mesh vertex vs. occlusion-interval endpoint vs. diagonal crossing)
 * disagree by Float32/manifold noise, observed up to ~3e-5 absolute at
 * extent ~100, i.e. ~3e-7 of extent; genuine feature spacings in the
 * templates are >= ~1.3e-4 of extent. 1e-4 sits in the wide empty band
 * between the two, ~300x above coincidence noise and below the smallest
 * genuine spacing, and it matches the downstream TFE solver's degenerate
 * threshold (0.01 at normalized extent 100 = extent * 1e-4). Features
 * narrower than this (e.g. a 6-wide occluder on an 80-long edge, 0.075 of
 * extent) are far above it and keep their exact interval endpoints.
 */
const WELD_RELATIVE_TOLERANCE = 1e-4;

/** Dimensionless tolerance for face-facing sign tests (unit normals). */
const FACING_EPSILON = 1e-7;

const projectPoint = (point: Vec3, frame: ProjectionFrame): Vec2 => [
  dot3(point, frame.imageRight),
  dot3(point, frame.imageUp),
];

const cross2 = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;

const snapValue = (value: number, grid: number): number => {
  const result = Number((Math.round(value / grid) * grid).toPrecision(15));
  return Object.is(result, -0) ? 0 : result;
};

const snapPoint = (point: Vec2, grid: number): Vec2 => [
  snapValue(point[0], grid),
  snapValue(point[1], grid),
];

const comparePoint = (a: Vec2, b: Vec2): number => a[0] - b[0] || a[1] - b[1];

const compareSegment = (a: Segment2, b: Segment2): number =>
  comparePoint(a.a, b.a) || comparePoint(a.b, b.b);

const canonicalSegment = (segment: Segment2): Segment2 =>
  comparePoint(segment.a, segment.b) <= 0
    ? { a: segment.a, b: segment.b }
    : { a: segment.b, b: segment.a };

const segmentKey = (segment: Segment2): string =>
  `${segment.a[0]},${segment.a[1]}:${segment.b[0]},${segment.b[1]}`;

const segmentLength = (segment: Segment2): number =>
  Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]);

/* ------------------------------------------------------------------ */
/* Segment arrangement canonicalization                                */
/*                                                                     */
/* All segments are split at crossings, T-junctions and collinear     */
/* overlap endpoints into atomic pieces. Within each collinear        */
/* component, visible intervals win over hidden ones (solid-wins,     */
/* including partial and multi-segment coverage), then touching  */
/* or overlapping intervals of the same class merge into maximal      */
/* runs. Gaps wider than the tolerance never merge, and a component   */
/* whose pieces drift off the run line by more than the tolerance is  */
/* left unmerged, so shallow bends are never straightened. Event      */
/* points within the weld distance (extent * 1e-4) are welded to one  */
/* representative vertex, so no emitted piece is shorter than that     */
/* minimum length. The result depends only on the drawn picture, not  */
/* on how the input happened to be segmented, and canonicalization    */
/* is iterated to a fixed point so it is idempotent.                  */
/* ------------------------------------------------------------------ */

interface WorkSegment {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly visible: boolean;
  readonly length: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const makeWorkSegment = (a: Vec2, b: Vec2, visible: boolean): WorkSegment => ({
  a,
  b,
  visible,
  length: Math.hypot(b[0] - a[0], b[1] - a[1]),
  minX: Math.min(a[0], b[0]),
  maxX: Math.max(a[0], b[0]),
  minY: Math.min(a[1], b[1]),
  maxY: Math.max(a[1], b[1]),
});

/**
 * Candidate pairs whose bounding boxes overlap within `tolerance`, found by
 * an x-sweep so dense line art does not degenerate into pairwise rescanning.
 */
const candidatePairs = (
  segments: readonly WorkSegment[],
  tolerance: number,
): readonly (readonly [number, number])[] => {
  const order = segments
    .map((_, index) => index)
    .sort((first, second) =>
      (segments[first]?.minX ?? 0) - (segments[second]?.minX ?? 0));
  const pairs: (readonly [number, number])[] = [];
  let active: number[] = [];
  for (const index of order) {
    const segment = segments[index];
    if (segment === undefined) continue;
    active = active.filter((other) =>
      (segments[other]?.maxX ?? -Infinity) >= segment.minX - tolerance);
    for (const other of active) {
      const candidate = segments[other];
      if (candidate === undefined) continue;
      if (candidate.minY <= segment.maxY + tolerance
        && segment.minY <= candidate.maxY + tolerance) {
        pairs.push([other, index]);
      }
    }
    active.push(index);
  }
  return pairs;
};

/**
 * Records split parameters where two segments cross, touch, or overlap.
 * Each split carries the shared (snapped) split point so both segments'
 * atomic pieces end at exactly the same vertex; that shared vertex is what
 * later marks a crossing/T-junction as an event point whose split must be
 * retained in the canonical form.
 */
const recordPairSplits = (
  first: WorkSegment,
  second: WorkSegment,
  tolerance: number,
  snapGrid: number,
  addFirstSplit: (t: number, point: Vec2) => void,
  addSecondSplit: (t: number, point: Vec2) => void,
): void => {
  const d1x = first.b[0] - first.a[0];
  const d1y = first.b[1] - first.a[1];
  const d2x = second.b[0] - second.a[0];
  const d2y = second.b[1] - second.a[1];
  const wx = second.a[0] - first.a[0];
  const wy = second.a[1] - first.a[1];
  const denominator = cross2(d1x, d1y, d2x, d2y);

  // Parallel within tolerance: the shorter segment deviates from the other's
  // direction by at most `tolerance` over its whole length.
  if (Math.abs(denominator) <= tolerance * Math.max(first.length, second.length)) {
    const distance = Math.abs(cross2(wx, wy, d1x, d1y)) / first.length;
    if (distance > tolerance) return;
    // Collinear (within tolerance): split each segment at the endpoints of
    // the overlap interval so overlapping pieces become atomic. The split
    // point is the other segment's endpoint itself, shared exactly.
    const projectOnto = (
      segment: WorkSegment,
      dx: number,
      dy: number,
      other: WorkSegment,
      addSplit: (t: number, point: Vec2) => void,
    ): void => {
      const squared = dx * dx + dy * dy;
      const ta = ((other.a[0] - segment.a[0]) * dx + (other.a[1] - segment.a[1]) * dy) / squared;
      const tb = ((other.b[0] - segment.a[0]) * dx + (other.b[1] - segment.a[1]) * dy) / squared;
      const low = Math.max(0, Math.min(ta, tb));
      const high = Math.min(1, Math.max(ta, tb));
      if (low > high) return;
      const lowPoint = low === 0 ? segment.a : (ta <= tb ? other.a : other.b);
      const highPoint = high === 1 ? segment.b : (ta <= tb ? other.b : other.a);
      addSplit(low, lowPoint);
      addSplit(high, highPoint);
    };
    projectOnto(first, d1x, d1y, second, addFirstSplit);
    projectOnto(second, d2x, d2y, first, addSecondSplit);
    return;
  }

  const t = cross2(wx, wy, d2x, d2y) / denominator;
  const u = cross2(wx, wy, d1x, d1y) / denominator;
  const tTolerance = tolerance / first.length;
  const uTolerance = tolerance / second.length;
  if (t >= -tTolerance && t <= 1 + tTolerance
    && u >= -uTolerance && u <= 1 + uTolerance) {
    const clampedT = Math.max(0, Math.min(1, t));
    const clampedU = Math.max(0, Math.min(1, u));
    // Shared intersection point: an endpoint when the junction is a
    // T-touch at that endpoint, otherwise the averaged crossing point.
    const rawPoint: Vec2 = clampedU === 0
      ? second.a
      : clampedU === 1
        ? second.b
        : clampedT === 0
          ? first.a
          : clampedT === 1
            ? first.b
            : [
              (first.a[0] + d1x * clampedT + second.a[0] + d2x * clampedU) / 2,
              (first.a[1] + d1y * clampedT + second.a[1] + d2y * clampedU) / 2,
            ];
    const point = snapPoint(rawPoint, snapGrid);
    addFirstSplit(clampedT, point);
    addSecondSplit(clampedU, point);
  }
};

type Interval = readonly [number, number];

/** Merges intervals that overlap or are separated by at most `gapTolerance`. */
const mergeIntervals = (
  intervals: readonly Interval[],
  gapTolerance: number,
): readonly Interval[] => {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && start <= last[1] + gapTolerance) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
};

/**
 * A collinear coverage interval that remembers which arrangement vertex
 * each endpoint came from. Emitted pieces connect those source vertices
 * directly instead of reconstructing points on the run line: reconstruction
 * re-snaps to the fine grid and can shift an endpoint by one grid step on
 * every pass, which is exactly how canonicalization used to fail to be a
 * fixed point. Source vertices are already snapped representatives, so
 * emitting them verbatim is stable under re-canonicalization.
 */
interface SourcedInterval {
  readonly start: number;
  readonly end: number;
  readonly startPoint: Vec2;
  readonly endPoint: Vec2;
}

/** Merges sourced intervals that overlap or are separated by at most `gapTolerance`. */
const mergeSourcedIntervals = (
  intervals: readonly SourcedInterval[],
  gapTolerance: number,
): readonly SourcedInterval[] => {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: SourcedInterval[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && interval.start <= last.end + gapTolerance) {
      if (interval.end > last.end) {
        merged[merged.length - 1] = { ...last, end: interval.end, endPoint: interval.endPoint };
      }
    } else {
      merged.push(interval);
    }
  }
  return merged;
};

/** Subtracts merged blocker intervals from each sourced interval. */
const subtractSourcedIntervals = (
  intervals: readonly SourcedInterval[],
  blockers: readonly SourcedInterval[],
): readonly SourcedInterval[] => {
  const remaining: SourcedInterval[] = [];
  for (const interval of intervals) {
    let cursor = interval.start;
    let cursorPoint = interval.startPoint;
    for (const blocker of blockers) {
      if (blocker.end <= cursor) continue;
      if (blocker.start >= interval.end) break;
      if (blocker.start > cursor) {
        remaining.push({
          start: cursor,
          end: Math.min(blocker.start, interval.end),
          startPoint: cursorPoint,
          endPoint: blocker.startPoint,
        });
      }
      if (blocker.end > cursor) {
        cursor = blocker.end;
        cursorPoint = blocker.endPoint;
      }
      if (cursor >= interval.end) break;
    }
    if (cursor < interval.end) {
      remaining.push({
        start: cursor,
        end: interval.end,
        startPoint: cursorPoint,
        endPoint: interval.endPoint,
      });
    }
  }
  return remaining;
};

const pointKey = (point: Vec2): string => `${point[0]},${point[1]}`;

/**
 * Leader clustering of event points at the weld distance: every point is
 * assigned to an existing representative within the weld distance, or
 * becomes a new representative. Representatives are therefore pairwise
 * farther apart than the weld distance, which is what guarantees every
 * emitted atomic piece (representative to representative) exceeds the
 * minimum segment length. Single-linkage clustering is deliberately not
 * used: a chain of points each within the weld distance of the next (a
 * finely polygonized rim) must coarsen into a polygon, not collapse into
 * one vertex. Assignment is deterministic for a given processing order;
 * callers process higher-priority points first so true vertices win over
 * computed crossing/interval points.
 */
class PointWelder {
  readonly #distance: number;
  readonly #cells = new Map<string, Vec2[]>();

  public constructor(distance: number) {
    this.#distance = distance;
  }

  #cellKey(cellX: number, cellY: number): string {
    return `${cellX},${cellY}`;
  }

  /** Registers a point as a representative without checking for a nearer one. */
  public addRepresentative(point: Vec2): void {
    const key = this.#cellKey(
      Math.floor(point[0] / this.#distance),
      Math.floor(point[1] / this.#distance),
    );
    const cell = this.#cells.get(key) ?? [];
    cell.push(point);
    this.#cells.set(key, cell);
  }

  /** Returns the representative for `point`, creating one if none is near. */
  public weld(point: Vec2): Vec2 {
    const cellX = Math.floor(point[0] / this.#distance);
    const cellY = Math.floor(point[1] / this.#distance);
    let best: Vec2 | undefined;
    let bestDistance = Infinity;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const representative of this.#cells.get(this.#cellKey(cellX + dx, cellY + dy)) ?? []) {
          const distance = Math.hypot(
            representative[0] - point[0],
            representative[1] - point[1],
          );
          if (distance <= this.#distance
            && (distance < bestDistance
              || (distance === bestDistance && best !== undefined
                && comparePoint(representative, best) < 0))) {
            best = representative;
            bestDistance = distance;
          }
        }
      }
    }
    if (best !== undefined) return best;
    this.addRepresentative(point);
    return point;
  }
}

interface Arrangement {
  readonly visible: readonly Segment2[];
  readonly hidden: readonly Segment2[];
}

const arrangeSegmentsOnce = (
  visibleInput: readonly Segment2[],
  hiddenInput: readonly Segment2[],
): Arrangement => {
  const raw = [
    ...visibleInput.map((segment) => ({ segment, visible: true })),
    ...hiddenInput.map((segment) => ({ segment, visible: false })),
  ];
  if (raw.length === 0) return { visible: [], hidden: [] };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { segment } of raw) {
    for (const point of [segment.a, segment.b]) {
      minX = Math.min(minX, point[0]);
      minY = Math.min(minY, point[1]);
      maxX = Math.max(maxX, point[0]);
      maxY = Math.max(maxY, point[1]);
    }
  }
  const scale = Math.hypot(maxX - minX, maxY - minY);
  if (!(scale > 0)) return { visible: [], hidden: [] };
  const tolerance = scale * RELATIVE_TOLERANCE;
  // Snap to the power-of-ten grid nearest the tolerance (within a factor of
  // sqrt(10)) so coordinates that are exact in model units (e.g. a cube face
  // at x = 5) stay exact instead of drifting to a multiple of an irrational
  // grid step. Geometric decisions use `mergeTolerance`, which covers the
  // largest possible snap displacement.
  const snapGrid = 10 ** Math.round(Math.log10(tolerance));
  const mergeTolerance = Math.max(tolerance, snapGrid);
  // Event points within the weld distance are one vertex (see
  // WELD_RELATIVE_TOLERANCE). The 1% guard band keeps representative
  // separation strictly above the minimum emitted length even though the
  // extent (and therefore the weld tolerance) can shrink by a weld
  // distance when the arrangement is re-canonicalized, and even after
  // fine-grid snapping of emitted endpoints.
  const extent = Math.max(maxX - minX, maxY - minY);
  const weldTolerance = extent * WELD_RELATIVE_TOLERANCE;
  const weldDistance = weldTolerance * 1.01;

  // Snap endpoints to the tolerance grid so endpoints that agree within
  // representation noise become identical, then drop degenerate pieces.
  const deduped = new Map<string, WorkSegment>();
  for (const { segment, visible } of raw) {
    const snapped = canonicalSegment({
      a: snapPoint(segment.a, snapGrid),
      b: snapPoint(segment.b, snapGrid),
    });
    if (segmentLength(snapped) <= tolerance) continue;
    const work = makeWorkSegment(snapped.a, snapped.b, visible);
    deduped.set(`${visible ? "v" : "h"}:${segmentKey(snapped)}`, work);
  }
  if (deduped.size === 0) return { visible: [], hidden: [] };

  // Weld near-coincident endpoints to one representative vertex. The same
  // drawing vertex reached along different paths (mesh vertex, occlusion
  // interval endpoint, projected rim point) can disagree by a few fine
  // grid steps; without welding the arrangement keeps both copies and
  // emits the micro-segment between them. Higher-degree points are
  // processed first so the representative is the true shared vertex
  // rather than a one-off computed endpoint. Segments whose endpoints
  // weld together are below feature resolution and drop out; every
  // surviving segment joins two representatives and is therefore longer
  // than the weld distance.
  const endpointDegree = new Map<string, { point: Vec2; degree: number }>();
  for (const segment of deduped.values()) {
    for (const point of [segment.a, segment.b]) {
      const entry = endpointDegree.get(pointKey(point)) ?? { point, degree: 0 };
      entry.degree += 1;
      endpointDegree.set(pointKey(point), entry);
    }
  }
  const endpointWelder = new PointWelder(weldDistance);
  const representativeByPoint = new Map<string, Vec2>();
  for (const { point } of [...endpointDegree.values()].sort(
    (a, b) => b.degree - a.degree || comparePoint(a.point, b.point),
  )) {
    representativeByPoint.set(pointKey(point), endpointWelder.weld(point));
  }
  const welded = new Map<string, WorkSegment>();
  for (const segment of deduped.values()) {
    const a = representativeByPoint.get(pointKey(segment.a)) ?? segment.a;
    const b = representativeByPoint.get(pointKey(segment.b)) ?? segment.b;
    if (pointKey(a) === pointKey(b)) continue;
    const piece = canonicalSegment({ a, b });
    welded.set(
      `${segment.visible ? "v" : "h"}:${segmentKey(piece)}`,
      makeWorkSegment(piece.a, piece.b, segment.visible),
    );
  }
  const segments = [...welded.values()];
  if (segments.length === 0) return { visible: [], hidden: [] };

  // Split every segment at crossings, T-junctions and overlap endpoints.
  interface SplitPoint {
    readonly t: number;
    readonly point: Vec2;
  }
  const splits: SplitPoint[][] = segments.map((segment) => [
    { t: 0, point: segment.a },
    { t: 1, point: segment.b },
  ]);
  const addSplit = (index: number) => (t: number, point: Vec2): void => {
    if (t > 0 && t < 1) splits[index]?.push({ t, point });
  };
  // Candidate pairs are gathered at the weld distance, not just the fine
  // tolerance, so a T-junction whose endpoint stops within the weld
  // distance of the through segment is still recognized (below).
  for (const [firstIndex, secondIndex] of candidatePairs(segments, weldDistance)) {
    const first = segments[firstIndex];
    const second = segments[secondIndex];
    if (first === undefined || second === undefined) continue;
    recordPairSplits(
      first,
      second,
      mergeTolerance,
      snapGrid,
      addSplit(firstIndex),
      addSplit(secondIndex),
    );
    // T-junction welding: an endpoint within the weld distance of the
    // other segment's interior is a junction at that endpoint, even if
    // the segments do not quite touch. Splitting the through segment at
    // the endpoint itself keeps one shared vertex instead of a near-miss
    // gap plus, on re-canonicalization, a shifted crossing point.
    const weldEndpointToSegment = (
      point: Vec2,
      segment: WorkSegment,
      addSplitForSegment: (t: number, splitPoint: Vec2) => void,
    ): void => {
      const dx = segment.b[0] - segment.a[0];
      const dy = segment.b[1] - segment.a[1];
      const t = ((point[0] - segment.a[0]) * dx + (point[1] - segment.a[1]) * dy)
        / (segment.length * segment.length);
      if (t <= 0 || t >= 1) return;
      const distance = Math.abs(cross2(point[0] - segment.a[0], point[1] - segment.a[1], dx, dy))
        / segment.length;
      if (distance > weldDistance) return;
      // Near the segment's own endpoints the endpoint welding above has
      // already decided the topology; do not add a second event there.
      if (Math.hypot(point[0] - segment.a[0], point[1] - segment.a[1]) <= weldDistance
        || Math.hypot(point[0] - segment.b[0], point[1] - segment.b[1]) <= weldDistance) return;
      addSplitForSegment(t, point);
    };
    for (const point of [first.a, first.b]) {
      weldEndpointToSegment(point, second, addSplit(secondIndex));
    }
    for (const point of [second.a, second.b]) {
      weldEndpointToSegment(point, first, addSplit(firstIndex));
    }
  }

  // Weld every split point to a representative vertex: existing segment
  // endpoints first, then crossing points in canonical order. A crossing
  // within the weld distance of a vertex (the common case when a diagonal
  // ends exactly on a through line, where floating-point crossing
  // parameters land a grid step away from the shared endpoint) becomes
  // that vertex; two crossings within the weld distance become one.
  // Afterwards every atomic piece joins two representatives, so no piece
  // is shorter than the weld distance.
  const splitWelder = new PointWelder(weldDistance);
  const endpointRepresentatives = new Map<string, Vec2>();
  for (const segment of segments) {
    for (const point of [segment.a, segment.b]) {
      endpointRepresentatives.set(pointKey(point), point);
    }
  }
  for (const point of endpointRepresentatives.values()) {
    splitWelder.addRepresentative(point);
  }
  const uniqueSplitPoints = new Map<string, Vec2>();
  for (const segmentSplits of splits) {
    for (const { t, point } of segmentSplits) {
      if (t > 0 && t < 1) uniqueSplitPoints.set(pointKey(point), point);
    }
  }
  const representativeBySplit = new Map<string, Vec2>();
  for (const point of [...uniqueSplitPoints.values()].sort(comparePoint)) {
    representativeBySplit.set(pointKey(point), splitWelder.weld(point));
  }

  const atomicByKey = new Map<string, WorkSegment>();
  segments.forEach((segment, index) => {
    const interiorByRepresentative = new Map<string, SplitPoint>();
    for (const { t, point } of splits[index] ?? []) {
      if (t <= 0 || t >= 1) continue;
      const representative = representativeBySplit.get(pointKey(point)) ?? point;
      // Welded onto one of this segment's own endpoints: not a split.
      if (pointKey(representative) === pointKey(segment.a)
        || pointKey(representative) === pointKey(segment.b)) continue;
      const existing = interiorByRepresentative.get(pointKey(representative));
      if (existing === undefined || t < existing.t) {
        interiorByRepresentative.set(pointKey(representative), { t, point: representative });
      }
    }
    const kept: SplitPoint[] = [
      { t: 0, point: segment.a },
      ...[...interiorByRepresentative.values()].sort((a, b) => a.t - b.t),
      { t: 1, point: segment.b },
    ];
    for (let part = 0; part + 1 < kept.length; part += 1) {
      const start = kept[part];
      const end = kept[part + 1];
      if (start === undefined || end === undefined) continue;
      const piece = canonicalSegment({ a: start.point, b: end.point });
      if (segmentLength(piece) <= weldTolerance) continue;
      const work = makeWorkSegment(piece.a, piece.b, segment.visible);
      atomicByKey.set(`${segment.visible ? "v" : "h"}:${segmentKey(piece)}`, work);
    }
  });
  // Canonical order makes component seeds (and therefore run lines)
  // independent of input ordering and segmentation.
  const atomics = [...atomicByKey.values()].sort((a, b) =>
    compareSegment(a, b) || Number(b.visible) - Number(a.visible));

  // Incident atomic directions at every arrangement vertex. A vertex is an
  // event point for a collinear run when some incident atomic leaves the
  // vertex in a non-collinear direction (crossing, T-junction, branch):
  // the canonical form retains the split there. A vertex whose incident
  // atomics are all collinear is a pure segmentation/coverage point and
  // disappears into the merged run.
  interface IncidentDirection {
    readonly dx: number;
    readonly dy: number;
    readonly length: number;
  }
  const incidentByPoint = new Map<string, { point: Vec2; directions: IncidentDirection[] }>();
  for (const piece of atomics) {
    for (const [point, other] of [[piece.a, piece.b], [piece.b, piece.a]] as const) {
      const key = `${point[0]},${point[1]}`;
      const entry = incidentByPoint.get(key) ?? { point, directions: [] };
      entry.directions.push({
        dx: (other[0] - point[0]) / piece.length,
        dy: (other[1] - point[1]) / piece.length,
        length: piece.length,
      });
      incidentByPoint.set(key, entry);
    }
  }
  const arrangementVertices = [...incidentByPoint.values()];

  // Group atomics into collinear components: pieces that are collinear
  // within tolerance and overlap or touch. Crossing pieces stay separate.
  const parent = atomics.map((_, index) => index);
  const find = (value: number): number => {
    let root = value;
    while (parent[root] !== root) root = parent[root] ?? root;
    let current = value;
    while (parent[current] !== root) {
      const next = parent[current] ?? root;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const collinearTouching = (first: WorkSegment, second: WorkSegment): boolean => {
    const d1x = first.b[0] - first.a[0];
    const d1y = first.b[1] - first.a[1];
    const d2x = second.b[0] - second.a[0];
    const d2y = second.b[1] - second.a[1];
    const sine = Math.abs(cross2(d1x, d1y, d2x, d2y)) / (first.length * second.length);
    if (sine * Math.min(first.length, second.length) > mergeTolerance) return false;
    const distanceToFirst = (point: Vec2): number =>
      Math.abs(cross2(point[0] - first.a[0], point[1] - first.a[1], d1x, d1y)) / first.length;
    const distanceToSecond = (point: Vec2): number =>
      Math.abs(cross2(point[0] - second.a[0], point[1] - second.a[1], d2x, d2y)) / second.length;
    if (distanceToFirst(second.a) > mergeTolerance || distanceToFirst(second.b) > mergeTolerance
      || distanceToSecond(first.a) > mergeTolerance || distanceToSecond(first.b) > mergeTolerance) {
      return false;
    }
    const axisX = d1x / first.length;
    const axisY = d1y / first.length;
    const project = (point: Vec2): number => point[0] * axisX + point[1] * axisY;
    const firstLow = Math.min(project(first.a), project(first.b));
    const firstHigh = Math.max(project(first.a), project(first.b));
    const secondLow = Math.min(project(second.a), project(second.b));
    const secondHigh = Math.max(project(second.a), project(second.b));
    return Math.max(firstLow, secondLow) - Math.min(firstHigh, secondHigh) <= mergeTolerance;
  };
  for (const [firstIndex, secondIndex] of candidatePairs(atomics, mergeTolerance)) {
    const first = atomics[firstIndex];
    const second = atomics[secondIndex];
    if (first === undefined || second === undefined) continue;
    if (!collinearTouching(first, second)) continue;
    const firstRoot = find(firstIndex);
    const secondRoot = find(secondIndex);
    if (firstRoot !== secondRoot) parent[secondRoot] = firstRoot;
  }

  const components = new Map<number, number[]>();
  atomics.forEach((_, index) => {
    const root = find(index);
    const component = components.get(root) ?? [];
    component.push(index);
    components.set(root, component);
  });

  const visible: Segment2[] = [];
  const hidden: Segment2[] = [];
  const emit = (segment: Segment2, isVisible: boolean): void => {
    const snapped = canonicalSegment({
      a: snapPoint(segment.a, snapGrid),
      b: snapPoint(segment.b, snapGrid),
    });
    // Minimum emitted length: pieces at or below the weld tolerance are
    // below feature resolution. By construction (representative to
    // representative) this only fires on borderline geometry, where
    // dropping the piece is preferable to emitting a degenerate segment
    // that downstream solvers reject outright.
    if (segmentLength(snapped) <= weldTolerance) return;
    (isVisible ? visible : hidden).push(snapped);
  };

  for (const component of [...components.values()].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0))) {
    const seedIndex = component[0];
    const seed = seedIndex === undefined ? undefined : atomics[seedIndex];
    if (seed === undefined) continue;
    const axisX = (seed.b[0] - seed.a[0]) / seed.length;
    const axisY = (seed.b[1] - seed.a[1]) / seed.length;
    const distanceToSeedLine = (point: Vec2): number =>
      Math.abs(cross2(point[0] - seed.a[0], point[1] - seed.a[1], axisX, axisY));

    // Anti-straightening guard: if the component drifts off the seed line by
    // more than the tolerance (a shallow bend chained from micro-turns), it
    // is not one straight run; emit its pieces unmerged instead.
    const drifts = component.some((index) => {
      const piece = atomics[index];
      return piece !== undefined
        && (distanceToSeedLine(piece.a) > 2 * mergeTolerance
          || distanceToSeedLine(piece.b) > 2 * mergeTolerance);
    });
    if (drifts) {
      const visibleKeys = new Set(
        component
          .map((index) => atomics[index])
          .filter((piece) => piece?.visible)
          .map((piece) => segmentKey(piece as WorkSegment)),
      );
      for (const index of component) {
        const piece = atomics[index];
        if (piece === undefined) continue;
        // Solid still wins over an identical hidden piece.
        if (!piece.visible && visibleKeys.has(segmentKey(piece))) continue;
        emit(piece, piece.visible);
      }
      continue;
    }

    const project = (point: Vec2): number => point[0] * axisX + point[1] * axisY;
    const intervalOf = (piece: WorkSegment): SourcedInterval => {
      const first = project(piece.a);
      const second = project(piece.b);
      return first <= second
        ? { start: first, end: second, startPoint: piece.a, endPoint: piece.b }
        : { start: second, end: first, startPoint: piece.b, endPoint: piece.a };
    };
    const visibleIntervals = mergeSourcedIntervals(
      component
        .map((index) => atomics[index])
        .filter((piece): piece is WorkSegment => piece?.visible === true)
        .map(intervalOf),
      mergeTolerance,
    );
    const hiddenIntervals = mergeSourcedIntervals(
      subtractSourcedIntervals(
        component
          .map((index) => atomics[index])
          .filter((piece): piece is WorkSegment => piece?.visible === false)
          .map(intervalOf),
        visibleIntervals,
      ),
      mergeTolerance,
    );
    // Event points on this run's line: arrangement vertices where a
    // non-collinear atomic branches off or crosses. Coverage intervals are
    // merged across pure segmentation points but split at event points, so
    // the canonical form keeps arrangement atomic segments at crossings and
    // T-junctions instead of merging back into maximal runs.
    const componentMinX = Math.min(...component.map((index) => atomics[index]?.minX ?? Infinity));
    const componentMaxX = Math.max(...component.map((index) => atomics[index]?.maxX ?? -Infinity));
    const componentMinY = Math.min(...component.map((index) => atomics[index]?.minY ?? Infinity));
    const componentMaxY = Math.max(...component.map((index) => atomics[index]?.maxY ?? -Infinity));
    const eventProjections: { value: number; point: Vec2 }[] = [];
    for (const { point, directions } of arrangementVertices) {
      if (point[0] < componentMinX - mergeTolerance || point[0] > componentMaxX + mergeTolerance
        || point[1] < componentMinY - mergeTolerance || point[1] > componentMaxY + mergeTolerance) {
        continue;
      }
      if (distanceToSeedLine(point) > mergeTolerance) continue;
      const branches = directions.some(({ dx, dy, length }) =>
        Math.abs(cross2(axisX, axisY, dx, dy)) * length > mergeTolerance);
      if (branches) eventProjections.push({ value: project(point), point });
    }
    eventProjections.sort((a, b) => a.value - b.value);
    // Split coverage at event vertices. Every piece endpoint is a source
    // representative vertex (interval endpoint or event vertex), and
    // distinct representatives are farther apart than the weld distance,
    // so no piece can be a micro-segment: an event either coincides with
    // an interval endpoint (same vertex, no split) or its projection is
    // a weld distance away from it. The tolerance guard only covers
    // borderline geometry where a vertex sits off the run line.
    const splitAtEvents = (
      intervals: readonly SourcedInterval[],
    ): readonly SourcedInterval[] => {
      const pieces: SourcedInterval[] = [];
      for (const interval of intervals) {
        let cursor = interval.start;
        let cursorPoint = interval.startPoint;
        for (const event of eventProjections) {
          if (event.value > cursor + tolerance / 2
            && event.value < interval.end - tolerance / 2) {
            pieces.push({
              start: cursor,
              end: event.value,
              startPoint: cursorPoint,
              endPoint: event.point,
            });
            cursor = event.value;
            cursorPoint = event.point;
          }
        }
        pieces.push({
          start: cursor,
          end: interval.end,
          startPoint: cursorPoint,
          endPoint: interval.endPoint,
        });
      }
      return pieces;
    };

    for (const piece of splitAtEvents(visibleIntervals)) {
      emit({ a: piece.startPoint, b: piece.endPoint }, true);
    }
    for (const piece of splitAtEvents(hiddenIntervals)) {
      emit({ a: piece.startPoint, b: piece.endPoint }, false);
    }
  }

  const finish = (segmentsToFinish: Segment2[]): readonly Segment2[] =>
    [...new Map(segmentsToFinish.map((segment) => [segmentKey(segment), segment])).values()]
      .sort(compareSegment);
  return { visible: finish(visible), hidden: finish(hidden) };
};

const arrangementsEqual = (first: Arrangement, second: Arrangement): boolean => {
  const segmentsEqual = (
    a: readonly Segment2[],
    b: readonly Segment2[],
  ): boolean => a.length === b.length
    && a.every((segment, index) => {
      const other = b[index];
      return other !== undefined
        && segment.a[0] === other.a[0] && segment.a[1] === other.a[1]
        && segment.b[0] === other.b[0] && segment.b[1] === other.b[1];
    });
  return segmentsEqual(first.visible, second.visible)
    && segmentsEqual(first.hidden, second.hidden);
};

/**
 * Arrangement canonicalization iterated to a fixed point.
 *
 * One pass already welds near-coincident event points and emits only
 * representative-to-representative pieces, so its output is normally
 * unchanged by a second pass. Borderline decisions can still flip once
 * (a snap grid that changes power of ten when the extent shrinks, a
 * shallow bend near the drift guard, a crossing created by welding
 * displacement): each such flip moves coordinates by at most the weld
 * distance and removes the near-coincidence that caused it, so iteration
 * converges in a couple of passes. Returning only a fixed point makes
 * canonicalization idempotent by construction — re-canonicalizing the
 * output reproduces it exactly, segment sets and fingerprint alike —
 * instead of depending on every threshold decision being stable.
 */
const arrangeSegments = (
  visibleInput: readonly Segment2[],
  hiddenInput: readonly Segment2[],
): Arrangement => {
  let current: Arrangement = { visible: visibleInput, hidden: hiddenInput };
  for (let pass = 0; pass < 8; pass += 1) {
    const next = arrangeSegmentsOnce(current.visible, current.hidden);
    if (arrangementsEqual(next, current)) return next;
    current = next;
  }
  return current;
};

/**
 * Canonicalizes segments into arrangement atomic pieces: split at crossings
 * and T-junctions (splits retained), with only collinear overlapping
 * coverage merged and pure degree-2 collinear segmentation points removed.
 * The result depends only on the drawn picture, not on the input
 * segmentation; gaps are never bridged and bends are never straightened
 * beyond the relative tolerance.
 */
export const mergeCollinearSegments = (input: readonly Segment2[]): readonly Segment2[] =>
  arrangeSegments(input, []).visible;

/**
 * Canonicalizes a visible/hidden segment set: arrangement splitting with
 * atomic pieces retained at crossings/T-junctions, solid-wins (visible
 * coverage removes hidden pieces, including partial and multi-segment
 * coverage), and a fingerprint that is
 * invariant under translation and uniform scaling (coordinates are
 * normalized by the view bounds before hashing; the returned segments and
 * bounds stay in model units).
 */
export const canonicalizeOrthographicView = (
  frame: ProjectionFrame,
  visible: readonly Segment2[],
  hidden: readonly Segment2[],
): OrthographicView => {
  const arranged = arrangeSegments(visible, hidden);
  const points = [...arranged.visible, ...arranged.hidden].flatMap(({ a, b }) => [a, b]);
  const bounds = points.length === 0
    ? { min: [0, 0] as Vec2, max: [0, 0] as Vec2 }
    : {
      min: [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y))] as Vec2,
      max: [Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))] as Vec2,
    };

  const width = bounds.max[0] - bounds.min[0];
  const height = bounds.max[1] - bounds.min[1];
  const extent = Math.max(width, height);
  const centerX = (bounds.min[0] + bounds.max[0]) / 2;
  const centerY = (bounds.min[1] + bounds.max[1]) / 2;
  // Normalized coordinates are rounded to a 1e-6 grid: coarser than Float32
  // representation noise (~6e-8 relative) so scaled copies hash identically,
  // finer than any macroscopic feature difference.
  const normalize = (segments: readonly Segment2[]): readonly Segment2[] => {
    if (!(extent > 0)) return [];
    const normalized = segments.map((segment) => canonicalSegment({
      a: [
        snapValue((segment.a[0] - centerX) / extent, 1e-6),
        snapValue((segment.a[1] - centerY) / extent, 1e-6),
      ] as Vec2,
      b: [
        snapValue((segment.b[0] - centerX) / extent, 1e-6),
        snapValue((segment.b[1] - centerY) / extent, 1e-6),
      ] as Vec2,
    }));
    return [...new Map(normalized.map((segment) => [segmentKey(segment), segment])).values()]
      .sort(compareSegment);
  };
  const fingerprint = fingerprint64(canonicalStringify({
    hidden: normalize(arranged.hidden),
    visible: normalize(arranged.visible),
  } as unknown as JsonValue));
  return { frame, visible: arranged.visible, hidden: arranged.hidden, bounds, fingerprint };
};

/* ------------------------------------------------------------------ */
/* Exact edge visibility                                               */
/*                                                                     */
/* For a logical edge parameterized by t in [0, 1], each candidate    */
/* triangle occludes the t-interval where the projected point lies    */
/* inside the projected triangle (three affine half-plane constraints */
/* in t, i.e. barycentric coordinates affine in t) AND the triangle   */
/* surface is strictly in front of the edge point (depth difference   */
/* affine in t, since both depths are affine along the edge and over  */
/* the triangle plane). The union of occluded intervals complements   */
/* to the visible intervals. Narrow occluders therefore split an edge */
/* exactly, however small a fraction of its length they cover.        */
/* ------------------------------------------------------------------ */

interface PreparedTriangle {
  /** Inward unit normals of the projected triangle edges. */
  readonly normals: readonly [Vec2, Vec2, Vec2];
  /** Signed distance inside edge i is normals[i] · p - offsets[i]. */
  readonly offsets: readonly [number, number, number];
  /** Depth plane over the projection: depth = depthU*x + depthV*y + depthW. */
  readonly depthU: number;
  readonly depthV: number;
  readonly depthW: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface TriangleGrid {
  readonly triangles: readonly PreparedTriangle[];
  readonly cells: readonly (readonly number[])[];
  readonly columns: number;
  readonly rows: number;
  readonly minX: number;
  readonly minY: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly seen: Int32Array;
  stamp: number;
}

const meshVertex = (mesh: CanonicalMesh, index: number): Vec3 => {
  const offset = index * 3;
  return [mesh.positions[offset] ?? 0, mesh.positions[offset + 1] ?? 0, mesh.positions[offset + 2] ?? 0];
};

const prepareTriangles = (
  mesh: CanonicalMesh,
  frame: ProjectionFrame,
  tolerance: number,
): readonly PreparedTriangle[] => {
  const triangles: PreparedTriangle[] = [];
  for (let triangle = 0; triangle < mesh.triangleCount; triangle += 1) {
    const offset = triangle * 3;
    const ai = mesh.indices[offset];
    const bi = mesh.indices[offset + 1];
    const ci = mesh.indices[offset + 2];
    if (ai === undefined || bi === undefined || ci === undefined) continue;
    const vertices = [meshVertex(mesh, ai), meshVertex(mesh, bi), meshVertex(mesh, ci)] as const;
    const projected = vertices.map((vertex) => projectPoint(vertex, frame)) as [Vec2, Vec2, Vec2];
    const depths = vertices.map((vertex) => dot3(vertex, frame.viewDirection)) as [number, number, number];
    const [pa, pb, pc] = projected;
    const area2 = cross2(pb[0] - pa[0], pb[1] - pa[1], pc[0] - pa[0], pc[1] - pa[1]);
    const maxEdgeLength = Math.max(
      Math.hypot(pb[0] - pa[0], pb[1] - pa[1]),
      Math.hypot(pc[0] - pb[0], pc[1] - pb[1]),
      Math.hypot(pa[0] - pc[0], pa[1] - pc[1]),
    );
    // Edge-on or sliver triangles (projected height at most the tolerance)
    // occlude at most a tolerance-wide strip and their barycentric/depth
    // interpolation is ill-conditioned; skipping them also guarantees an
    // edge never occludes itself through its own edge-on adjacent face.
    if (Math.abs(area2) <= tolerance * maxEdgeLength) continue;
    const sign = area2 > 0 ? 1 : -1;
    const normals: Vec2[] = [];
    const offsets: number[] = [];
    for (let edge = 0; edge < 3; edge += 1) {
      const from = projected[edge] ?? pa;
      const to = projected[(edge + 1) % 3] ?? pa;
      const ex = to[0] - from[0];
      const ey = to[1] - from[1];
      const length = Math.hypot(ex, ey);
      const normal: Vec2 = [sign * -ey / length, sign * ex / length];
      normals.push(normal);
      offsets.push(normal[0] * from[0] + normal[1] * from[1]);
    }
    const depthU = ((depths[1] - depths[0]) * (pc[1] - pa[1])
      - (depths[2] - depths[0]) * (pb[1] - pa[1])) / area2;
    const depthV = ((pb[0] - pa[0]) * (depths[2] - depths[0])
      - (pc[0] - pa[0]) * (depths[1] - depths[0])) / area2;
    triangles.push({
      normals: normals as [Vec2, Vec2, Vec2],
      offsets: offsets as [number, number, number],
      depthU,
      depthV,
      depthW: depths[0] - depthU * pa[0] - depthV * pa[1],
      minX: Math.min(pa[0], pb[0], pc[0]) - tolerance,
      maxX: Math.max(pa[0], pb[0], pc[0]) + tolerance,
      minY: Math.min(pa[1], pb[1], pc[1]) - tolerance,
      maxY: Math.max(pa[1], pb[1], pc[1]) + tolerance,
    });
  }
  return triangles;
};

const gridCoordinate = (
  value: number,
  minimum: number,
  cellSize: number,
  count: number,
): number => Math.max(0, Math.min(count - 1, Math.floor((value - minimum) / cellSize)));

const prepareTriangleGrid = (
  mesh: CanonicalMesh,
  frame: ProjectionFrame,
  tolerance: number,
): TriangleGrid => {
  const triangles = prepareTriangles(mesh, frame, tolerance);
  if (triangles.length === 0) {
    return {
      triangles,
      cells: [[]],
      columns: 1,
      rows: 1,
      minX: 0,
      minY: 0,
      cellWidth: 1,
      cellHeight: 1,
      seen: new Int32Array(0),
      stamp: 0,
    };
  }
  const minX = Math.min(...triangles.map(({ minX: value }) => value));
  const minY = Math.min(...triangles.map(({ minY: value }) => value));
  const maxX = Math.max(...triangles.map(({ maxX: value }) => value));
  const maxY = Math.max(...triangles.map(({ maxY: value }) => value));
  const gridSize = Math.max(4, Math.min(32, Math.ceil(Math.sqrt(triangles.length / 2))));
  const columns = gridSize;
  const rows = gridSize;
  const cellWidth = Math.max(tolerance, (maxX - minX) / columns);
  const cellHeight = Math.max(tolerance, (maxY - minY) / rows);
  const cells: number[][] = Array.from({ length: columns * rows }, () => []);
  triangles.forEach((triangle, triangleIndex) => {
    const firstColumn = gridCoordinate(triangle.minX, minX, cellWidth, columns);
    const lastColumn = gridCoordinate(triangle.maxX, minX, cellWidth, columns);
    const firstRow = gridCoordinate(triangle.minY, minY, cellHeight, rows);
    const lastRow = gridCoordinate(triangle.maxY, minY, cellHeight, rows);
    for (let row = firstRow; row <= lastRow; row += 1) {
      for (let column = firstColumn; column <= lastColumn; column += 1) {
        cells[row * columns + column]?.push(triangleIndex);
      }
    }
  });
  return {
    triangles,
    cells,
    columns,
    rows,
    minX,
    minY,
    cellWidth,
    cellHeight,
    seen: new Int32Array(triangles.length),
    stamp: 0,
  };
};

/** Deduplicated candidate triangles for a projected bounding box. */
const candidateTriangles = (
  grid: TriangleGrid,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): readonly PreparedTriangle[] => {
  if (grid.triangles.length === 0) return [];
  grid.stamp += 1;
  const stamp = grid.stamp;
  const firstColumn = gridCoordinate(minX, grid.minX, grid.cellWidth, grid.columns);
  const lastColumn = gridCoordinate(maxX, grid.minX, grid.cellWidth, grid.columns);
  const firstRow = gridCoordinate(minY, grid.minY, grid.cellHeight, grid.rows);
  const lastRow = gridCoordinate(maxY, grid.minY, grid.cellHeight, grid.rows);
  const candidates: PreparedTriangle[] = [];
  for (let row = firstRow; row <= lastRow; row += 1) {
    for (let column = firstColumn; column <= lastColumn; column += 1) {
      for (const triangleIndex of grid.cells[row * grid.columns + column] ?? []) {
        if (grid.seen[triangleIndex] === stamp) continue;
        grid.seen[triangleIndex] = stamp;
        const triangle = grid.triangles[triangleIndex];
        if (triangle !== undefined
          && triangle.minX <= maxX && triangle.maxX >= minX
          && triangle.minY <= maxY && triangle.maxY >= minY) {
          candidates.push(triangle);
        }
      }
    }
  }
  return candidates;
};

/**
 * Intersects [low, high] with { t | g0 + g1*t >= 0 }. A slope whose total
 * change over the edge is within `slopeTolerance` is treated as constant
 * (evaluated at the midpoint): the constraint boundary is then parallel to
 * the edge within tolerance and its exact crossing parameter is noise.
 */
const intersectAffine = (
  low: number,
  high: number,
  g0: number,
  g1: number,
  slopeTolerance: number,
): Interval | null => {
  if (Math.abs(g1) <= slopeTolerance) {
    return g0 + g1 / 2 >= 0 ? [low, high] : null;
  }
  const root = -g0 / g1;
  const nextLow = g1 > 0 ? Math.max(low, root) : low;
  const nextHigh = g1 > 0 ? high : Math.min(high, root);
  return nextLow <= nextHigh ? [nextLow, nextHigh] : null;
};

/**
 * Exact occluded parameter intervals of edge a->b: the union over candidate
 * triangles of (projected point inside the projected triangle) intersected
 * with (triangle depth strictly in front by more than the tolerance). The
 * half-planes are not tolerance-expanded: expansion would let an adjacent
 * surface plane extrapolate in front near a shared vertex and occlude a
 * spurious sliver. Coplanar or depth-equal surfaces never occlude, so an
 * edge's own adjacent faces cannot hide it.
 */
const occludedIntervals = (
  a: Vec3,
  b: Vec3,
  grid: TriangleGrid,
  frame: ProjectionFrame,
  tolerance: number,
): readonly Interval[] => {
  const p0 = projectPoint(a, frame);
  const p1 = projectPoint(b, frame);
  const dpx = p1[0] - p0[0];
  const dpy = p1[1] - p0[1];
  const depth0 = dot3(a, frame.viewDirection);
  const depth1 = dot3(b, frame.viewDirection);
  const projectedLength = Math.hypot(dpx, dpy);
  const candidates = candidateTriangles(
    grid,
    Math.min(p0[0], p1[0]) - tolerance,
    Math.min(p0[1], p1[1]) - tolerance,
    Math.max(p0[0], p1[0]) + tolerance,
    Math.max(p0[1], p1[1]) + tolerance,
  );

  const occluded: Interval[] = [];
  for (const triangle of candidates) {
    let interval: Interval | null = [0, 1];
    for (let edge = 0; edge < 3 && interval !== null; edge += 1) {
      const normal = triangle.normals[edge] ?? [0, 0];
      const offset = triangle.offsets[edge] ?? 0;
      interval = intersectAffine(
        interval[0],
        interval[1],
        normal[0] * p0[0] + normal[1] * p0[1] - offset,
        normal[0] * dpx + normal[1] * dpy,
        tolerance,
      );
    }
    if (interval === null) continue;
    // Depth difference (edge minus triangle surface) is affine in t; the
    // triangle occludes only where it is in front by more than the
    // tolerance, so depth-equal/coplanar contact never occludes.
    const triangleDepth0 = triangle.depthU * p0[0] + triangle.depthV * p0[1] + triangle.depthW;
    const triangleDepthSlope = triangle.depthU * dpx + triangle.depthV * dpy;
    interval = intersectAffine(
      interval[0],
      interval[1],
      depth0 - triangleDepth0 - tolerance,
      (depth1 - depth0) - triangleDepthSlope,
      tolerance,
    );
    if (interval !== null && interval[1] > interval[0]) occluded.push(interval);
  }
  const gapTolerance = projectedLength > 0 ? tolerance / projectedLength : 0;
  return mergeIntervals(occluded, gapTolerance);
};

/** Complement of occluded intervals within [0, 1]. */
const visibleIntervals = (occluded: readonly Interval[]): readonly Interval[] => {
  const visible: Interval[] = [];
  let cursor = 0;
  for (const [start, end] of occluded) {
    if (start > cursor) visible.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (cursor < 1) visible.push([cursor, 1]);
  return visible;
};

const clampUnit = (value: number): number => Math.max(-1, Math.min(1, value));

/**
 * A view silhouette edge: adjacent face normals straddle the view direction
 * (one front-facing, one back-facing) or one face is edge-on. Checked before
 * any crease-angle suppression so shallow facet silhouettes (polygonized
 * cylinders) are never deleted.
 */
const isViewSilhouette = (
  first: LogicalFace,
  second: LogicalFace,
  frame: ProjectionFrame,
): boolean => {
  const firstFacing = dot3(first.normal, frame.viewDirection);
  const secondFacing = dot3(second.normal, frame.viewDirection);
  return (firstFacing <= FACING_EPSILON && secondFacing >= -FACING_EPSILON)
    || (secondFacing <= FACING_EPSILON && firstFacing >= -FACING_EPSILON);
};

const shouldDisplayEdge = (
  edge: LogicalEdge,
  facesById: ReadonlyMap<string, LogicalFace>,
  frame: ProjectionFrame,
  minimumCreaseAngleDegrees: number,
): boolean => {
  if (edge.adjacentFaceIds.length !== 2) return true;
  const first = facesById.get(edge.adjacentFaceIds[0] ?? "");
  const second = facesById.get(edge.adjacentFaceIds[1] ?? "");
  if (first === undefined || second === undefined) return true;
  if (isViewSilhouette(first, second, frame)) return true;
  const cosine = clampUnit(dot3(first.normal, second.normal));
  const angle = Math.acos(cosine) * 180 / Math.PI;
  return angle + 1e-9 >= minimumCreaseAngleDegrees;
};

const modelTolerance = (mesh: CanonicalMesh): number => {
  const dimensions = mesh.bounds.max.map(
    (maximum, index) => maximum - (mesh.bounds.min[index] ?? 0),
  );
  return Math.hypot(...dimensions) * RELATIVE_TOLERANCE;
};

export const createOrthographicView = (
  mesh: CanonicalMesh,
  frame: ProjectionFrame,
  options: OrthographicViewOptions = {},
): OrthographicView => {
  const topology = extractLogicalTopology(mesh);
  const facesById = new Map(topology.faces.map((face) => [face.id, face] as const));
  const tolerance = modelTolerance(mesh);
  const triangleGrid = prepareTriangleGrid(mesh, frame, tolerance);
  const minimumCreaseAngleDegrees = options.displayCreaseAngleDegrees
    ?? DEFAULT_DISPLAY_CREASE_ANGLE_DEGREES;
  const visible: Segment2[] = [];
  const hidden: Segment2[] = [];

  for (const edge of topology.edges) {
    if (!shouldDisplayEdge(edge, facesById, frame, minimumCreaseAngleDegrees)) continue;
    const { a, b } = edge.vertices;
    const pa = projectPoint(a, frame);
    const pb = projectPoint(b, frame);
    const projectedLength = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    // Zero-length projections (edge pointing at the camera) draw nothing.
    if (projectedLength <= tolerance) continue;
    const occluded = occludedIntervals(a, b, triangleGrid, frame, tolerance);
    const pushRuns = (intervals: readonly Interval[], target: Segment2[]): void => {
      for (const [startT, endT] of intervals) {
        if ((endT - startT) * projectedLength <= tolerance / 2) continue;
        target.push({
          a: [pa[0] + (pb[0] - pa[0]) * startT, pa[1] + (pb[1] - pa[1]) * startT],
          b: [pa[0] + (pb[0] - pa[0]) * endT, pa[1] + (pb[1] - pa[1]) * endT],
        });
      }
    };
    pushRuns(visibleIntervals(occluded), visible);
    pushRuns(occluded, hidden);
  }

  return canonicalizeOrthographicView(frame, visible, hidden);
};

export interface LogicalEdgeVisibility {
  readonly edgeId: string;
  /** Edge endpoints in model coordinates. */
  readonly a: Vec3;
  readonly b: Vec3;
  readonly length: number;
  /** Exact fraction of the edge's length visible from the frame camera. */
  readonly visibleFraction: number;
}

/**
 * Measures, per displayed logical edge, the exact fraction of its length
 * visible from the frame's camera. Only edges that the pictorial line art
 * draws are measured: silhouette edges always, other creases at or above the
 * default 32° display threshold; shallow facet clutter is excluded so it
 * cannot dilute the score. Fractions are exact interval lengths, not sample
 * counts; `samplesPerEdge` is retained for signature compatibility and
 * ignored.
 *
 * This is the measurement behind Aperture pictorial viewpoint selection: the
 * generator scores each candidate spin by how much of the target silhouette's
 * defining edges are visible in the pictorial drawing, instead of always
 * using one fixed azimuth that can hide the decisive feature on the back side
 * (audit P0-3). It is an edge-level proxy, not semantic-feature visibility:
 * mesh groups/provenance do not currently map triangles to named features.
 */
export const measureLogicalEdgeVisibility = (
  mesh: CanonicalMesh,
  frame: ProjectionFrame,
  samplesPerEdge = 8,
): readonly LogicalEdgeVisibility[] => {
  void samplesPerEdge;
  const topology = extractLogicalTopology(mesh);
  const facesById = new Map(topology.faces.map((face) => [face.id, face] as const));
  const tolerance = modelTolerance(mesh);
  const triangleGrid = prepareTriangleGrid(mesh, frame, tolerance);
  return topology.edges
    .filter((edge) => shouldDisplayEdge(
      edge,
      facesById,
      frame,
      DEFAULT_DISPLAY_CREASE_ANGLE_DEGREES,
    ))
    .map((edge) => {
      const { a, b } = edge.vertices;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const occluded = occludedIntervals(a, b, triangleGrid, frame, tolerance);
      const occludedFraction = occluded.reduce(
        (sum, [start, end]) => sum + (end - start),
        0,
      );
      let visibleFraction = Math.max(0, Math.min(1, 1 - occludedFraction));
      // Snap tolerance-scale slivers to exact 0/1: where an edge meets the
      // occluding surface, the depth difference crosses the tolerance within
      // an arc length of about the tolerance, which is representation noise,
      // not a visible/hidden feature.
      if (visibleFraction * length <= 2 * tolerance) visibleFraction = 0;
      else if ((1 - visibleFraction) * length <= 2 * tolerance) visibleFraction = 1;
      return {
        edgeId: edge.id,
        a,
        b,
        length,
        visibleFraction,
      };
    });
};
