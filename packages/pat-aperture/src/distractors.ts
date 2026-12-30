import {
  createRandomSource,
  EPS,
  type RandomSource,
  type Vec2,
} from "@manipat/core";
import {
  canonicalizeSilhouette,
  mapSilhouette,
  signedPolygonArea,
  silhouetteFingerprint,
  type CanonicalSection2D,
} from "@manipat/geometry";
import { apertureCanContain, silhouetteEquivalent } from "./solver.js";
import {
  MIN_SILHOUETTE_AREA_RATIO,
  MIN_SILHOUETTE_COMPONENT_AREA_RATIO,
  MIN_SILHOUETTE_FACING_WIDTH_RATIO,
  type ApertureDistractorKind,
  type ApertureDistractorReason,
} from "./types.js";

/**
 * Semantic Aperture distractors (batch 4, audit §6.1/§9, Research §5.3/§5.4).
 *
 * Real Keyhole distractors are single-parameter near misses of the correct
 * outline: a protrusion added or removed, a feature shifted, one proportion
 * (base width, top width, overall width/height, protrusion length, notch
 * depth) perturbed, or the object's true silhouette from a non-principal
 * axis. The previous generator instead picked the candidates *farthest* from
 * the correct outline (greedy maximin), which made distractors eliminable at
 * a glance; selection here prefers near misses in a target contour-distance
 * band with diverse semantic kinds.
 *
 * Rotation/mirror variants of the correct silhouette are never generated:
 * under the 2026-12-30 equivalence decision they are correct openings.
 * Every candidate must additionally prove, via the batch-2 solver geometry,
 * that it neither is congruent to nor can contain any principal projection
 * (a containing opening is a second defensible answer). That containment
 * rule shapes two families:
 *
 * - "protrusion-added" / concavity-filled outlines are supersets of the
 *   correct outline, so at full size the object would fit through them.
 *   They are therefore presented on a slightly shrunk outline (single
 *   semantic error — the extra feature — at a wrong overall size), and the
 *   containment check still has the final say.
 * - "non-principal-silhouette" candidates are real silhouettes of the same
 *   object from off-axis directions supplied by the generator; many contain
 *   a principal projection (diagonal extents are larger) and are rejected
 *   by the same check. Only proven non-equivalent, non-containing ones are
 *   admitted.
 *
 * Candidates must also clear the silhouette quality floor (types.ts):
 * no near-zero-width slits, no pure rectangles, no slivers or specks.
 */

export interface ApertureDistractor {
  readonly silhouette: CanonicalSection2D;
  readonly fingerprint: string;
  readonly reason: ApertureDistractorReason;
  readonly kind: ApertureDistractorKind;
}

export interface NonPrincipalSilhouette {
  readonly silhouette: CanonicalSection2D;
  /** Rotation (degrees XYZ) applied to the solid before projecting. */
  readonly axisDegrees: readonly [number, number, number];
}

export interface ApertureDistractorOptions {
  /** True off-axis silhouettes of the object, if the caller computed them. */
  readonly nonPrincipalSilhouettes?: readonly NonPrincipalSilhouette[];
  /** Seeded randomness for parameter jitter; defaults to a fingerprint seed. */
  readonly random?: RandomSource;
}

interface Candidate {
  readonly silhouette: CanonicalSection2D;
  readonly reason: ApertureDistractorReason;
  readonly kind: ApertureDistractorKind;
  readonly fallback?: boolean;
}

// ---------------------------------------------------------------------------
// Silhouette quality metrics / floor
// ---------------------------------------------------------------------------

export interface SilhouetteQualityMetrics {
  readonly diameter: number;
  readonly area: number;
  /** Narrowest facing corridor (slit/tab/notch/gap width) over diameter. */
  readonly facingWidthRatio: number;
  /** Area over minimum-area bounding-rectangle area (rotation invariant). */
  readonly areaRatio: number;
  /** Smallest component area over total area (1 for a single component). */
  readonly minComponentAreaRatio: number;
  readonly isRectangleLike: boolean;
}

const cleanCollinear = (polygon: readonly Vec2[], tolerance: number): readonly Vec2[] => {
  let points = polygon.filter((point, index) => {
    const previous = polygon[(index - 1 + polygon.length) % polygon.length];
    return previous === undefined
      || Math.hypot(point[0] - previous[0], point[1] - previous[1]) > tolerance;
  });
  let changed = true;
  while (changed && points.length > 3) {
    changed = false;
    const kept: Vec2[] = [];
    for (let index = 0; index < points.length; index += 1) {
      const previous = points[(index - 1 + points.length) % points.length]!;
      const point = points[index]!;
      const next = points[(index + 1) % points.length]!;
      const dx = next[0] - previous[0];
      const dy = next[1] - previous[1];
      const length = Math.hypot(dx, dy);
      const distance = length <= 0
        ? Math.hypot(point[0] - previous[0], point[1] - previous[1])
        : Math.abs((point[0] - previous[0]) * dy - (point[1] - previous[1]) * dx) / length;
      if (distance <= tolerance) changed = true;
      else kept.push(point);
    }
    if (kept.length >= 3) points = kept;
    else break;
  }
  return points;
};

