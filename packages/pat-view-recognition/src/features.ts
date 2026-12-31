import type { Segment2, Vec2 } from "@manipat/core";

/**
 * Feature-group detection in one orthographic drawing (re-audit
 * leftover 2: semantic TFE distractors).
 *
 * A cylindrical feature (through-hole / boss) appears in the three
 * views as a circle (axis view), a parallel line pair with an optional
 * cap (side views), and a box feature (pocket / rib / step) as a
 * rectangle or a line pair. Semantic distractor mutations — hole<->boss
 * kind swap, feature position swap, duplicated feature kind, boss
 * flipped to the other side — operate on these groups as units instead
 * of single lines, mirroring how published DAT teaching examples build
 * their wrong answers (left/right features exchanged, boss moved above
 * the plate, two bosses and no hole).
 *
 * Detection is purely geometric over the presented segments: it is
 * shared by the distractor builder (groups in the correct view) and
 * the solver's feature-status check (groups in a choice drawing).
 * Groups are conservative: envelope lines are excluded, members are
 * disjoint, and ambiguous overlaps resolve to the larger group
 * (rectangle over its constituent pairs). A missed group only loses a
 * candidate; admission still requires a solver refutation, so a
 * mis-detected group cannot emit an unproven distractor.
 */

export interface TfeTaggedSegment extends Segment2 {
  readonly status: "visible" | "hidden";
}

export const tagTfeSegments = (
  view: { readonly visible: readonly Segment2[]; readonly hidden: readonly Segment2[] },
): readonly TfeTaggedSegment[] => [
  ...view.visible.map((segment) => ({ ...segment, status: "visible" as const })),
  ...view.hidden.map((segment) => ({ ...segment, status: "hidden" as const })),
];

export type TfeFeatureGroupKind = "circle" | "pair" | "rectangle";

export interface TfeFeatureGroup {
  readonly kind: TfeFeatureGroupKind;
  /** Indices into the tagged segment array the group was detected in. */
  readonly segmentIndices: readonly number[];
  readonly center: Vec2;
  readonly bbox: { readonly min: Vec2; readonly max: Vec2 };
  readonly status: "visible" | "hidden" | "mixed";
  /** Circle radius (circle groups only). */
  readonly radius?: number;
  /**
   * Pair orientation: "vertical" lines are constant-u segments spanning
   * v (cylinder axis along v); "horizontal" lines span u.
   */
  readonly orientation?: "vertical" | "horizontal";
  /** Distance between the two pair lines (pair groups only). */
  readonly separation?: number;
  /** Span interval along the pair lines' direction (pair groups only). */
  readonly span?: readonly [number, number];
}

const TOL = 0.05;
const MATCH_TOL = 0.75;

const isDiagonal = ({ a, b }: Segment2): boolean =>
  Math.abs(a[0] - b[0]) > 0.01 && Math.abs(a[1] - b[1]) > 0.01;
const isVertical = ({ a, b }: Segment2): boolean => Math.abs(a[0] - b[0]) <= TOL;
const isHorizontal = ({ a, b }: Segment2): boolean => Math.abs(a[1] - b[1]) <= TOL;

const bboxOf = (
  segments: readonly Segment2[],
): { readonly min: Vec2; readonly max: Vec2 } => ({
  min: [
    Math.min(...segments.flatMap(({ a, b }) => [a[0], b[0]])),
    Math.min(...segments.flatMap(({ a, b }) => [a[1], b[1]])),
  ],
  max: [
    Math.max(...segments.flatMap(({ a, b }) => [a[0], b[0]])),
    Math.max(...segments.flatMap(({ a, b }) => [a[1], b[1]])),
  ],
});

const groupStatus = (
  segments: readonly TfeTaggedSegment[],
  indices: readonly number[],
): TfeFeatureGroup["status"] => {
  const statuses = new Set(indices.map((index) => segments[index]!.status));
  return statuses.size === 1 ? [...statuses][0]! : "mixed";
};

const makeGroup = (
  kind: TfeFeatureGroupKind,
  segments: readonly TfeTaggedSegment[],
  indices: readonly number[],
  extra: Partial<TfeFeatureGroup> = {},
): TfeFeatureGroup => {
  const bbox = bboxOf(indices.map((index) => segments[index]!));
  return {
    kind,
    segmentIndices: indices,
    center: [(bbox.min[0] + bbox.max[0]) / 2, (bbox.min[1] + bbox.max[1]) / 2],
    bbox,
    status: groupStatus(segments, indices),
    ...extra,
  };
};

