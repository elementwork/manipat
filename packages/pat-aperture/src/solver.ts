import { createRandomSource, type Vec2, type Vec3 } from "@manipat/core";
import {
  canonicalizeSilhouette,
  createManifoldKernel,
  normalizeSolid,
  signedPolygonArea,
  type CanonicalSection2D,
  type GeometryKernel,
} from "@manipat/geometry";
import { getObjectTemplate } from "@manipat/object-generator";

/**
 * Independent Aperture solver (batch 2).
 *
 * Decision semantics (Research §3.1/§5.1, Spec §16.3, project decision
 * 2026-12-30): the object may be rotated arbitrarily before entering and may
 * enter from either direction, and the aperture is the exact external outline
 * of the object at the same scale. A choice is therefore an exact solution
 * iff its silhouette is congruent to one of the six principal projection
 * silhouettes (±X, ±Y, ±Z insertion axes) under translation, in-plane
 * rotation by any angle, and reflection. Size is part of the task: a scaled
 * copy is not equivalent.
 *
 * Containment口径: an opening larger than a principal projection is not the
 * exact aperture the rules describe, but if the object could physically pass
 * through it (some principal projection fits inside it under rotation /
 * reflection / translation) it is a second defensible answer, so it must be
 * rejected as a distractor (Spec §16.5: each distractor fails
 * matching/containment). The solver therefore reports exact matches and
 * containing choices separately; a valid question has exactly one of each,
 * the same index.
 *
 * Independence: the solver input is only the object model parameters
 * (templateId + seed, the same public parameters `reconstructApertureMesh`
 * uses) and the choice silhouettes. It never reads the stored answer index,
 * the target fingerprint, the explanation, or the generator's chosen target
 * orientation; all six principal directions are recomputed from the rebuilt
 * solid and every choice is judged against all of them.
 *
 * Scope boundary: insertion axes are the six principal directions (Research
 * §5.1 "3 + 3" rule). A distractor that could contain a projection along a
 * non-principal axis is outside this check. Since batch 4 the generator
 * also offers true non-principal-axis silhouettes as distractors
 * (Research §5.3 item 3); those are admitted only after proving, with the
 * equivalence/containment geometry below, that they neither match nor
 * contain any principal projection, so this solver still sees exactly one
 * exact and one containing choice in a valid question.
 */

/**
 * Geometric tolerance in model units (canonical longest dimension is 100).
 * Canonicalization snaps coordinates to 1e-5, so 1e-3 absorbs snap/rotation
 * rounding with two orders of magnitude to spare while staying far below the
 * smallest distractor mutation (several model units).
 */
export const APERTURE_GEOMETRY_TOLERANCE = 1e-3;

export type ApertureDirection = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";

export interface PrincipalProjection {
  readonly direction: ApertureDirection;
  /** Rotation applied to the solid before projecting onto XY. */
  readonly orientationDegrees: Vec3;
  readonly silhouette: CanonicalSection2D;
}

export interface ApertureChoiceAssessment {
  readonly index: number;
  /** Principal directions whose projection is congruent to this choice. */
  readonly exactDirections: readonly ApertureDirection[];
  /** Principal directions whose projection fits inside this choice. */
  readonly containingDirections: readonly ApertureDirection[];
}

export interface ApertureSolution {
  readonly exactMatchIndices: readonly number[];
  readonly containingIndices: readonly number[];
  readonly assessments: readonly ApertureChoiceAssessment[];
}

/** Everything the solver is allowed to see: model parameters + choices. */
export interface ApertureSolverInput {
  readonly templateId: string;
  readonly seed: string;
  readonly choices: readonly CanonicalSection2D[];
}

// ---------------------------------------------------------------------------
// Prepared silhouette geometry (cached per silhouette object; silhouettes are
// immutable by convention throughout the generator/validator pipeline).
// ---------------------------------------------------------------------------