interface SilhouetteEdge {
  readonly polygonIndex: number;
  readonly edgeIndex: number;
  readonly polygonLength: number;
  readonly a: Vec2;
  readonly b: Vec2;
}

const silhouetteEdges = (silhouette: CanonicalSection2D): readonly SilhouetteEdge[] =>
  silhouette.polygons.flatMap((polygon, polygonIndex) =>
    polygon.map((a, edgeIndex) => ({
      polygonIndex,
      edgeIndex,
      polygonLength: polygon.length,
      a,
      b: polygon[(edgeIndex + 1) % polygon.length]!,
    })));

/**
 * Narrowest "facing" corridor in the outline: the perpendicular distance
 * between two roughly parallel boundary edges whose projections overlap
 * substantially. This is the width of a slit, a tab, a notch, a neck, or
 * the gap between disjoint components — the features that collapse to a
 * hairline in fork/bridge silhouettes (audit §6.1). Vertex-to-edge distance
 * is not usable for this: arc chords and acute corners make it near zero
 * on perfectly legible outlines. Returns Infinity when no facing pair
 * exists (e.g. a triangle).
 */
const minFacingWidth = (silhouette: CanonicalSection2D): number => {
  const edges = silhouetteEdges(silhouette);
  let best = Number.POSITIVE_INFINITY;
  for (let first = 0; first < edges.length; first += 1) {
    for (let second = first + 1; second < edges.length; second += 1) {
      const a = edges[first]!;
      const b = edges[second]!;
      if (a.polygonIndex === b.polygonIndex) {
        const gap = Math.abs(a.edgeIndex - b.edgeIndex);
        if (gap === 1 || gap === a.polygonLength - 1) continue;
      }
      const directionA: Vec2 = [a.b[0] - a.a[0], a.b[1] - a.a[1]];
      const directionB: Vec2 = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
      const lengthA = Math.hypot(directionA[0], directionA[1]);
      const lengthB = Math.hypot(directionB[0], directionB[1]);
      if (lengthA < 1e-9 || lengthB < 1e-9) continue;
      const cosine = Math.abs(
        (directionA[0] * directionB[0] + directionA[1] * directionB[1])
        / (lengthA * lengthB),
      );
      if (cosine < 0.86) continue;
      const unitX = directionA[0] / lengthA;
      const unitY = directionA[1] / lengthA;
      const project = (point: Vec2): number =>
        (point[0] - a.a[0]) * unitX + (point[1] - a.a[1]) * unitY;
      const projectedB0 = project(b.a);
      const projectedB1 = project(b.b);
      const overlap = Math.min(lengthA, Math.max(projectedB0, projectedB1))
        - Math.max(0, Math.min(projectedB0, projectedB1));
      if (overlap < 0.4 * Math.min(lengthA, lengthB) || overlap < 2) continue;
      const midpointB: Vec2 = [(b.a[0] + b.b[0]) / 2, (b.a[1] + b.b[1]) / 2];
      const width = Math.abs(
        (midpointB[0] - a.a[0]) * -unitY + (midpointB[1] - a.a[1]) * unitX,
      );
      best = Math.min(best, width);
    }
  }
  return best;
};

const isRectangleLike = (silhouette: CanonicalSection2D): boolean => {
  if (silhouette.polygons.length !== 1) return false;
  const polygon = cleanCollinear(silhouette.polygons[0]!, 1e-4);
  if (polygon.length !== 4) return false;
  for (let index = 0; index < 4; index += 1) {
    const previous = polygon[(index + 3) % 4]!;
    const point = polygon[index]!;
    const next = polygon[(index + 1) % 4]!;
    const incoming: Vec2 = [point[0] - previous[0], point[1] - previous[1]];
    const outgoing: Vec2 = [next[0] - point[0], next[1] - point[1]];
    const cosine = (incoming[0] * outgoing[0] + incoming[1] * outgoing[1])
      / (Math.hypot(incoming[0], incoming[1]) * Math.hypot(outgoing[0], outgoing[1]) || 1);
    if (Math.abs(cosine) > 0.05) return false;
  }
  return true;
};

const convexHull = (points: readonly Vec2[]): readonly Vec2[] => {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const unique = sorted.filter((point, index) =>
    index === 0 || point[0] !== sorted[index - 1]![0] || point[1] !== sorted[index - 1]![1]);
  if (unique.length <= 2) return unique;
  const cross = (o: Vec2, a: Vec2, b: Vec2): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const point of unique) {
    while (lower.length >= 2
      && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: Vec2[] = [];
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const point = unique[index]!;
    while (upper.length >= 2
      && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
};

/**
 * Area of the minimum-area bounding rectangle (rotating calipers over hull
 * edge directions). Axis-aligned bounding-box area is not rotation
 * invariant, and choices are presented rotated, so the quality floor's
 * area ratio is measured against this instead.
 */
const minBoundingRectangleArea = (silhouette: CanonicalSection2D): number => {
  const hull = convexHull(silhouette.polygons.flatMap((polygon) => polygon));
  if (hull.length < 3) return 0;
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < hull.length; index += 1) {
    const a = hull[index]!;
    const b = hull[(index + 1) % hull.length]!;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const [x, y] of hull) {
      const rotatedX = x * cos - y * sin;
      const rotatedY = x * sin + y * cos;
      minX = Math.min(minX, rotatedX);
      maxX = Math.max(maxX, rotatedX);
      minY = Math.min(minY, rotatedY);
      maxY = Math.max(maxY, rotatedY);
    }
    best = Math.min(best, (maxX - minX) * (maxY - minY));
  }
  return best;
};