/**
 * Closed chord chains: connected components of diagonal segments with
 * no degree-1 endpoint. A polygonized circle qualifies; a rounded-edge
 * arc (two free ends), a wedge slope and a gable roof do not.
 */
const circleGroups = (
  segments: readonly TfeTaggedSegment[],
): readonly TfeFeatureGroup[] => {
  const diagonalIndices = segments.flatMap((segment, index) =>
    isDiagonal(segment) ? [index] : []);
  const pointKey = ([x, y]: Vec2): string => `${x.toFixed(3)},${y.toFixed(3)}`;
  const byPoint = new Map<string, number[]>();
  for (const index of diagonalIndices) {
    for (const point of [segments[index]!.a, segments[index]!.b]) {
      const key = pointKey(point);
      byPoint.set(key, [...(byPoint.get(key) ?? []), index]);
    }
  }
  const visited = new Set<number>();
  const groups: TfeFeatureGroup[] = [];
  for (const start of diagonalIndices) {
    if (visited.has(start)) continue;
    const component: number[] = [];
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const index = queue.pop()!;
      component.push(index);
      for (const point of [segments[index]!.a, segments[index]!.b]) {
        for (const neighbor of byPoint.get(pointKey(point)) ?? []) {
          if (!visited.has(neighbor)) {
            visited.add(neighbor);
            queue.push(neighbor);
          }
        }
      }
    }
    if (component.length < 10) continue;
    const endpointDegree = new Map<string, number>();
    for (const index of component) {
      for (const point of [segments[index]!.a, segments[index]!.b]) {
        const key = pointKey(point);
        endpointDegree.set(key, (endpointDegree.get(key) ?? 0) + 1);
      }
    }
    if ([...endpointDegree.values()].some((degree) => degree < 2)) continue;
    const bbox = bboxOf(component.map((index) => segments[index]!));
    const width = bbox.max[0] - bbox.min[0];
    const height = bbox.max[1] - bbox.min[1];
    if (width < 8 || height < 8) continue;
    if (width / height < 0.75 || width / height > 1.33) continue;
    groups.push(makeGroup("circle", segments, component, {
      radius: (width + height) / 4,
    }));
  }
  return groups;
};

interface LogicalLine {
  readonly orientation: "vertical" | "horizontal";
  /** Constant coordinate (u for vertical lines, v for horizontal). */
  readonly coordinate: number;
  readonly span: readonly [number, number];
  readonly status: "visible" | "hidden";
  readonly segmentIndices: readonly number[];
}

/** Merge collinear same-status pieces into logical lines. */
const logicalLines = (
  segments: readonly TfeTaggedSegment[],
): readonly LogicalLine[] => {
  const buckets = new Map<string, LogicalLine[]>();
  segments.forEach((segment, index) => {
    if (isDiagonal(segment)) return;
    const vertical = isVertical(segment);
    if (!vertical && !isHorizontal(segment)) return;
    const coordinate = vertical ? segment.a[0] : segment.a[1];
    const span: readonly [number, number] = vertical
      ? [Math.min(segment.a[1], segment.b[1]), Math.max(segment.a[1], segment.b[1])]
      : [Math.min(segment.a[0], segment.b[0]), Math.max(segment.a[0], segment.b[0])];
    if (span[1] - span[0] < 2) return;
    const key = `${vertical ? "v" : "h"}:${coordinate.toFixed(2)}:${segment.status}`;
    const line: LogicalLine = {
      orientation: vertical ? "vertical" : "horizontal",
      coordinate,
      span,
      status: segment.status,
      segmentIndices: [index],
    };
    buckets.set(key, [...(buckets.get(key) ?? []), line]);
  });
  const merged: LogicalLine[] = [];
  for (const lines of buckets.values()) {
    const sorted = [...lines].sort((a, b) => a.span[0] - b.span[0]);
    let current = sorted[0]!;
    for (const line of sorted.slice(1)) {
      if (line.span[0] <= current.span[1] + MATCH_TOL) {
        current = {
          ...current,
          span: [current.span[0], Math.max(current.span[1], line.span[1])],
          segmentIndices: [...current.segmentIndices, ...line.segmentIndices],
        };
      } else {
        merged.push(current);
        current = line;
      }
    }
    merged.push(current);
  }
  return merged;
};

const spansMatch = (
  first: readonly [number, number],
  second: readonly [number, number],
  tolerance = MATCH_TOL,
): boolean =>
  Math.abs(first[0] - second[0]) <= tolerance
  && Math.abs(first[1] - second[1]) <= tolerance;