interface PreparedSilhouette {
  readonly polygons: readonly (readonly Vec2[])[];
  readonly componentBBoxes: readonly { readonly min: Vec2; readonly max: Vec2 }[];
  readonly bounds: { readonly min: Vec2; readonly max: Vec2 };
  readonly area: number;
  readonly perimeter: number;
  readonly vertexCount: number;
  readonly componentAreas: readonly number[]; // sorted descending
  readonly centroid: Vec2;
  readonly diameter: number;
  readonly hull: readonly Vec2[];
  readonly hullArea: number;
}

const distance = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

const distanceToSegment = (point: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const squaredLength = dx * dx + dy * dy;
  const t = squaredLength <= 0
    ? 0
    : Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / squaredLength));
  return Math.hypot(point[0] - (a[0] + t * dx), point[1] - (a[1] + t * dy));
};

/**
 * Removes duplicate consecutive vertices and vertices lying on the segment
 * between their neighbours (within tolerance), so congruence checks do not
 * depend on how an edge happened to be subdivided.
 */
const cleanPolygon = (polygon: readonly Vec2[], tolerance: number): readonly Vec2[] => {
  let points = polygon.filter((point, index) => {
    const previous = polygon[(index - 1 + polygon.length) % polygon.length];
    return previous === undefined || distance(point, previous) > tolerance;
  });
  let changed = true;
  while (changed && points.length > 3) {
    changed = false;
    const kept: Vec2[] = [];
    for (let index = 0; index < points.length; index += 1) {
      const previous = points[(index - 1 + points.length) % points.length]!;
      const point = points[index]!;
      const next = points[(index + 1) % points.length]!;
      if (distanceToSegment(point, previous, next) <= tolerance) changed = true;
      else kept.push(point);
    }
    if (kept.length >= 3) points = kept;
    else break;
  }
  return points;
};

const polygonCentroid = (polygon: readonly Vec2[]): Vec2 => {
  let twiceArea = 0;
  let x = 0;
  let y = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]!;
    const b = polygon[(index + 1) % polygon.length]!;
    const cross = a[0] * b[1] - b[0] * a[1];
    twiceArea += cross;
    x += (a[0] + b[0]) * cross;
    y += (a[1] + b[1]) * cross;
  }
  if (Math.abs(twiceArea) < 1e-12) {
    return [
      polygon.reduce((sum, [px]) => sum + px, 0) / polygon.length,
      polygon.reduce((sum, [, py]) => sum + py, 0) / polygon.length,
    ];
  }
  return [x / (3 * twiceArea), y / (3 * twiceArea)];
};

/** Andrew monotone chain; returns hull vertices without a repeated endpoint. */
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

const preparePolygons = (
  rawPolygons: readonly (readonly Vec2[])[],
  tolerance: number,
): PreparedSilhouette => {
  const polygons = rawPolygons
    .map((polygon) => cleanPolygon(polygon, tolerance))
    .filter((polygon) => polygon.length >= 3);
  const componentBBoxes = polygons.map((polygon) => ({
    min: [
      Math.min(...polygon.map(([x]) => x)),
      Math.min(...polygon.map(([, y]) => y)),
    ] as Vec2,
    max: [
      Math.max(...polygon.map(([x]) => x)),
      Math.max(...polygon.map(([, y]) => y)),
    ] as Vec2,
  }));
  const componentAreas = polygons
    .map((polygon) => Math.abs(signedPolygonArea(polygon)))
    .sort((a, b) => b - a);
  const area = componentAreas.reduce((sum, value) => sum + value, 0);
  const perimeter = polygons.reduce(
    (sum, polygon) => sum + polygon.reduce(
      (edgeSum, point, index) => edgeSum + distance(point, polygon[(index + 1) % polygon.length]!),
      0,
    ),
    0,
  );
  let centroidX = 0;
  let centroidY = 0;
  for (const polygon of polygons) {
    const weight = Math.abs(signedPolygonArea(polygon));
    const [cx, cy] = polygonCentroid(polygon);
    centroidX += cx * weight;
    centroidY += cy * weight;
  }
  const allPoints = polygons.flatMap((polygon) => polygon);
  let diameter = 0;
  for (const a of allPoints) {
    for (const b of allPoints) diameter = Math.max(diameter, distance(a, b));
  }
  const hull = convexHull(allPoints);
  return {
    polygons,
    componentBBoxes,
    bounds: {
      min: [
        Math.min(...componentBBoxes.map(({ min }) => min[0])),
        Math.min(...componentBBoxes.map(({ min }) => min[1])),
      ],
      max: [
        Math.max(...componentBBoxes.map(({ max }) => max[0])),
        Math.max(...componentBBoxes.map(({ max }) => max[1])),
      ],
    },
    area,
    perimeter,
    vertexCount: allPoints.length,
    componentAreas,
    centroid: area > 0 ? [centroidX / area, centroidY / area] : [0, 0],
    diameter,
    hull,
    hullArea: hull.length >= 3 ? Math.abs(signedPolygonArea(hull)) : 0,
  };
};