export const silhouetteQualityMetrics = (
  silhouette: CanonicalSection2D,
): SilhouetteQualityMetrics => {
  const points = silhouette.polygons.flatMap((polygon) => polygon);
  let diameter = 0;
  for (const a of points) {
    for (const b of points) {
      diameter = Math.max(diameter, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
  }
  const componentAreas = silhouette.polygons.map((polygon) =>
    Math.abs(signedPolygonArea(polygon)));
  const area = componentAreas.reduce((sum, value) => sum + value, 0);
  const rectangleArea = minBoundingRectangleArea(silhouette);
  return {
    diameter,
    area,
    facingWidthRatio: diameter > 0 ? minFacingWidth(silhouette) / diameter : 0,
    areaRatio: rectangleArea > 0 ? area / rectangleArea : 0,
    minComponentAreaRatio: area > 0
      ? Math.min(...componentAreas) / area
      : 0,
    isRectangleLike: isRectangleLike(silhouette),
  };
};

/** Whether a silhouette clears the batch-4 quality floor (see types.ts). */
export const passesSilhouetteQualityFloor = (
  silhouette: CanonicalSection2D,
): boolean => {
  const metrics = silhouetteQualityMetrics(silhouette);
  return metrics.area > EPS.area
    && !metrics.isRectangleLike
    && metrics.facingWidthRatio >= MIN_SILHOUETTE_FACING_WIDTH_RATIO
    && metrics.areaRatio >= MIN_SILHOUETTE_AREA_RATIO
    && metrics.minComponentAreaRatio >= MIN_SILHOUETTE_COMPONENT_AREA_RATIO;
};

// ---------------------------------------------------------------------------
// Separation between two outlines
// ---------------------------------------------------------------------------

const pointDistance = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const contourDistance = (
  first: CanonicalSection2D,
  second: CanonicalSection2D,
): number => {
  // Vertices of every disjoint component participate, not just the largest.
  const a = first.polygons.flatMap((polygon) => polygon);
  const b = second.polygons.flatMap((polygon) => polygon);
  if (a.length === 0 || b.length === 0) return Number.POSITIVE_INFINITY;
  const scale = Math.max(
    first.bounds.max[0] - first.bounds.min[0],
    first.bounds.max[1] - first.bounds.min[1],
    second.bounds.max[0] - second.bounds.min[0],
    second.bounds.max[1] - second.bounds.min[1],
    EPS.length,
  );
  const directed = (source: readonly Vec2[], target: readonly Vec2[]): number =>
    Math.max(...source.map((point) =>
      Math.min(...target.map((candidate) => pointDistance(point, candidate))))) / scale;
  return Math.max(directed(a, b), directed(b, a));
};

/**
 * Whether two outlines differ enough for a student to tell them apart at
 * exam scale. Vertex-count difference alone no longer counts (audit §6.1:
 * a near-identical outline with one extra collinear vertex passed).
 */
export const meaningfullyDifferent = (
  first: CanonicalSection2D,
  second: CanonicalSection2D,
): boolean => {
  const firstWidth = first.bounds.max[0] - first.bounds.min[0];
  const firstHeight = first.bounds.max[1] - first.bounds.min[1];
  const secondWidth = second.bounds.max[0] - second.bounds.min[0];
  const secondHeight = second.bounds.max[1] - second.bounds.min[1];
  const widthDifference = Math.abs(secondWidth - firstWidth)
    / Math.max(firstWidth, secondWidth, EPS.length);
  const heightDifference = Math.abs(secondHeight - firstHeight)
    / Math.max(firstHeight, secondHeight, EPS.length);
  if (widthDifference >= 0.04 || heightDifference >= 0.04) return true;
  if (first.polygons.length !== second.polygons.length) {
    const firstArea = silhouetteQualityMetrics(first).area;
    const secondArea = silhouetteQualityMetrics(second).area;
    if (Math.abs(secondArea - firstArea) / Math.max(firstArea, secondArea, EPS.area) >= 0.04) {
      return true;
    }
  }
  return contourDistance(first, second) >= 0.035;
};

// ---------------------------------------------------------------------------
// Outline mutations (largest component; disjoint components preserved)
// ---------------------------------------------------------------------------

const centerOf = (silhouette: CanonicalSection2D): Vec2 => [
  (silhouette.bounds.min[0] + silhouette.bounds.max[0]) / 2,
  (silhouette.bounds.min[1] + silhouette.bounds.max[1]) / 2,
];

const scaleAroundCenter = (
  silhouette: CanonicalSection2D,
  sx: number,
  sy: number,
): CanonicalSection2D => {
  const [cx, cy] = centerOf(silhouette);
  return mapSilhouette(silhouette, ([x, y]): Vec2 => [
    cx + (x - cx) * sx,
    cy + (y - cy) * sy,
  ]);
};

/**
 * Replaces the largest component, preserving any disjoint components: a
 * mutation of a two-block opening must not delete the second block
 * (audit P0-9).
 */
const withOuterPolygon = (
  silhouette: CanonicalSection2D,
  polygon: readonly Vec2[],
): CanonicalSection2D => canonicalizeSilhouette({
  polygons: [polygon, ...silhouette.polygons.slice(1)],
  bounds: silhouette.bounds,
});

const polygonCentroid = (polygon: readonly Vec2[]): Vec2 => [
  polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
  polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
];

const edgeLengths = (polygon: readonly Vec2[]): readonly number[] =>
  polygon.map((point, index) => {
    const next = polygon[(index + 1) % polygon.length]!;
    return Math.hypot(next[0] - point[0], next[1] - point[1]);
  });

const longestEdgeIndices = (polygon: readonly Vec2[], count: number): readonly number[] =>
  edgeLengths(polygon)
    .map((length, index) => ({ length, index }))
    .sort((a, b) => b.length - a.length)
    .slice(0, count)
    .map(({ index }) => index);

/** Adds a rectangular tab (extra protrusion) outward from one edge. */
const addTab = (
  silhouette: CanonicalSection2D,
  edgeIndex: number,
  startFraction: number,
  widthFraction: number,
  height: number,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 3) return silhouette;
  const a = polygon[edgeIndex % polygon.length]!;
  const b = polygon[(edgeIndex + 1) % polygon.length]!;
  const edge: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(edge[0], edge[1]);
  if (length < 1e-9) return silhouette;
  // Canonical polygons are CCW (positive signed area): outward is right of
  // the edge direction. Flip for CW input so the tab always points out.
  const orientation = signedPolygonArea(polygon) >= 0 ? 1 : -1;
  const outward: Vec2 = [
    orientation * edge[1] / length * height,
    orientation * -edge[0] / length * height,
  ];
  const at = (fraction: number): Vec2 => [
    a[0] + edge[0] * fraction,
    a[1] + edge[1] * fraction,
  ];
  const p1 = at(startFraction);
  const p4 = at(startFraction + widthFraction);
  const changed = [...polygon];
  changed.splice(
    (edgeIndex % polygon.length) + 1,
    0,
    p1,
    [p1[0] + outward[0], p1[1] + outward[1]],
    [p4[0] + outward[0], p4[1] + outward[1]],
    p4,
  );
  return withOuterPolygon(silhouette, changed);
};

/** Cuts off a convex vertex (protrusion removed / shortened). */
const truncateVertex = (
  silhouette: CanonicalSection2D,
  vertexIndex: number,
  fraction: number,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 4) return silhouette;
  const index = vertexIndex % polygon.length;
  const vertex = polygon[index]!;
  const previous = polygon[(index - 1 + polygon.length) % polygon.length]!;
  const next = polygon[(index + 1) % polygon.length]!;
  const towardPrevious: Vec2 = [
    vertex[0] + (previous[0] - vertex[0]) * fraction,
    vertex[1] + (previous[1] - vertex[1]) * fraction,
  ];
  const towardNext: Vec2 = [
    vertex[0] + (next[0] - vertex[0]) * fraction,
    vertex[1] + (next[1] - vertex[1]) * fraction,
  ];
  const changed = [
    ...polygon.slice(0, index),
    towardPrevious,
    towardNext,
    ...polygon.slice(index + 1),
  ];
  return withOuterPolygon(silhouette, changed);
};

