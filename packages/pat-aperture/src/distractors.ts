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
import {
  APERTURE_DIFFICULTY_SPECS,
  type ApertureDifficultyBand,
  type ApertureDifficultySpec,
} from "./difficulty.js";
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
 *
 * Batch 5 (audit §6.1): perturbation magnitude and distractor
 * similarity are band-controlled (see difficulty.ts). Every candidate
 * draws its perturbation percentage from the band range, and selection
 * chooses the admitted set whose median centroid-aligned IoU similarity
 * to the correct outline lands in the band's similarity band — band 1
 * distractors are visibly different, band 5 distractors are
 * single-parameter near misses perturbed by 3-7%. There is no maximin
 * "least similar" step anywhere.
 */

export interface ApertureDistractor {
  readonly silhouette: CanonicalSection2D;
  readonly fingerprint: string;
  readonly reason: ApertureDistractorReason;
  readonly kind: ApertureDistractorKind;
  /** Centroid-aligned raster IoU with the correct outline, in [0, 1]. */
  readonly similarity: number;
  /**
   * Drawn perturbation magnitude in percent (band range, difficulty.ts),
   * or null for a true non-principal silhouette, which perturbs no
   * parameter.
   */
  readonly perturbationPct: number | null;
  /** True when this is a last-resort overall-size shrink (see below). */
  readonly fallback: boolean;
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
  /** Difficulty band controlling perturbation/similarity; defaults to 3. */
  readonly difficulty?: ApertureDifficultyBand;
}