const preparedCache = new WeakMap<CanonicalSection2D, PreparedSilhouette>();

const prepare = (silhouette: CanonicalSection2D, tolerance: number): PreparedSilhouette => {
  if (tolerance !== APERTURE_GEOMETRY_TOLERANCE) {
    return preparePolygons(silhouette.polygons, tolerance);
  }
  const cached = preparedCache.get(silhouette);
  if (cached !== undefined) return cached;
  const prepared = preparePolygons(silhouette.polygons, tolerance);
  preparedCache.set(silhouette, prepared);
  return prepared;
};

// ---------------------------------------------------------------------------
// True polygon containment at a fixed placement.
// ---------------------------------------------------------------------------

const pointInPolygonOrBoundary = (
  point: Vec2,
  polygon: readonly Vec2[],
  tolerance: number,
): boolean => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1;
    index < polygon.length;
    previous = index, index += 1) {
    const a = polygon[index]!;
    const b = polygon[previous]!;
    if (distanceToSegment(point, a, b) <= tolerance) return true;
    const crosses = (a[1] > point[1]) !== (b[1] > point[1])
      && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
    if (crosses) inside = !inside;
  }
  return inside;
};

const pointInUnion = (
  point: Vec2,
  outer: PreparedSilhouette,
  tolerance: number,
): boolean => outer.polygons.some((polygon, index) => {
  const bbox = outer.componentBBoxes[index]!;
  return point[0] >= bbox.min[0] - tolerance
    && point[0] <= bbox.max[0] + tolerance
    && point[1] >= bbox.min[1] - tolerance
    && point[1] <= bbox.max[1] + tolerance
    && pointInPolygonOrBoundary(point, polygon, tolerance);
});

/**
 * Parameters t in (0, 1) where segment a-b crosses or touches segment c-d.
 * Collinear overlaps contribute the overlap endpoints so the sub-segment
 * midpoint tests in `containsPlaced` sample every maximal piece.
 */
const segmentCrossingParameters = (
  a: Vec2,
  b: Vec2,
  c: Vec2,
  d: Vec2,
  tolerance: number,
): readonly number[] => {
  const r: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const s: Vec2 = [d[0] - c[0], d[1] - c[1]];
  const denominator = r[0] * s[1] - r[1] * s[0];
  const qp: Vec2 = [c[0] - a[0], c[1] - a[1]];
  const rLength = Math.hypot(r[0], r[1]);
  const sLength = Math.hypot(s[0], s[1]);
  if (rLength <= 0 || sLength <= 0) return [];
  if (Math.abs(denominator) <= 1e-12 * rLength * sLength) {
    // Parallel: only collinear overlaps split the segment.
    if (Math.abs(qp[0] * r[1] - qp[1] * r[0]) / rLength > tolerance) return [];
    const squaredLength = rLength * rLength;
    const t0 = (qp[0] * r[0] + qp[1] * r[1]) / squaredLength;
    const t1 = t0 + (s[0] * r[0] + s[1] * r[1]) / squaredLength;
    return [t0, t1].filter((t) => t > 0 && t < 1);
  }
  const t = (qp[0] * s[1] - qp[1] * s[0]) / denominator;
  const u = (qp[0] * r[1] - qp[1] * r[0]) / denominator;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? [t] : [];
};