/** Reflex (concave) vertex indices of a polygon, most concave first. */
const reflexVertexIndices = (polygon: readonly Vec2[]): readonly number[] => {
  const orientation = signedPolygonArea(polygon) >= 0 ? 1 : -1;
  return polygon
    .map((point, index) => {
      const previous = polygon[(index - 1 + polygon.length) % polygon.length]!;
      const next = polygon[(index + 1) % polygon.length]!;
      const cross = (point[0] - previous[0]) * (next[1] - point[1])
        - (point[1] - previous[1]) * (next[0] - point[0]);
      return { index, concavity: -orientation * cross };
    })
    .filter(({ concavity }) => concavity > 0)
    .sort((a, b) => b.concavity - a.concavity)
    .map(({ index }) => index);
};

/** Fills a concavity by removing its reflex vertex (notch omitted). */
const fillConcavity = (
  silhouette: CanonicalSection2D,
  vertexIndex: number,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 5) return silhouette;
  const changed = polygon.filter((_, index) => index !== vertexIndex % polygon.length);
  return withOuterPolygon(silhouette, changed);
};

/** Moves one vertex radially relative to the polygon centroid. */
const moveVertexRadially = (
  silhouette: CanonicalSection2D,
  vertexIndex: number,
  factor: number,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 3) return silhouette;
  const center = polygonCentroid(polygon);
  const changed = polygon.map((point, index): Vec2 =>
    index === vertexIndex % polygon.length
      ? [
        center[0] + (point[0] - center[0]) * factor,
        center[1] + (point[1] - center[1]) * factor,
      ]
      : point);
  return withOuterPolygon(silhouette, changed);
};