interface Candidate {
  readonly silhouette: CanonicalSection2D;
  readonly reason: ApertureDistractorReason;
  readonly kind: ApertureDistractorKind;
  readonly perturbationPct: number | null;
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

/**
 * Outline complexity: cleaned vertex count plus twice the concavity
 * count, summed over disjoint components (a two-block silhouette is
 * genuinely more complex than its largest block alone, audit P0-9).
 * Collinear vertices are cleaned first so the measure is invariant
 * under presentation rotation (canonicalization may drop collinear
 * points when an outline is rotated) — generator target selection and
 * the validator therefore agree on the same number.
 */
export const silhouetteComplexity = (silhouette: CanonicalSection2D): number =>
  silhouette.polygons.reduce((sum, polygon) => {
    const cleaned = cleanCollinear(polygon, 1e-3);
    const orientation = signedPolygonArea(cleaned) >= 0 ? 1 : -1;
    let concavities = 0;
    for (let index = 0; index < cleaned.length; index += 1) {
      const previous = cleaned[(index - 1 + cleaned.length) % cleaned.length]!;
      const point = cleaned[index]!;
      const next = cleaned[(index + 1) % cleaned.length]!;
      const cross = (point[0] - previous[0]) * (next[1] - point[1])
        - (point[1] - previous[1]) * (next[0] - point[0]);
      if (-orientation * cross > 0) concavities += 1;
    }
    return sum + cleaned.length + concavities * 2;
  }, Math.max(0, silhouette.polygons.length - 1) * 4);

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
 * `minSeparation` is the band's contour-separation floor (difficulty.ts):
 * band 5 admits 3-7% perturbations, so its floor is lower, but a
 * sub-floor difference is still rejected as indistinguishable.
 */
export const meaningfullyDifferent = (
  first: CanonicalSection2D,
  second: CanonicalSection2D,
  minSeparation = 0.035,
): boolean => {
  const firstWidth = first.bounds.max[0] - first.bounds.min[0];
  const firstHeight = first.bounds.max[1] - first.bounds.min[1];
  const secondWidth = second.bounds.max[0] - second.bounds.min[0];
  const secondHeight = second.bounds.max[1] - second.bounds.min[1];
  const widthDifference = Math.abs(secondWidth - firstWidth)
    / Math.max(firstWidth, secondWidth, EPS.length);
  const heightDifference = Math.abs(secondHeight - firstHeight)
    / Math.max(firstHeight, secondHeight, EPS.length);
  if (widthDifference >= minSeparation || heightDifference >= minSeparation) return true;
  if (first.polygons.length !== second.polygons.length) {
    const firstArea = silhouetteQualityMetrics(first).area;
    const secondArea = silhouetteQualityMetrics(second).area;
    if (Math.abs(secondArea - firstArea) / Math.max(firstArea, secondArea, EPS.area)
      >= minSeparation) {
      return true;
    }
  }
  return contourDistance(first, second) >= minSeparation;
};

// ---------------------------------------------------------------------------
// Similarity (batch 5): centroid-aligned raster IoU
// ---------------------------------------------------------------------------

/** Area centroid over all components (signed-area weighted). */
export const silhouetteCentroid = (silhouette: CanonicalSection2D): Vec2 => {
  let totalArea = 0;
  let x = 0;
  let y = 0;
  for (const polygon of silhouette.polygons) {
    let crossSum = 0;
    let cx = 0;
    let cy = 0;
    for (let index = 0; index < polygon.length; index += 1) {
      const [x1, y1] = polygon[index]!;
      const [x2, y2] = polygon[(index + 1) % polygon.length]!;
      const cross = x1 * y2 - x2 * y1;
      crossSum += cross;
      cx += (x1 + x2) * cross;
      cy += (y1 + y2) * cross;
    }
    if (Math.abs(crossSum) < 1e-12) continue;
    const area = crossSum / 2;
    totalArea += area;
    x += (cx / (6 * area)) * area;
    y += (cy / (6 * area)) * area;
  }
  if (Math.abs(totalArea) < 1e-12) return centerOfSilhouette(silhouette);
  return [x / totalArea, y / totalArea];
};

const centerOfSilhouette = (silhouette: CanonicalSection2D): Vec2 => [
  (silhouette.bounds.min[0] + silhouette.bounds.max[0]) / 2,
  (silhouette.bounds.min[1] + silhouette.bounds.max[1]) / 2,
];

export interface SilhouetteSimilarity {
  /** Intersection over union of the two outlines, centroid-aligned. */
  readonly iou: number;
  /** Smaller area over larger area. */
  readonly areaRatio: number;
  /** Absolute difference in total vertex count. */
  readonly vertexCountDiff: number;
}

const SIMILARITY_GRID = 44;

/**
 * Scanline raster mask of a silhouette in a square frame of side
 * `extent` centred on its area centroid. Even-odd fill across all
 * components, so disjoint blocks and holes rasterize correctly.
 */
const rasterMask = (
  silhouette: CanonicalSection2D,
  extent: number,
): Uint8Array => {
  const mask = new Uint8Array(SIMILARITY_GRID * SIMILARITY_GRID);
  const [cx, cy] = silhouetteCentroid(silhouette);
  const cell = extent / SIMILARITY_GRID;
  const edges: Array<readonly [number, number, number, number]> = [];
  for (const polygon of silhouette.polygons) {
    for (let index = 0; index < polygon.length; index += 1) {
      const a = polygon[index]!;
      const b = polygon[(index + 1) % polygon.length]!;
      edges.push([a[0] - cx, a[1] - cy, b[0] - cx, b[1] - cy]);
    }
  }
  for (let row = 0; row < SIMILARITY_GRID; row += 1) {
    const y = -extent / 2 + (row + 0.5) * cell;
    const crossings: number[] = [];
    for (const [x1, y1, x2, y2] of edges) {
      if ((y1 > y) === (y2 > y)) continue;
      crossings.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
    crossings.sort((a, b) => a - b);
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      const from = Math.max(0, Math.floor((crossings[pair]! + extent / 2) / cell));
      const to = Math.min(
        SIMILARITY_GRID - 1,
        Math.ceil((crossings[pair + 1]! + extent / 2) / cell) - 1,
      );
      for (let column = from; column <= to; column += 1) {
        mask[row * SIMILARITY_GRID + column] = 1;
      }
    }
  }
  return mask;
};

/** Bounds diagonal: an upper bound on diameter, cheap enough for framing. */
const silhouetteDiameter = (silhouette: CanonicalSection2D): number => Math.hypot(
  silhouette.bounds.max[0] - silhouette.bounds.min[0],
  silhouette.bounds.max[1] - silhouette.bounds.min[1],
);

const silhouetteArea = (silhouette: CanonicalSection2D): number =>
  silhouette.polygons.reduce(
    (sum, polygon) => sum + Math.abs(signedPolygonArea(polygon)),
    0,
  );

/**
 * Similarity of two outlines as presented to a student who may rotate
 * the opening mentally: translation is factored out by centroid
 * alignment, rotation is *not* (callers compare outlines in the same
 * pre-presentation frame, or un-rotate by the recorded presentation
 * rotation first — the validator does the latter). Scale is not
 * factored out: a uniformly shrunk copy scores below 1, as it should,
 * because size is part of the aperture judgement.
 */
export const silhouetteSimilarity = (
  first: CanonicalSection2D,
  second: CanonicalSection2D,
): SilhouetteSimilarity => {
  const extent = Math.max(silhouetteDiameter(first), silhouetteDiameter(second), EPS.length)
    * 1.06;
  const maskA = rasterMask(first, extent);
  const maskB = rasterMask(second, extent);
  let intersection = 0;
  let union = 0;
  for (let index = 0; index < maskA.length; index += 1) {
    if (maskA[index] === 1 && maskB[index] === 1) intersection += 1;
    if (maskA[index] === 1 || maskB[index] === 1) union += 1;
  }
  const areaA = silhouetteArea(first);
  const areaB = silhouetteArea(second);
  const vertices = (silhouette: CanonicalSection2D): number =>
    silhouette.polygons.reduce((sum, polygon) => sum + polygon.length, 0);
  return {
    iou: union === 0 ? 0 : intersection / union,
    areaRatio: Math.max(areaA, areaB) <= 0
      ? 0
      : Math.min(areaA, areaB) / Math.max(areaA, areaB),
    vertexCountDiff: Math.abs(vertices(first) - vertices(second)),
  };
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

const addNotch = (
  silhouette: CanonicalSection2D,
  depthFactor: number,
  edgeRank = 0,
): CanonicalSection2D => {
  const polygon = silhouette.polygons[0];
  if (polygon === undefined || polygon.length < 3) return silhouette;
  const index = longestEdgeIndices(polygon, edgeRank + 1)[edgeRank] ?? 0;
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

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

const candidate = (
  silhouette: CanonicalSection2D,
  kind: ApertureDistractorKind,
  reason: ApertureDistractorReason,
  perturbationPct: number | null,
  fallback = false,
): Candidate => ({
  silhouette,
  kind,
  perturbationPct,
  reason: {
    ...reason,
    details: {
      ...reason.details,
      kind,
      perturbationPct,
      ...(fallback ? { fallback: true } : {}),
    },
  },
  ...(fallback ? { fallback: true } : {}),
});

/**
 * Builds the (unfiltered) semantic candidate pool for a correct silhouette.
 * Exported for oracle tests: admission (equivalence/containment/quality
 * floor) is applied by `generateApertureDistractors`, not here, so tests
 * can inspect e.g. why a full-size protrusion-added outline is rejected.
 *
 * Batch 5: each candidate draws its perturbation percentage from the
 * band's range (difficulty.ts) and the geometric effect is scaled from
 * it per kind — a band-5 single-parameter candidate perturbs one
 * proportion by 3-7%, a band-1 candidate by 20-30%. The drawn
 * percentage is recorded on the candidate and in `reason.details`.
 */
export const semanticDistractorCandidates = (
  correct: CanonicalSection2D,
  validPrincipalProjections: readonly CanonicalSection2D[] = [correct],
  options: ApertureDistractorOptions = {},
): readonly Candidate[] => {
  const random = options.random
    ?? createRandomSource(`aperture-distractors:${silhouetteFingerprint(correct)}`);
  const spec = APERTURE_DIFFICULTY_SPECS[options.difficulty ?? 3];
  const [perturbationMin, perturbationMax] = spec.perturbationPctRange;
  /** Drawn perturbation as a fraction, with the recorded percentage. */
  const drawPerturbation = (): { fraction: number; pct: number } => {
    const pct = random.float(perturbationMin, perturbationMax);
    return { fraction: pct / 100, pct };
  };
  const polygon = correct.polygons[0] ?? [];
  const width = correct.bounds.max[0] - correct.bounds.min[0];
  const height = correct.bounds.max[1] - correct.bounds.min[1];
  const diameter = Math.max(width, height);
  const candidates: Candidate[] = [];

  // Non-principal true silhouettes first: scarcest family, and admission
  // (equivalence + containment) rejects most of them. They perturb no
  // parameter, so perturbationPct is null.
  for (const { silhouette, axisDegrees } of options.nonPrincipalSilhouettes ?? []) {
    candidates.push(candidate(silhouette, "non-principal-silhouette", {
      type: "non-principal-silhouette",
      details: { axisDegrees: [...axisDegrees] },
    }, null));
  }

  // Protrusion added: extra tab on a long edge, on a slightly shrunk
  // outline so the object cannot simply fit through the larger opening.
  // Tab height and outline shrink both scale with the drawn
  // perturbation: at band 5 the tab is small and the shrink is ~3%
  // (admission's containment check still has the final say).
  for (const edgeIndex of longestEdgeIndices(polygon, 2)) {
    const { fraction, pct } = drawPerturbation();
    const tabHeight = diameter * clamp(0.05 + fraction * 0.45, 0.06, 0.19);
    const outlineScale = 1 - clamp(fraction * 0.55, 0.03, 0.14);
    const shrunk = scaleAroundCenter(correct, outlineScale, outlineScale);
    candidates.push(candidate(
      addTab(shrunk, edgeIndex, random.float(0.2, 0.35), random.float(0.3, 0.45), tabHeight),
      "protrusion-added",
      {
        type: "extra-feature",
        details: { mutation: "extra-tab", edgeIndex, outlineScale },
      },
      pct,
    ));
  }

  // Protrusion removed: truncate the most extreme vertex; fill a notch.
  if (polygon.length >= 4) {
    const extreme = extremeVertexIndex(polygon);
    const truncation = drawPerturbation();
    candidates.push(candidate(
      truncateVertex(correct, extreme, clamp(truncation.fraction * 1.5, 0.07, 0.5)),
      "protrusion-removed",
      { type: "missing-feature", details: { mutation: "truncated-protrusion" } },
      truncation.pct,
    ));
    // A second truncation site (next most extreme vertex) for pool depth.
    const centroid = polygonCentroid(polygon);
    const secondExtreme = polygon
      .map((point, index) => ({
        index,
        distance: Math.hypot(point[0] - centroid[0], point[1] - centroid[1]),
      }))
      .sort((a, b) => b.distance - a.distance)
      .find(({ index }) => index !== extreme)?.index;
    if (secondExtreme !== undefined) {
      const secondTruncation = drawPerturbation();
      candidates.push(candidate(
        truncateVertex(
          correct,
          secondExtreme,
          clamp(secondTruncation.fraction * 1.5, 0.07, 0.5),
        ),
        "protrusion-removed",
        {
          type: "missing-feature",
          details: { mutation: "truncated-protrusion", vertexIndex: secondExtreme },
        },
        secondTruncation.pct,
      ));
    }
    const reflex = reflexVertexIndices(polygon);
    if (reflex.length > 0) {
      const fill = drawPerturbation();
      const outlineScale = 1 - clamp(fill.fraction * 0.55, 0.03, 0.14);
      const shrunk = scaleAroundCenter(correct, outlineScale, outlineScale);
      candidates.push(candidate(
        fillConcavity(shrunk, reflex[0]!),
        "protrusion-removed",
        {
          type: "missing-feature",
          details: { mutation: "filled-concavity", outlineScale },
        },
        fill.pct,
      ));
      // Notch depth as a single proportion parameter (deeper / shallower).
      for (const sign of [-1, 1] as const) {
        const { fraction, pct } = drawPerturbation();
        const factor = 1 + sign * fraction;
        // A shallower notch / longer protrusion at full size is a
        // superset the object fits through; present it on a slightly
        // shrunk outline (one semantic error at a wrong overall size),
        // as with protrusion-added.
        const outlineScale = sign > 0 ? 1 - fraction / 2 : 1;
        candidates.push(candidate(
          scaleAroundCenter(
            moveVertexRadially(correct, reflex[0]!, factor),
            outlineScale,
            outlineScale,
          ),
          "single-parameter-proportion",
          {
            type: "wrong-concavity",
            details: { parameter: "notch-depth", factor, outlineScale },
          },
          pct,
        ));
      }
    }
    // Protrusion length as a single proportion parameter.
    for (const sign of [-1, 1] as const) {
      const { fraction, pct } = drawPerturbation();
      const factor = 1 + sign * fraction;
      const outlineScale = sign > 0 ? 1 - fraction / 2 : 1;
      candidates.push(candidate(
        scaleAroundCenter(
          moveVertexRadially(correct, extreme, factor),
          outlineScale,
          outlineScale,
        ),
        "single-parameter-proportion",
        {
          type: factor < 1 ? "too-narrow" : "too-wide",
          details: { parameter: "protrusion-length", factor, outlineScale },
        },
        pct,
      ));
    }
  }

  // Feature shift: band beyond a reflex level (or a quantile) moves
  // sideways by the drawn percentage of the outline width/height.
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
    const upper = drawPerturbation();
    candidates.push(candidate(
      shiftFeatureBand(
        correct,
        1,
        bandThreshold(1),
        direction * width * clamp(upper.fraction, 0.03, 0.22),
      ),
      "feature-shift",
      {
        type: "wrong-position",
        details: { mutation: "shift-upper-feature", direction },
      },
      upper.pct,
    ));
    const side = drawPerturbation();
    candidates.push(candidate(
      shiftFeatureBand(
        correct,
        0,
        bandThreshold(0),
        direction * height * clamp(side.fraction, 0.03, 0.22),
      ),
      "feature-shift",
      {
        type: "wrong-position",
        details: { mutation: "shift-side-feature", direction },
      },
      side.pct,
    ));
  }

  // Single-parameter proportions: top width / base width / side height.
  const topThreshold = correct.bounds.min[1] + height * 0.62;
  const bottomThreshold = correct.bounds.min[1] + height * 0.38;
  const rightThreshold = correct.bounds.min[0] + width * 0.62;
  const leftThreshold = correct.bounds.min[0] + width * 0.38;
  const midThreshold = correct.bounds.min[1] + height * 0.5;
  for (const [band, threshold, parameter] of [
    ["top", topThreshold, "top-width"],
    ["bottom", bottomThreshold, "base-width"],
    ["right", rightThreshold, "side-height"],
    ["left", leftThreshold, "left-height"],
    ["top", midThreshold, "mid-width"],
  ] as const) {
    for (const sign of [-1, 1] as const) {
      const { fraction, pct } = drawPerturbation();
      const factor = 1 + sign * fraction;
      const outlineScale = sign > 0 ? 1 - fraction / 2 : 1;
      candidates.push(candidate(
        scaleAroundCenter(
          scaleFeatureBand(correct, band, threshold, factor),
          outlineScale,
          outlineScale,
        ),
        "single-parameter-proportion",
        {
          type: factor < 1 ? "too-narrow" : "too-wide",
          details: { parameter, factor, outlineScale },
        },
        pct,
      ));
    }
  }
  // Overall width / height, one axis at a time (same shape, wrong size).
  for (const [axis, sign] of [
    ["x", -1],
    ["y", -1],
    ["x", 1],
    ["y", 1],
  ] as const) {
    const { fraction, pct } = drawPerturbation();
    const factor = 1 + sign * fraction;
    // Growing one axis at full size contains the object; pair it with a
    // larger shrink on the other axis (wrong aspect ratio, one error).
    const otherFactor = sign > 0 ? 1 - fraction * 1.2 : 1;
    candidates.push(candidate(
      axis === "x"
        ? scaleAroundCenter(correct, factor, otherFactor)
        : scaleAroundCenter(correct, otherFactor, factor),
      "single-parameter-proportion",
      {
        type: factor < 1 ? "too-narrow" : "too-wide",
        details: { parameter: axis === "x" ? "overall-width" : "overall-height", factor },
      },
      pct,
    ));
  }

  // Added concavity (notch where the object has none), on two edges.
  for (const edgeRank of [0, 1] as const) {
    const notch = drawPerturbation();
    candidates.push(candidate(
      addNotch(correct, clamp(notch.fraction * 0.85, 0.035, 0.24), edgeRank),
      "concavity",
      { type: "wrong-concavity", details: { mutation: "added-notch", edgeRank } },
      notch.pct,
    ));
  }

  // Another principal projection at a wrong size.
  for (const [index, projection] of validPrincipalProjections.entries()) {
    if (silhouetteFingerprint(projection) === silhouetteFingerprint(correct)) continue;
    const { fraction, pct } = drawPerturbation();
    const narrowWidth = index % 2 === 0;
    candidates.push(candidate(
      narrowWidth
        ? scaleAroundCenter(projection, 1 - fraction, 1 - fraction / 3)
        : scaleAroundCenter(projection, 1 - fraction / 3, 1 - fraction),
      "wrong-projection",
      {
        type: "wrong-projection",
        details: {
          sourceProjection: index,
          mutation: narrowWidth ? "too-small-width" : "too-small-height",
        },
      },
      pct,
    ));
  }

  // Fallbacks: overall-size shrinks at band magnitude, used only if the
  // semantic pool cannot fill the set (e.g. a near-rectangular correct
  // outline). They are explicitly flagged (`fallback: true` in the
  // recorded details and counted in difficultyComponents) rather than
  // silently posing as semantic near misses.
  for (const [xShare, yShare] of [
    [1, 0],
    [0, 1],
    [0.7, 0.35],
    [0.35, 0.7],
    [0.6, 0.6],
    [1, 0.25],
    [0.25, 1],
  ] as const) {
    const { fraction, pct } = drawPerturbation();
    const sx = 1 - fraction * xShare;
    const sy = 1 - fraction * yShare;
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
      pct,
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
  similarity: number,
  correct: CanonicalSection2D,
  validPrincipalProjections: readonly CanonicalSection2D[],
  fingerprints: Set<string>,
  spec: ApertureDifficultySpec,
): ApertureDistractor | undefined => {
  const fingerprint = silhouetteFingerprint(entry.silhouette);
  if (fingerprints.has(fingerprint)) return undefined;
  if (!isSimpleSilhouette(entry.silhouette)) return undefined;
  if (!passesSilhouetteQualityFloor(entry.silhouette)) return undefined;
  if (!meaningfullyDifferent(correct, entry.silhouette, spec.minContourSeparation)) {
    return undefined;
  }
  // Reject any candidate the object could actually pass through: congruent
  // to a principal projection under rotation/reflection (subsumed by
  // containment), or able to contain one at some placement. Opposite
  // principal directions are mirror images, so checking the three stored
  // projections with reflection allowed covers all six directions. This is
  // also the proof obligation for non-principal-silhouette candidates.
  if (validPrincipalProjections.some((projection) =>
    apertureCanContain(entry.silhouette, projection))) return undefined;
  fingerprints.add(fingerprint);
  return {
    ...entry,
    fingerprint,
    similarity,
    fallback: entry.fallback ?? false,
  };
};

/** 1 inside the band's similarity band, decaying linearly outside it. */
const similarityBandScore = (similarity: number, spec: ApertureDifficultySpec): number => {
  const [low, high] = spec.similarityBand;
  if (similarity >= low && similarity <= high) return 1;
  const distance = similarity < low ? low - similarity : similarity - high;
  return Math.max(0, 1 - distance / 0.25);
};

const medianOf = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/**
 * Chooses the distractor set for the band: among all combinations of
 * admitted candidates that are pairwise meaningfully different and
 * pairwise non-congruent, the one maximizing kind weight + similarity
 * band fit + kind/parameter diversity, with the median similarity in
 * the band and the single-parameter floor as strong terms. This is a
 * near-miss band selection, not maximin: a candidate far *below* the
 * similarity band scores as poorly as one above it.
 */
const selectDistractors = (
  admitted: readonly ApertureDistractor[],
  count: number,
  spec: ApertureDifficultySpec,
  jitter: ReadonlyMap<string, number>,
): ApertureDistractor[] => {
  // Pairwise compatibility, computed once: combinations then only look
  // entries up. Equivalence has area/diameter prefilters, so this stays
  // cheap for non-congruent pairs.
  const areas = admitted.map(({ silhouette }) => silhouetteArea(silhouette));
  const compatible: boolean[][] = admitted.map((a, first) =>
    admitted.map((b, second) => {
      if (first === second) return true;
      if (!meaningfullyDifferent(
        a.silhouette,
        b.silhouette,
        spec.minContourSeparation * 0.55,
      )) return false;
      // Congruent outlines have equal area; only run the full
      // equivalence search when areas match to 0.1%.
      const areaA = areas[first]!;
      const areaB = areas[second]!;
      if (Math.abs(areaA - areaB) > 0.001 * Math.max(areaA, areaB)) return true;
      return !silhouetteEquivalent(a.silhouette, b.silhouette);
    }));
  const parameterKey = (entry: ApertureDistractor): string =>
    `${entry.kind}:${String(entry.reason.details?.parameter
      ?? entry.reason.details?.mutation ?? "")}`;
  const kindIndex = new Map<string, number>();
  const parameterIndex = new Map<string, number>();
  const indexOf = (map: Map<string, number>, key: string): number => {
    let index = map.get(key);
    if (index === undefined) {
      index = map.size;
      map.set(key, index);
    }
    return index;
  };
  const kindBits = admitted.map((entry) => 1 << indexOf(kindIndex, entry.kind));
  const parameterBits = admitted.map((entry) =>
    1 << indexOf(parameterIndex, parameterKey(entry)));
  const popcount = (value: number): number => {
    let count = 0;
    let rest = value;
    while (rest !== 0) {
      rest &= rest - 1;
      count += 1;
    }
    return count;
  };
  const entryScore = (entry: ApertureDistractor): number =>
    spec.kindWeights[entry.kind]
    // A proven non-principal silhouette is the scarcest family (most
    // off-axis outlines contain a principal projection and are rejected
    // at admission); when one survives, prefer keeping it.
    + (entry.kind === "non-principal-silhouette" ? 1.8 : 0)
    + similarityBandScore(entry.similarity, spec) * 1.5
    // Grossly different or near-identical outlines are poor distractors
    // at every band, whatever the band fit says.
    - (entry.similarity < 0.38 ? 1.5 : 0)
    - (entry.similarity > 0.98 ? 1.5 : 0)
    - (entry.fallback ? 4 : 0)
    + (jitter.get(entry.fingerprint) ?? 0);

  let best: ApertureDistractor[] = [];
  let bestScore = Number.NEGATIVE_INFINITY;
  // The single-parameter floor is a hard constraint whenever any
  // compatible set meets it; only if none does is the best shortfall
  // set returned (the validator then rejects the seed, explicitly).
  let fallbackBest: ApertureDistractor[] = [];
  let fallbackBestScore = Number.NEGATIVE_INFINITY;
  const chosen: number[] = [];
  const visit = (start: number): void => {
    if (chosen.length === count) {
      const set = chosen.map((index) => admitted[index]!);
      const median = medianOf(set.map(({ similarity }) => similarity));
      const [low, high] = spec.similarityBand;
      const medianDistance = median < low ? low - median : median > high ? median - high : 0;
      const singleParameterCount = set.filter(
        ({ kind }) => kind === "single-parameter-proportion",
      ).length;
      const score = set.reduce((sum, entry) => sum + entryScore(entry), 0)
        + popcount(chosen.reduce((mask, index) => mask | kindBits[index]!, 0)) * 0.35
        + popcount(chosen.reduce((mask, index) => mask | parameterBits[index]!, 0)) * 0.15
        // Bands whose ceiling allows 4/4 single-parameter sets
        // (re-audit §9) get a composition bonus so the all-near-miss
        // set is a regular occurrence, not a rarity; the median
        // similarity term below still guards the band.
        + (spec.maxSingleParameterDistractors >= count
          && singleParameterCount === count ? 0.15 : 0)
        - medianDistance * 18;
      if (singleParameterCount >= spec.minSingleParameterDistractors
        && singleParameterCount <= spec.maxSingleParameterDistractors) {
        if (score > bestScore) {
          bestScore = score;
          best = set;
        }
      } else if (score > fallbackBestScore) {
        fallbackBestScore = score;
        fallbackBest = set;
      }
      return;
    }
    for (let index = start; index < admitted.length; index += 1) {
      if (admitted.length - index < count - chosen.length) break;
      if (chosen.some((other) => !compatible[other]![index])) continue;
      chosen.push(index);
      visit(index + 1);
      chosen.pop();
    }
  };
  visit(0);
  return best.length === count ? best : fallbackBest;
};

/**
 * Produce coherent wrong openings and choose a pairwise-separated,
 * band-similarity distractor set. Throws when fewer than `count`
 * candidates survive admission (the seed is then rejected upstream).
 */
export const generateApertureDistractors = (
  correct: CanonicalSection2D,
  validPrincipalProjections: readonly CanonicalSection2D[] = [correct],
  count = 4,
  options: ApertureDistractorOptions = {},
): readonly ApertureDistractor[] => {
  const random = options.random
    ?? createRandomSource(`aperture-distractors:${silhouetteFingerprint(correct)}`);
  const spec = APERTURE_DIFFICULTY_SPECS[options.difficulty ?? 3];
  const candidates = semanticDistractorCandidates(correct, validPrincipalProjections, {
    ...options,
    random,
  });
  // Admit lazily in preference order (kind weight + similarity band fit,
  // round-robin across kinds, fallbacks last): containment admission is
  // the expensive check, and ~12 admitted candidates is plenty for the
  // combination selection. If selection cannot fill the set, admit the
  // rest and retry.
  const kindRank = new Map<string, number>();
  const ordered = candidates
    .map((entry, index) => {
      const rank = kindRank.get(entry.kind) ?? 0;
      kindRank.set(entry.kind, rank + 1);
      const similarity = silhouetteSimilarity(correct, entry.silhouette).iou;
      return {
        entry,
        similarity,
        index,
        score: spec.kindWeights[entry.kind]
          + (entry.kind === "non-principal-silhouette" ? 1.8 : 0)
          + similarityBandScore(similarity, spec) * 1.5
          // Rank-major ordering: best candidate of every kind is
          // examined before second candidates, so the admitted pool
          // covers all families (including scarce non-principal
          // silhouettes) instead of filling with single-parameter
          // variants.
          - rank * 1.1
          - (entry.fallback ? 10 : 0),
      };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ entry, similarity }) => ({ entry, similarity }));

  const projectionClasses = principalProjectionClasses(validPrincipalProjections);
  const fingerprints = new Set([silhouetteFingerprint(correct)]);
  const admitted: ApertureDistractor[] = [];
  const jitter = new Map<string, number>();
  let cursor = 0;
  const admitMore = (targetAdmitted: number): void => {
    while (cursor < ordered.length && admitted.length < targetAdmitted) {
      const { entry, similarity } = ordered[cursor]!;
      cursor += 1;
      const distractor = admitCandidate(
        entry,
        similarity,
        correct,
        projectionClasses,
        fingerprints,
        spec,
      );
      if (distractor !== undefined) {
        admitted.push(distractor);
        jitter.set(distractor.fingerprint, random.float(0, 0.08));
      }
    }
  };

  // Bands allowing 4/4 single-parameter sets admit a deeper pool so
  // four mutually separated near misses can actually be present.
  admitMore(spec.maxSingleParameterDistractors >= count ? 15 : 12);
  let selected = selectDistractors(admitted, count, spec, jitter);
  const singleParameterCount = (set: readonly ApertureDistractor[]): number =>
    set.filter(({ kind }) => kind === "single-parameter-proportion").length;
  if (selected.length < count
    || singleParameterCount(selected) < spec.minSingleParameterDistractors
    || singleParameterCount(selected) > spec.maxSingleParameterDistractors) {
    // The admitted pool could not meet the single-parameter floor/
    // ceiling; admit the remaining candidates and reselect rather
    // than emitting an off-contract set.
    admitMore(Number.POSITIVE_INFINITY);
    selected = selectDistractors(admitted, count, spec, jitter);
  }
  if (selected.length < count) {
    throw new Error(
      `Could not generate ${count} physically invalid, pairwise-separated aperture distractors`,
    );
  }
  return selected;
};