/**
 * Detect feature groups in one drawing. `bounds` is the view envelope;
 * lines lying on the envelope never join a group (they belong to the
 * body outline, and moving/flipping them would change the silhouette).
 */
export const detectTfeFeatureGroups = (
  segments: readonly TfeTaggedSegment[],
  bounds: { readonly min: Vec2; readonly max: Vec2 },
): readonly TfeFeatureGroup[] => {
  const groups: TfeFeatureGroup[] = [];
  const used = new Set<number>();
  const accept = (group: TfeFeatureGroup): boolean => {
    if (group.segmentIndices.some((index) => used.has(index))) return false;
    for (const index of group.segmentIndices) used.add(index);
    groups.push(group);
    return true;
  };

  for (const group of circleGroups(segments)) accept(group);

  const lines = logicalLines(segments).filter((line) => {
    // Exclude envelope lines: constant coordinate on the bound.
    const boundMin = line.orientation === "vertical" ? bounds.min[0] : bounds.min[1];
    const boundMax = line.orientation === "vertical" ? bounds.max[0] : bounds.max[1];
    return Math.abs(line.coordinate - boundMin) > MATCH_TOL
      && Math.abs(line.coordinate - boundMax) > MATCH_TOL;
  });
  const verticals = lines.filter(({ orientation }) => orientation === "vertical");
  const horizontals = lines.filter(({ orientation }) => orientation === "horizontal");

  // Rectangles first: a box feature's four sides outrank its pairs.
  for (const left of verticals) {
    for (const right of verticals) {
      if (right.coordinate - left.coordinate < 6) continue;
      if (!spansMatch(left.span, right.span)) continue;
      if (left.status !== right.status) continue;
      const sides = horizontals.filter((line) =>
        line.status === left.status
        && spansMatch(line.span, [left.coordinate, right.coordinate])
        && (Math.abs(line.coordinate - left.span[0]) <= MATCH_TOL
          || Math.abs(line.coordinate - left.span[1]) <= MATCH_TOL));
      const hasBottom = sides.some((line) =>
        Math.abs(line.coordinate - left.span[0]) <= MATCH_TOL);
      const hasTop = sides.some((line) =>
        Math.abs(line.coordinate - left.span[1]) <= MATCH_TOL);
      if (!hasBottom || !hasTop) continue;
      accept(makeGroup("rectangle", segments, [
        ...left.segmentIndices,
        ...right.segmentIndices,
        ...sides.flatMap(({ segmentIndices }) => segmentIndices),
      ]));
    }
  }

  // Parallel pairs (cylinder walls / pocket walls), capped pairs first.
  interface PairCandidate {
    readonly group: TfeFeatureGroup;
    readonly capped: boolean;
  }
  const pairCandidates: PairCandidate[] = [];
  for (const orientation of ["vertical", "horizontal"] as const) {
    const pool = orientation === "vertical" ? verticals : horizontals;
    const perpendicular = orientation === "vertical" ? horizontals : verticals;
    for (const first of pool) {
      for (const second of pool) {
        const separation = second.coordinate - first.coordinate;
        if (separation < 6 || separation > 48) continue;
        // Mixed-status pairs are kept: one wall flipped solid<->dashed
        // is exactly the visibility error the solver must refute, and
        // it can only see the pair if detection does not require the
        // two walls to agree.
        if (!spansMatch(first.span, second.span)) continue;
        if (first.span[1] - first.span[0] < 6) continue;
        const caps = perpendicular.filter((line) =>
          line.span[0] <= first.coordinate + MATCH_TOL
          && line.span[1] >= second.coordinate - MATCH_TOL
          && (Math.abs(line.coordinate - first.span[0]) <= MATCH_TOL
            || Math.abs(line.coordinate - first.span[1]) <= MATCH_TOL));
        pairCandidates.push({
          capped: caps.length > 0,
          group: makeGroup("pair", segments, [
            ...first.segmentIndices,
            ...second.segmentIndices,
            ...caps.flatMap(({ segmentIndices }) => segmentIndices),
          ], {
            orientation,
            separation,
            span: first.span,
          }),
        });
      }
    }
  }
  pairCandidates.sort((a, b) =>
    Number(b.capped) - Number(a.capped)
    || (a.group.separation ?? 0) - (b.group.separation ?? 0));
  for (const { group } of pairCandidates) accept(group);

  return groups;
};