const extremeVertexIndex = (polygon: readonly Vec2[]): number => {
  const center = polygonCentroid(polygon);
  let chosen = 0;
  let best = -1;
  polygon.forEach(([x, y], index) => {
    const distance = Math.hypot(x - center[0], y - center[1]);
    if (distance > best) {
      best = distance;
      chosen = index;
    }
  });
  return chosen;
};

/**
 * Shifts one feature band sideways: vertices strictly beyond `threshold`
 * on `bandAxis` translate by `amount` along the other axis. The threshold
 * sits at a reflex-vertex level when one exists, so the shifted part reads
 * as a distinct feature (boss/step) rather than a shear of the whole shape.
 */
const shiftFeatureBand = (
  silhouette: CanonicalSection2D,
  bandAxis: 0 | 1,
  threshold: number,
  amount: number,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 4) return silhouette;
  const shifted = polygon.filter((point) => point[bandAxis] > threshold).length;
  if (shifted === 0 || shifted === polygon.length) return silhouette;
  const changed = polygon.map((point): Vec2 => {
    if (point[bandAxis] <= threshold) return point;
    return bandAxis === 1
      ? [point[0] + amount, point[1]]
      : [point[0], point[1] + amount];
  });
  return withOuterPolygon(silhouette, changed);
};

/**
 * Perturbs one proportion parameter: the width of the top (or bottom) band
 * of the outline — the eruditionprep example's "top width / base width /
 * protrusion amount" near misses. Vertices beyond the threshold scale
 * toward/away from the outline's centre line on that axis.
 */
const scaleFeatureBand = (
  silhouette: CanonicalSection2D,
  band: "top" | "bottom" | "left" | "right",
  threshold: number,
  factor: number,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 4) return silhouette;
  const [cx, cy] = centerOf(silhouette);
  const inBand = (point: Vec2): boolean => {
    switch (band) {
      case "top": return point[1] > threshold;
      case "bottom": return point[1] < threshold;
      case "left": return point[0] < threshold;
      case "right": return point[0] > threshold;
      default: return band satisfies never;
    }
  };
  const count = polygon.filter(inBand).length;
  if (count === 0 || count === polygon.length) return silhouette;
  const changed = polygon.map((point): Vec2 => {
    if (!inBand(point)) return point;
    return band === "top" || band === "bottom"
      ? [cx + (point[0] - cx) * factor, point[1]]
      : [point[0], cy + (point[1] - cy) * factor];
  });
  return withOuterPolygon(silhouette, changed);
};

const addNotch = (silhouette: CanonicalSection2D, depthFactor: number): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 3) return silhouette;
  const index = longestEdgeIndices(polygon, 1)[0] ?? 0;
  const a = polygon[index]!;
  const b = polygon[(index + 1) % polygon.length]!;
  const midpoint: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const center = polygonCentroid(polygon);
  const towardCenter: Vec2 = [center[0] - midpoint[0], center[1] - midpoint[1]];
  const magnitude = Math.hypot(towardCenter[0], towardCenter[1]);
  if (magnitude < 1e-9) return silhouette;
  const edgeLength = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const notch: Vec2 = [
    midpoint[0] + towardCenter[0] / magnitude * edgeLength * depthFactor,
    midpoint[1] + towardCenter[1] / magnitude * edgeLength * depthFactor,
  ];
  const changed = [...polygon];
  changed.splice(index + 1, 0, notch);
  return withOuterPolygon(silhouette, changed);
};

// ---------------------------------------------------------------------------
// Candidate construction
// ---------------------------------------------------------------------------

const candidate = (
  silhouette: CanonicalSection2D,
  kind: ApertureDistractorKind,
  reason: ApertureDistractorReason,
  fallback = false,
): Candidate => ({
  silhouette,
  kind,
  reason: {
    ...reason,
    details: { ...reason.details, kind },
  },
  ...(fallback ? { fallback: true } : {}),
});

/**
 * Builds the (unfiltered) semantic candidate pool for a correct silhouette.
 * Exported for oracle tests: admission (equivalence/containment/quality
 * floor) is applied by `generateApertureDistractors`, not here, so tests
 * can inspect e.g. why a full-size protrusion-added outline is rejected.
 */