/**
 * True containment of placed inner polygons in the outer union: every inner
 * vertex inside-or-on, and every inner edge split at its crossings with the
 * outer boundary with each piece's midpoint inside-or-on. Vertex-only tests
 * (the previous implementation) miss edges cutting across a concavity or
 * straddling the gap between disjoint components. Because canonical outer
 * components are disjoint filled simple polygons, their complement is
 * connected, so boundary containment implies interior containment.
 */
const containsPlaced = (
  outer: PreparedSilhouette,
  innerPolygons: readonly (readonly Vec2[])[],
  tolerance: number,
): boolean => {
  for (const polygon of innerPolygons) {
    for (const point of polygon) {
      if (!pointInUnion(point, outer, tolerance)) return false;
    }
    // Guard against an inner interior covering area outside the opening
    // (e.g. a void enclosed by tampered overlapping components): if the
    // vertex centroid lies inside the inner polygon it must lie in the
    // opening too.
    const centroid: Vec2 = [
      polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
      polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
    ];
    if (pointInPolygonOrBoundary(centroid, polygon, tolerance)
      && !pointInUnion(centroid, outer, tolerance)) return false;
    for (let index = 0; index < polygon.length; index += 1) {
      const a = polygon[index]!;
      const b = polygon[(index + 1) % polygon.length]!;
      const parameters = [0, 1];
      for (const outerPolygon of outer.polygons) {
        for (let outerIndex = 0; outerIndex < outerPolygon.length; outerIndex += 1) {
          parameters.push(...segmentCrossingParameters(
            a,
            b,
            outerPolygon[outerIndex]!,
            outerPolygon[(outerIndex + 1) % outerPolygon.length]!,
            tolerance,
          ));
        }
      }
      parameters.sort((first, second) => first - second);
      for (let piece = 0; piece + 1 < parameters.length; piece += 1) {
        const start = parameters[piece]!;
        const end = parameters[piece + 1]!;
        if (end - start < 1e-9) continue;
        const t = (start + end) / 2;
        const midpoint: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        if (!pointInUnion(midpoint, outer, tolerance)) return false;
      }
    }
  }
  return true;
};

/**
 * Whether the opening contains the projected object at its presented
 * placement (no rotation/translation search; see `apertureCanContain`).
 * Multi-component silhouettes are handled as unions: an object component
 * straddling the gap between two opening components does not fit.
 */
export const apertureContains = (
  opening: CanonicalSection2D,
  projectedObject: CanonicalSection2D,
  tolerance = APERTURE_GEOMETRY_TOLERANCE,
): boolean => {
  const outer = prepare(opening, tolerance);
  const inner = prepare(projectedObject, tolerance);
  if (outer.polygons.length === 0 || inner.polygons.length === 0) return false;
  if (inner.area > outer.area + tolerance * outer.perimeter) return false;
  return containsPlaced(outer, inner.polygons, tolerance);
};

// ---------------------------------------------------------------------------
// Congruence under translation + rotation + reflection.
// ---------------------------------------------------------------------------

type RigidTransform = (point: Vec2) => Vec2;

/**
 * Isometry mapping source edge p->q onto target edge r->s. `reflected`
 * flips the perpendicular component, giving the mirror variant.
 */
const edgeAlignmentTransform = (
  p: Vec2,
  q: Vec2,
  r: Vec2,
  s: Vec2,
  reflected: boolean,
): RigidTransform => {
  const sourceLength = distance(p, q);
  const targetLength = distance(r, s);
  const u: Vec2 = [(q[0] - p[0]) / sourceLength, (q[1] - p[1]) / sourceLength];
  const v: Vec2 = [(s[0] - r[0]) / targetLength, (s[1] - r[1]) / targetLength];
  const sign = reflected ? -1 : 1;
  return (point) => {
    const along = (point[0] - p[0]) * u[0] + (point[1] - p[1]) * u[1];
    const across = sign * ((point[0] - p[0]) * -u[1] + (point[1] - p[1]) * u[0]);
    return [
      r[0] + along * v[0] + across * -v[1],
      r[1] + along * v[1] + across * v[0],
    ];
  };
};

