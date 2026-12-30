import {
  EPS,
  canonicalStringify,
  fingerprint64,
  type JsonValue,
  type Vec2,
} from "@manipat/core";
import type { CanonicalSection2D } from "../kernel/types.js";

export const signedPolygonArea = (polygon: readonly Vec2[]): number =>
  polygon.reduce((sum, point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return next === undefined ? sum : sum + point[0] * next[1] - next[0] * point[1];
  }, 0) / 2;

const snap = (value: number, tolerance: number): number => {
  const snapped = Number((Math.round(value / tolerance) * tolerance).toPrecision(15));
  return Object.is(snapped, -0) ? 0 : snapped;
};

const comparePoint = (a: Vec2, b: Vec2): number => a[0] - b[0] || a[1] - b[1];

const rotateToSmallest = (polygon: readonly Vec2[]): readonly Vec2[] => {
  let smallest = 0;
  for (let index = 1; index < polygon.length; index += 1) {
    const point = polygon[index];
    const current = polygon[smallest];
    if (point !== undefined && current !== undefined && comparePoint(point, current) < 0) {
      smallest = index;
    }
  }
  return [...polygon.slice(smallest), ...polygon.slice(0, smallest)];
};

const cleanPolygon = (
  polygon: readonly Vec2[],
  tolerance: number,
): readonly Vec2[] => {
  const snapped = polygon.map(([x, y]): Vec2 => [snap(x, tolerance), snap(y, tolerance)]);
  const unique = snapped.filter((point, index) => {
    const previous = snapped[(index - 1 + snapped.length) % snapped.length];
    return previous === undefined
      || Math.hypot(point[0] - previous[0], point[1] - previous[1]) > tolerance;
  });
  if (unique.length < 3) return [];
  const oriented = signedPolygonArea(unique) < 0 ? [...unique].reverse() : unique;
  return rotateToSmallest(oriented);
};

const boundsFor = (
  polygons: readonly (readonly Vec2[])[],
): CanonicalSection2D["bounds"] => {
  const points = polygons.flatMap((polygon) => polygon);
  return {
    min: [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y))],
    max: [Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))],
  };
};

const pointOnSegment = (point: Vec2, a: Vec2, b: Vec2, tolerance: number): boolean => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length <= tolerance) return Math.hypot(point[0] - a[0], point[1] - a[1]) <= tolerance;
  const cross = Math.abs((point[0] - a[0]) * dy - (point[1] - a[1]) * dx) / length;
  if (cross > tolerance) return false;
  const dot = (point[0] - a[0]) * dx + (point[1] - a[1]) * dy;
  return dot >= -tolerance * length && dot <= length * length + tolerance * length;
};

/**
 * Strict point-in-polygon test. Returns null when the point lies on the
 * boundary, where containment depth is ambiguous (touching contours).
 */
const pointInPolygon = (
  point: Vec2,
  polygon: readonly Vec2[],
  tolerance: number,
): boolean | null => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[index];
    const b = polygon[previous];
    if (a === undefined || b === undefined) continue;
    if (pointOnSegment(point, a, b, tolerance)) return null;
    const crosses = (a[1] > point[1]) !== (b[1] > point[1])
      && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
    if (crosses) inside = !inside;
  }
  return inside;
};

/**
 * Containment depth of `polygon` among `others`: how many other contours
 * strictly contain it. Even depth = outer boundary of a material component
 * (including an island inside a void); odd depth = hole boundary.
 * A vertex on another contour's boundary is ambiguous, so other vertices are
 * tried; if every vertex touches, the contour is treated as not contained by
 * that contour (kept), which is the safe direction for physical fit: an
 * opening must never silently lose material.
 */
const containmentDepth = (
  polygon: readonly Vec2[],
  others: readonly (readonly Vec2[])[],
  tolerance: number,
): number => {
  let depth = 0;
  for (const other of others) {
    if (other === polygon) continue;
    // A strictly containing contour must have larger area.
    if (Math.abs(signedPolygonArea(other)) <= Math.abs(signedPolygonArea(polygon))) continue;
    let contained: boolean | null = null;
    for (const point of polygon) {
      contained = pointInPolygon(point, other, tolerance);
      if (contained !== null) break;
    }
    if (contained === true) depth += 1;
  }
  return depth;
};

const comparePolygons = (
  a: readonly Vec2[],
  b: readonly Vec2[],
): number => {
  const areaDifference = Math.abs(signedPolygonArea(b)) - Math.abs(signedPolygonArea(a));
  if (areaDifference !== 0) return areaDifference;
  const firstA = a[0];
  const firstB = b[0];
  if (firstA === undefined || firstB === undefined) return a.length - b.length;
  return comparePoint(firstA, firstB) || a.length - b.length;
};

/**
 * Canonicalizes a projection silhouette for physical-fit (aperture) use.
 *
 * All disjoint outer components are preserved: a projection that falls into
 * two separate blocks (fork/bridge seen end-on) needs both blocks in the
 * opening, otherwise the object cannot pass (audit P0-9, fixed 2026-12-30;
 * previously only the largest contour was kept). Interior hole contours are
 * dropped because they do not affect fit, while an island inside a void
 * (even containment depth) is material and is kept as its own component.
 *
 * Components are sorted deterministically (area descending, then smallest
 * vertex) so fingerprints are input-order independent. `polygons[0]` remains
 * the largest component for callers that only need the dominant outline.
 */
export const canonicalizeSilhouette = (
  section: CanonicalSection2D,
  tolerance = EPS.projection,
): CanonicalSection2D => {
  const cleaned = section.polygons
    .map((polygon) => cleanPolygon(polygon, tolerance))
    .filter((polygon) => polygon.length >= 3);
  const outerComponents = cleaned
    .filter((polygon) => containmentDepth(polygon, cleaned, tolerance) % 2 === 0)
    .sort(comparePolygons);
  if (outerComponents.length === 0) {
    throw new TypeError("Projection does not contain a usable outer contour");
  }
  return { polygons: outerComponents, bounds: boundsFor(outerComponents) };
};

export const silhouetteFingerprint = (section: CanonicalSection2D): string =>
  fingerprint64(canonicalStringify(section.polygons as JsonValue));

export const mapSilhouette = (
  section: CanonicalSection2D,
  transform: (point: Vec2) => Vec2,
): CanonicalSection2D => canonicalizeSilhouette({
  polygons: section.polygons.map((polygon) => polygon.map(transform)),
  bounds: section.bounds,
});