export const semanticDistractorCandidates = (
  correct: CanonicalSection2D,
  validPrincipalProjections: readonly CanonicalSection2D[] = [correct],
  options: ApertureDistractorOptions = {},
): readonly Candidate[] => {
  const random = options.random
    ?? createRandomSource(`aperture-distractors:${silhouetteFingerprint(correct)}`);
  const polygon = correct.polygons[0] ?? [];
  const width = correct.bounds.max[0] - correct.bounds.min[0];
  const height = correct.bounds.max[1] - correct.bounds.min[1];
  const diameter = Math.max(width, height);
  const candidates: Candidate[] = [];

  // Non-principal true silhouettes first: scarcest family, and admission
  // (equivalence + containment) rejects most of them.
  for (const { silhouette, axisDegrees } of options.nonPrincipalSilhouettes ?? []) {
    candidates.push(candidate(silhouette, "non-principal-silhouette", {
      type: "non-principal-silhouette",
      details: { axisDegrees: [...axisDegrees] },
    }));
  }

  // Protrusion added: extra tab on a long edge, on a slightly shrunk
  // outline so the object cannot simply fit through the larger opening.
  for (const edgeIndex of longestEdgeIndices(polygon, 2)) {
    const tabHeight = diameter * random.float(0.1, 0.16);
    const shrunk = scaleAroundCenter(correct, 0.9, 0.9);
    candidates.push(candidate(
      addTab(shrunk, edgeIndex, random.float(0.2, 0.35), random.float(0.3, 0.45), tabHeight),
      "protrusion-added",
      {
        type: "extra-feature",
        details: { mutation: "extra-tab", edgeIndex, outlineScale: 0.9 },
      },
    ));
  }

  // Protrusion removed: truncate the most extreme vertex; fill a notch.
  if (polygon.length >= 4) {
    const extreme = extremeVertexIndex(polygon);
    candidates.push(candidate(
      truncateVertex(correct, extreme, random.float(0.4, 0.55)),
      "protrusion-removed",
      { type: "missing-feature", details: { mutation: "truncated-protrusion" } },
    ));
    const reflex = reflexVertexIndices(polygon);
    if (reflex.length > 0) {
      const shrunk = scaleAroundCenter(correct, 0.9, 0.9);
      candidates.push(candidate(
        fillConcavity(shrunk, reflex[0]!),
        "protrusion-removed",
        {
          type: "missing-feature",
          details: { mutation: "filled-concavity", outlineScale: 0.9 },
        },
      ));
      // Notch depth as a single proportion parameter (deeper / shallower).
      for (const factor of [0.78, 1.18]) {
        candidates.push(candidate(
          moveVertexRadially(correct, reflex[0]!, factor),
          "single-parameter-proportion",
          {
            type: "wrong-concavity",
            details: { parameter: "notch-depth", factor },
          },
        ));
      }
    }
    // Protrusion length as a single proportion parameter.
    for (const factor of [0.84, 1.11]) {
      candidates.push(candidate(
        moveVertexRadially(correct, extreme, factor),
        "single-parameter-proportion",
        {
          type: factor < 1 ? "too-narrow" : "too-wide",
          details: { parameter: "protrusion-length", factor },
        },
      ));
    }
  }

  // Feature shift: band beyond a reflex level (or a quantile) moves sideways.
  const reflex = reflexVertexIndices(polygon);
  const bandThreshold = (axis: 0 | 1): number => {
    const reflexPoint = reflex
      .map((index) => polygon[index])
      .find((point) => point !== undefined);
    if (reflexPoint !== undefined) return reflexPoint[axis];
    const min = axis === 0 ? correct.bounds.min[0] : correct.bounds.min[1];
    const max = axis === 0 ? correct.bounds.max[0] : correct.bounds.max[1];
    return min + (max - min) * 0.62;
  };
  for (const direction of [1, -1] as const) {
    candidates.push(candidate(
      shiftFeatureBand(correct, 1, bandThreshold(1), direction * width * random.float(0.09, 0.13)),
      "feature-shift",
      {
        type: "wrong-position",
        details: { mutation: "shift-upper-feature", direction },
      },
    ));
    candidates.push(candidate(
      shiftFeatureBand(correct, 0, bandThreshold(0), direction * height * random.float(0.09, 0.13)),
      "feature-shift",
      {
        type: "wrong-position",
        details: { mutation: "shift-side-feature", direction },
      },
    ));
  }

  // Single-parameter proportions: top width / base width / side height.
  const topThreshold = correct.bounds.min[1] + height * 0.62;
  const bottomThreshold = correct.bounds.min[1] + height * 0.38;
  const rightThreshold = correct.bounds.min[0] + width * 0.62;
  for (const [band, threshold, parameter] of [
    ["top", topThreshold, "top-width"],
    ["bottom", bottomThreshold, "base-width"],
    ["right", rightThreshold, "side-height"],
  ] as const) {
    for (const factor of [0.84, 1.13]) {
      candidates.push(candidate(
        scaleFeatureBand(correct, band, threshold, factor),
        "single-parameter-proportion",
        {
          type: factor < 1 ? "too-narrow" : "too-wide",
          details: { parameter, factor },
        },
      ));
    }
  }
  // Overall width / height, one axis at a time (same shape, wrong size).
  for (const [axis, factor] of [
    ["x", random.float(0.87, 0.91)],
    ["y", random.float(0.87, 0.91)],
    ["x", random.float(1.07, 1.1)],
    ["y", random.float(1.07, 1.1)],
  ] as const) {
    candidates.push(candidate(
      axis === "x"
        ? scaleAroundCenter(correct, factor, 1)
        : scaleAroundCenter(correct, 1, factor),
      "single-parameter-proportion",
      {
        type: factor < 1 ? "too-narrow" : "too-wide",
        details: { parameter: axis === "x" ? "overall-width" : "overall-height", factor },
      },
    ));
  }

  // Added concavity (notch where the object has none).
  candidates.push(candidate(
    addNotch(correct, random.float(0.18, 0.26)),
    "concavity",
    { type: "wrong-concavity", details: { mutation: "added-notch" } },
  ));

  // Another principal projection at a wrong size.
  for (const [index, projection] of validPrincipalProjections.entries()) {
    if (silhouetteFingerprint(projection) === silhouetteFingerprint(correct)) continue;
    const narrowWidth = index % 2 === 0;
    candidates.push(candidate(
      narrowWidth
        ? scaleAroundCenter(projection, 0.88, 0.97)
        : scaleAroundCenter(projection, 0.97, 0.87),
      "wrong-projection",
      {
        type: "wrong-projection",
        details: {
          sourceProjection: index,
          mutation: narrowWidth ? "too-small-width" : "too-small-height",
        },
      },
    ));
  }

  // Fallbacks: stronger single-axis shrinks, used only if the semantic
  // pool cannot fill the set (e.g. a near-rectangular correct outline).
  for (const [sx, sy] of [
    [0.8, 1],
    [1, 0.8],
    [0.85, 0.92],
    [0.92, 0.85],
    [0.86, 0.86],
    [0.76, 0.94],
    [0.94, 0.76],
  ] as const) {
    candidates.push(candidate(
      scaleAroundCenter(correct, sx, sy),
      "single-parameter-proportion",
      {
        type: "too-narrow",
        details: {
          parameter: sx === 1 ? "overall-height" : sy === 1 ? "overall-width" : "overall-size",
          factorX: sx,
          factorY: sy,
        },
      },
      true,
    ));
  }

  return candidates;
};