const largestComponent = (prepared: PreparedSilhouette): readonly Vec2[] =>
  prepared.polygons.reduce(
    (best, polygon) =>
      Math.abs(signedPolygonArea(polygon)) > Math.abs(signedPolygonArea(best)) ? polygon : best,
    prepared.polygons[0]!,
  );

/**
 * Whether two silhouettes are congruent under translation, in-plane rotation
 * by any angle, and reflection — the equivalence the 2026-12-30 decision
 * requires. Scale is not factored out: differently sized copies differ.
 * Multi-component silhouettes must match component-for-component including
 * relative placement, which the whole-silhouette transform verification
 * enforces.
 */
export const silhouetteEquivalent = (
  first: CanonicalSection2D,
  second: CanonicalSection2D,
  tolerance = APERTURE_GEOMETRY_TOLERANCE,
): boolean => {
  const a = prepare(first, tolerance);
  const b = prepare(second, tolerance);
  if (a.polygons.length === 0 || a.polygons.length !== b.polygons.length) return false;
  const areaTolerance = tolerance * (a.perimeter + b.perimeter);
  if (Math.abs(a.area - b.area) > areaTolerance) return false;
  for (let index = 0; index < a.componentAreas.length; index += 1) {
    if (Math.abs(a.componentAreas[index]! - b.componentAreas[index]!) > areaTolerance) {
      return false;
    }
  }
  // Note: perimeter is deliberately not a prefilter. Projection outlines
  // with narrow slits (fork/bridge silhouettes) traverse the slit boundary
  // differently from opposite directions, so congruent regions can have
  // materially different perimeters.
  if (Math.abs(a.diameter - b.diameter) > 4 * tolerance) return false;

  // Candidate isometries align an edge of A's largest component with an
  // equal-length edge of a same-area component of B; the centroid check
  // prunes nearly all false candidates before containment verification.
  // Reference edges are tried longest-first, but all are tried so an edge
  // whose counterpart was subdivided cannot hide the match.
  const reference = largestComponent(a);
  const referenceArea = Math.abs(signedPolygonArea(reference));
  const referenceEdges = reference
    .map((point, index) => ({
      from: point,
      to: reference[(index + 1) % reference.length]!,
      length: distance(point, reference[(index + 1) % reference.length]!),
    }))
    .sort((x, y) => y.length - x.length);
  for (const edge of referenceEdges) {
    for (const component of b.polygons) {
      if (Math.abs(Math.abs(signedPolygonArea(component)) - referenceArea) > areaTolerance) {
        continue;
      }
      for (let index = 0; index < component.length; index += 1) {
        const r = component[index]!;
        const s = component[(index + 1) % component.length]!;
        if (Math.abs(distance(r, s) - edge.length) > 4 * tolerance) continue;
        for (const [targetFrom, targetTo] of [[r, s], [s, r]] as const) {
          for (const reflected of [false, true]) {
            const transform = edgeAlignmentTransform(
              edge.from,
              edge.to,
              targetFrom,
              targetTo,
              reflected,
            );
            if (distance(transform(a.centroid), b.centroid) > 4 * tolerance) continue;
            const transformed = a.polygons.map((polygon) => polygon.map(transform));
            if (containsPlaced(b, transformed, tolerance)
              && containsPlaced(preparePolygons(transformed, tolerance), b.polygons, tolerance)) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
};

// ---------------------------------------------------------------------------
// Containment under rotation / reflection / translation search.
// ---------------------------------------------------------------------------

const hullWidth = (hull: readonly Vec2[], angle: number): number => {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const [x, y] of hull) {
    const projection = x * cos + y * sin;
    min = Math.min(min, projection);
    max = Math.max(max, projection);
  }
  return max - min;
};

const edgeAngles = (polygon: readonly Vec2[], limit: number): readonly number[] =>
  polygon
    .map((point, index) => {
      const next = polygon[(index + 1) % polygon.length]!;
      return {
        angle: Math.atan2(next[1] - point[1], next[0] - point[0]),
        length: distance(point, next),
      };
    })
    .sort((x, y) => y.length - x.length)
    .slice(0, limit)
    .map(({ angle }) => angle);

/**
 * Whether some rigid placement (rotation by any angle, reflection,
 * translation) of the projected object fits inside the opening.
 *
 * Search口径: candidate rotations align an edge of the inner silhouette's
 * largest component with an edge of the opening's largest component (plus
 * the axis rotations, tried first), in both reflection states; candidate
 * translations are centroid/bounding-box alignments and vertex-to-vertex
 * contacts within the bounding-box-feasible range. This is a bounded
 * candidate search, not a complete motion-planning proof: an exotic
 * placement whose only contacts are vertex-to-edge on both sides could be
 * missed. Placements that matter for generated items — exact copies,
 * rotated/mirrored copies, uniformly larger openings, axis-aligned
 * near-misses — are all in the candidate set. Area/diameter/hull/width
 * necessary conditions prune the search so it can run in the generation
 * hot path.
 */
export const apertureCanContain = (
  opening: CanonicalSection2D,
  projectedObject: CanonicalSection2D,
  tolerance = APERTURE_GEOMETRY_TOLERANCE,
): boolean => {
  const outer = prepare(opening, tolerance);
  const inner = prepare(projectedObject, tolerance);
  if (outer.polygons.length === 0 || inner.polygons.length === 0) return false;
  if (inner.area > outer.area + tolerance * outer.perimeter) return false;
  if (inner.diameter > outer.diameter + 4 * tolerance) return false;
  if (inner.hullArea > outer.hullArea + tolerance * outer.perimeter) return false;
  // Containment with at most a tolerance-thick boundary slack implies
  // congruence within tolerance (and vice versa), so decide it exactly
  // instead of searching placements. This also settles equal-area
  // near-misses such as shears, which preserve area but cannot contain.
  if (outer.area - inner.area <= tolerance * inner.perimeter) {
    return silhouetteEquivalent(opening, projectedObject, tolerance);
  }

  const outerAngles = edgeAngles(largestComponent(outer), 24);
  const innerAngles = edgeAngles(largestComponent(inner), 24);
  const axisAngles = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];

  const tryPlacement = (
    rotated: readonly (readonly Vec2[])[],
    rotatedHull: readonly Vec2[],
  ): boolean => {
    const points = rotated.flatMap((polygon) => polygon);
    const minX = Math.min(...points.map(([x]) => x));
    const maxX = Math.max(...points.map(([x]) => x));
    const minY = Math.min(...points.map(([, y]) => y));
    const maxY = Math.max(...points.map(([, y]) => y));
    if (maxX - minX > outer.bounds.max[0] - outer.bounds.min[0] + 2 * tolerance) return false;
    if (maxY - minY > outer.bounds.max[1] - outer.bounds.min[1] + 2 * tolerance) return false;
    // Width necessary condition: in every direction the inner hull must be
    // no wider than the outer hull. Sampling both hulls' edge-normal
    // directions is sound for rejection (a violation anywhere is decisive).
    const directions = new Set<number>([0, Math.PI / 2]);
    for (const hull of [rotatedHull, outer.hull]) {
      for (let index = 0; index < hull.length; index += 1) {
        const a = hull[index]!;
        const b = hull[(index + 1) % hull.length]!;
        directions.add(Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2);
      }
    }
    for (const direction of directions) {
      if (hullWidth(rotatedHull, direction) > hullWidth(outer.hull, direction) + 2 * tolerance) {
        return false;
      }
    }
    const txRange: readonly [number, number] = [
      outer.bounds.min[0] - minX,
      outer.bounds.max[0] - maxX,
    ];
    const tyRange: readonly [number, number] = [
      outer.bounds.min[1] - minY,
      outer.bounds.max[1] - maxY,
    ];
    let rotatedArea = 0;
    let rotatedCentroidX = 0;
    let rotatedCentroidY = 0;
    for (const polygon of rotated) {
      const weight = Math.abs(signedPolygonArea(polygon));
      const [cx, cy] = polygonCentroid(polygon);
      rotatedArea += weight;
      rotatedCentroidX += cx * weight;
      rotatedCentroidY += cy * weight;
    }
    const rotatedCentroid: Vec2 = rotatedArea > 0
      ? [rotatedCentroidX / rotatedArea, rotatedCentroidY / rotatedArea]
      : [0, 0];
    const translations: Vec2[] = [
      [outer.centroid[0] - rotatedCentroid[0], outer.centroid[1] - rotatedCentroid[1]],
    ];
    for (const tx of [txRange[0], txRange[1], (txRange[0] + txRange[1]) / 2]) {
      for (const ty of [tyRange[0], tyRange[1], (tyRange[0] + tyRange[1]) / 2]) {
        translations.push([tx, ty]);
      }
    }
    const rotatedLargest = rotated.reduce(
      (best, polygon) =>
        Math.abs(signedPolygonArea(polygon)) > Math.abs(signedPolygonArea(best)) ? polygon : best,
      rotated[0]!,
    );
    for (const vertex of rotatedLargest) {
      for (const outerPolygon of outer.polygons) {
        for (const outerVertex of outerPolygon) {
          const tx = outerVertex[0] - vertex[0];
          const ty = outerVertex[1] - vertex[1];
          if (tx >= txRange[0] - tolerance && tx <= txRange[1] + tolerance
            && ty >= tyRange[0] - tolerance && ty <= tyRange[1] + tolerance) {
            translations.push([tx, ty]);
          }
        }
      }
    }
    const seen = new Set<string>();
    for (const [tx, ty] of translations) {
      const key = `${Math.round(tx / 1e-6)},${Math.round(ty / 1e-6)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const placed = rotated.map((polygon) =>
        polygon.map(([x, y]): Vec2 => [x + tx, y + ty]));
      if (containsPlaced(outer, placed, tolerance)) return true;
    }
    return false;
  };

  for (const reflected of [false, true]) {
    const source = inner.polygons.map((polygon) =>
      polygon.map(([x, y]): Vec2 => [x, reflected ? -y : y]));
    const sourceHull = inner.hull.map(([x, y]): Vec2 => [x, reflected ? -y : y]);
    const candidateAngles = new Set<number>(axisAngles);
    for (const outerAngle of outerAngles) {
      for (const innerAngle of innerAngles) {
        const base = outerAngle - (reflected ? -innerAngle : innerAngle);
        candidateAngles.add(base);
        candidateAngles.add(base + Math.PI);
      }
    }
    // Axis rotations first (generated near-misses are axis-aligned), then
    // the remaining edge-alignment angles in deterministic order.
    const ordered = [
      ...axisAngles,
      ...[...candidateAngles]
        .map((angle) => ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))
        .sort((x, y) => x - y)
        .filter((angle, index, all) =>
          (index === 0 || angle - all[index - 1]! > 1e-7)
          && !axisAngles.some((axis) => Math.abs(angle - axis) <= 1e-7)),
    ];
    for (const angle of ordered) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const rotate = ([x, y]: Vec2): Vec2 => [x * cos - y * sin, x * sin + y * cos];
      if (tryPlacement(source.map((polygon) => polygon.map(rotate)), sourceHull.map(rotate))) {
        return true;
      }
    }
  }
  return false;
};

// ---------------------------------------------------------------------------
// Six principal projections and choice assessment.
// ---------------------------------------------------------------------------

const PRINCIPAL_DIRECTIONS: readonly {
  readonly direction: ApertureDirection;
  readonly orientationDegrees: Vec3;
}[] = [
  { direction: "+Z", orientationDegrees: [0, 0, 0] },
  { direction: "-Z", orientationDegrees: [180, 0, 0] },
  { direction: "+Y", orientationDegrees: [90, 0, 0] },
  { direction: "-Y", orientationDegrees: [-90, 0, 0] },
  { direction: "+X", orientationDegrees: [0, 90, 0] },
  { direction: "-X", orientationDegrees: [0, -90, 0] },
];

/**
 * Rebuilds the object from its public model parameters (templateId + seed,
 * exactly as `reconstructApertureMesh` does), normalizes it the same way the
 * generator does, and computes all six principal projection silhouettes.
 * Opposite directions are mirror images of each other, so under the
 * rotation/mirror equivalence they form three classes; all six are still
 * computed and reported so direction attribution stays explicit.
 */
export const computePrincipalProjections = (
  kernel: GeometryKernel,
  templateId: string,
  seed: string,
): readonly PrincipalProjection[] => {
  const template = getObjectTemplate(templateId);
  if (!template.allowedQuestionTypes.includes("aperture")) {
    throw new RangeError(`Template ${template.id} cannot reconstruct an Aperture question`);
  }
  const generated = template.instantiate({
    kernel,
    seed,
    random: createRandomSource(seed).fork("parameters"),
  });
  using source = generated.solid;
  const normalizedResult = normalizeSolid(kernel, source);
  using normalized = normalizedResult.solid;
  return PRINCIPAL_DIRECTIONS.map(({ direction, orientationDegrees }) => {
    const isIdentity = orientationDegrees.every((value) => value === 0);
    const silhouette = (() => {
      if (isIdentity) {
        using section = kernel.projectXY(normalized);
        return canonicalizeSilhouette(kernel.getSection(section));
      }
      using rotated = kernel.rotate(normalized, orientationDegrees);
      using section = kernel.projectXY(rotated);
      return canonicalizeSilhouette(kernel.getSection(section));
    })();
    return { direction, orientationDegrees, silhouette };
  });
};

/**
 * Judges every choice against the six principal projections: exact
 * (congruent under rotation/reflection) and containing (some principal
 * projection fits inside the choice). Exact choices always count as
 * containing.
 */
export const solveApertureSilhouettes = (
  projections: readonly PrincipalProjection[],
  choices: readonly CanonicalSection2D[],
): ApertureSolution => {
  // Group projections into rotation/mirror equivalence classes first
  // (opposite directions are mirror images, so six directions collapse to
  // at most three classes); a choice matches or contains every direction
  // in a class or none of them.
  const classes: {
    readonly silhouette: CanonicalSection2D;
    readonly directions: ApertureDirection[];
  }[] = [];
  for (const { direction, silhouette } of projections) {
    const existing = classes.find((entry) => silhouetteEquivalent(entry.silhouette, silhouette));
    if (existing === undefined) classes.push({ silhouette, directions: [direction] });
    else existing.directions.push(direction);
  }
  const assessments = choices.map((choice, index) => {
    const exactDirections: ApertureDirection[] = [];
    const containingDirections: ApertureDirection[] = [];
    for (const { silhouette, directions } of classes) {
      if (silhouetteEquivalent(choice, silhouette)) {
        exactDirections.push(...directions);
        containingDirections.push(...directions);
      } else if (apertureCanContain(choice, silhouette)) {
        containingDirections.push(...directions);
      }
    }
    return { index, exactDirections, containingDirections };
  });
  return {
    exactMatchIndices: assessments
      .filter(({ exactDirections }) => exactDirections.length > 0)
      .map(({ index }) => index),
    containingIndices: assessments
      .filter(({ containingDirections }) => containingDirections.length > 0)
      .map(({ index }) => index),
    assessments,
  };
};

/** Synchronous solver for callers that already hold a geometry kernel. */
export const solveApertureWithKernel = (
  kernel: GeometryKernel,
  input: ApertureSolverInput,
): ApertureSolution => solveApertureSilhouettes(
  computePrincipalProjections(kernel, input.templateId, input.seed),
  input.choices,
);

/** Independent solver: rebuilds the object and judges all choices. */
export const solveAperture = async (
  input: ApertureSolverInput,
): Promise<ApertureSolution> => solveApertureWithKernel(await createManifoldKernel(), input);