// ---------------------------------------------------------------------------
// Admission + near-miss selection
// ---------------------------------------------------------------------------

const segmentsIntersect = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean => {
  const orientation = (p: Vec2, q: Vec2, r: Vec2): number =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSegment = (p: Vec2, q: Vec2, r: Vec2): boolean =>
    q[0] >= Math.min(p[0], r[0]) - 1e-9 && q[0] <= Math.max(p[0], r[0]) + 1e-9
    && q[1] >= Math.min(p[1], r[1]) - 1e-9 && q[1] <= Math.max(p[1], r[1]) + 1e-9;
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  const sign = (value: number): number => (value > 1e-9 ? 1 : value < -1e-9 ? -1 : 0);
  if (sign(o1) !== sign(o2) && sign(o3) !== sign(o4)
    && sign(o1) !== 0 && sign(o3) !== 0) return true;
  return (sign(o1) === 0 && onSegment(a, c, b))
    || (sign(o2) === 0 && onSegment(a, d, b))
    || (sign(o3) === 0 && onSegment(c, a, d))
    || (sign(o4) === 0 && onSegment(c, b, d));
};

const pointInPolygon = (point: Vec2, polygon: readonly Vec2[]): boolean => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1;
    index < polygon.length;
    previous = index, index += 1) {
    const a = polygon[index]!;
    const b = polygon[previous]!;
    if ((a[1] > point[1]) !== (b[1] > point[1])
      && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
};

/** No self-intersection, and disjoint components stay disjoint. */
const isSimpleSilhouette = (silhouette: CanonicalSection2D): boolean => {
  const edges = silhouetteEdges(silhouette);
  for (let first = 0; first < edges.length; first += 1) {
    for (let second = first + 1; second < edges.length; second += 1) {
      const a = edges[first]!;
      const b = edges[second]!;
      if (a.polygonIndex === b.polygonIndex) {
        const gap = Math.abs(a.edgeIndex - b.edgeIndex);
        if (gap === 1 || gap === a.polygonLength - 1) continue;
      }
      if (segmentsIntersect(a.a, a.b, b.a, b.b)) return false;
    }
  }
  for (let first = 0; first < silhouette.polygons.length; first += 1) {
    for (let second = 0; second < silhouette.polygons.length; second += 1) {
      if (first === second) continue;
      const vertex = silhouette.polygons[first]?.[0];
      const other = silhouette.polygons[second];
      if (vertex !== undefined && other !== undefined && pointInPolygon(vertex, other)) {
        return false;
      }
    }
  }
  return true;
};

/**
 * Groups principal projections into rotation/mirror equivalence classes
 * (opposite directions are mirror images, so six directions collapse to
 * at most three classes). Containment admission only needs one
 * representative per class because `apertureCanContain` already searches
 * both reflection states.
 */
export const principalProjectionClasses = (
  projections: readonly CanonicalSection2D[],
): readonly CanonicalSection2D[] => {
  const classes: CanonicalSection2D[] = [];
  for (const projection of projections) {
    if (!classes.some((entry) => silhouetteEquivalent(entry, projection))) {
      classes.push(projection);
    }
  }
  return classes;
};

const admitCandidate = (
  entry: Candidate,
  correct: CanonicalSection2D,
  validPrincipalProjections: readonly CanonicalSection2D[],
  fingerprints: Set<string>,
): ApertureDistractor | undefined => {
  const fingerprint = silhouetteFingerprint(entry.silhouette);
  if (fingerprints.has(fingerprint)) return undefined;
  if (!isSimpleSilhouette(entry.silhouette)) return undefined;
  if (!passesSilhouetteQualityFloor(entry.silhouette)) return undefined;
  if (!meaningfullyDifferent(correct, entry.silhouette)) return undefined;
  // Reject any candidate the object could actually pass through: congruent
  // to a principal projection under rotation/reflection (subsumed by
  // containment), or able to contain one at some placement. Opposite
  // principal directions are mirror images, so checking the three stored
  // projections with reflection allowed covers all six directions. This is
  // also the proof obligation for non-principal-silhouette candidates.
  if (validPrincipalProjections.some((projection) =>
    apertureCanContain(entry.silhouette, projection))) return undefined;
  fingerprints.add(fingerprint);
  return { ...entry, fingerprint };
};

/** Near-miss desirability: contour distance in [0.04, 0.25] scores best. */
const closenessScore = (distance: number): number => {
  if (distance < 0.04) return distance / 0.04;
  if (distance <= 0.25) return 1;
  return Math.max(0, 1 - (distance - 0.25) / 0.25);
};

const selectDistractors = (
  admitted: readonly ApertureDistractor[],
  correct: CanonicalSection2D,
  count: number,
  jitter: ReadonlyMap<string, number>,
): ApertureDistractor[] => {
  const selected: ApertureDistractor[] = [];
  while (selected.length < count) {
    let best: ApertureDistractor | undefined;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const entry of admitted) {
      if (selected.includes(entry)) continue;
      if (selected.some(({ silhouette }) =>
        !meaningfullyDifferent(silhouette, entry.silhouette))) continue;
      // No two choices may be congruent under rotation/reflection, even if
      // their presented coordinates look well separated.
      if (selected.some(({ silhouette }) =>
        silhouetteEquivalent(silhouette, entry.silhouette))) continue;
      const kindNovel = selected.every(({ kind }) => kind !== entry.kind) ? 1 : 0;
      const score = kindNovel * 2
        + closenessScore(contourDistance(correct, entry.silhouette))
        + (entry.kind === "non-principal-silhouette" ? 0.5 : 0)
        + (jitter.get(entry.fingerprint) ?? 0);
      if (score > bestScore) {
        best = entry;
        bestScore = score;
      }
    }
    if (best === undefined) break;
    selected.push(best);
  }
  return selected;
};

/**
 * Produce coherent wrong openings and choose a pairwise-separated,
 * kind-diverse near-miss set. Throws when fewer than `count` candidates
 * survive admission (the seed is then rejected upstream).
 */
export const generateApertureDistractors = (
  correct: CanonicalSection2D,
  validPrincipalProjections: readonly CanonicalSection2D[] = [correct],
  count = 4,
  options: ApertureDistractorOptions = {},
): readonly ApertureDistractor[] => {
  const random = options.random
    ?? createRandomSource(`aperture-distractors:${silhouetteFingerprint(correct)}`);
  const candidates = semanticDistractorCandidates(correct, validPrincipalProjections, {
    ...options,
    random,
  });
  // Admit lazily in preference order (non-principal first, then near
  // misses, fallbacks last): containment admission is the expensive check,
  // and a dozen admitted candidates with several kinds is plenty to select
  // from. If selection cannot fill the set, admit more and retry.
  const kindRank = new Map<string, number>();
  const ordered = candidates
    .map((entry, index) => {
      const rank = kindRank.get(entry.kind) ?? 0;
      kindRank.set(entry.kind, rank + 1);
      return {
        entry,
        index,
        rank,
        distance: contourDistance(correct, entry.silhouette),
      };
    })
    .sort((a, b) => {
      const fallbackOrder = Number(a.entry.fallback ?? false)
        - Number(b.entry.fallback ?? false);
      if (fallbackOrder !== 0) return fallbackOrder;
      const nonPrincipalOrder = Number(b.entry.kind === "non-principal-silhouette")
        - Number(a.entry.kind === "non-principal-silhouette");
      if (nonPrincipalOrder !== 0) return nonPrincipalOrder;
      // Round-robin across kinds so a small admitted pool stays diverse.
      if (a.rank !== b.rank) return a.rank - b.rank;
      return closenessScore(b.distance) - closenessScore(a.distance) || a.index - b.index;
    })
    .map(({ entry }) => entry);

  const projectionClasses = principalProjectionClasses(validPrincipalProjections);
  const fingerprints = new Set([silhouetteFingerprint(correct)]);
  const admitted: ApertureDistractor[] = [];
  const jitter = new Map<string, number>();
  let cursor = 0;
  const admitMore = (targetAdmitted: number): void => {
    while (cursor < ordered.length && admitted.length < targetAdmitted) {
      const entry = ordered[cursor]!;
      cursor += 1;
      const distractor = admitCandidate(
        entry,
        correct,
        projectionClasses,
        fingerprints,
      );
      if (distractor !== undefined) {
        admitted.push(distractor);
        jitter.set(distractor.fingerprint, random.float(0, 0.05));
      }
    }
  };

  admitMore(9);
  let selected = selectDistractors(admitted, correct, count, jitter);
  if (selected.length < count) {
    admitMore(Number.POSITIVE_INFINITY);
    selected = selectDistractors(admitted, correct, count, jitter);
  }
  if (selected.length < count) {
    throw new Error(
      `Could not generate ${count} physically invalid, pairwise-separated aperture distractors`,
    );
  }
  return selected;
};
