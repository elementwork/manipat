import { EPS, type Vec2 } from "@manipat/core";
import {
  silhouetteFingerprint,
  type CanonicalSection2D,
} from "@manipat/geometry";
import type { ApertureQuestion } from "./types.js";

export const solveExactAperture = (question: ApertureQuestion): readonly number[] =>
  question.choices.flatMap((choice, index) =>
    silhouetteFingerprint(choice.silhouette) === question.prompt.targetSilhouetteFingerprint
      ? [index]
      : [],
  );

const pointOnSegment = (point: Vec2, a: Vec2, b: Vec2, tolerance: number): boolean => {
  const cross = (point[0] - a[0]) * (b[1] - a[1]) - (point[1] - a[1]) * (b[0] - a[0]);
  if (Math.abs(cross) > tolerance) return false;
  const dot = (point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1]);
  const squaredLength = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  return dot >= -tolerance && dot <= squaredLength + tolerance;
};

const pointInPolygon = (
  point: Vec2,
  polygon: readonly Vec2[],
  tolerance: number,
): boolean => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[index];
    const b = polygon[previous];
    if (a === undefined || b === undefined) continue;
    if (pointOnSegment(point, a, b, tolerance)) return true;
    const crosses = (a[1] > point[1]) !== (b[1] > point[1])
      && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
    if (crosses) inside = !inside;
  }
  return inside;
};

const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const difference = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];

/** Split a projected edge at every boundary crossing. Inside/outside is
 * constant on each open interval, including across a concave recess. */
const edgeFits = (a: Vec2, b: Vec2, polygon: readonly Vec2[], tolerance: number): boolean => {
  const direction = difference(b, a);
  const cuts = [0, 1];
  for (let i = 0; i < polygon.length; i++) {
    const c = polygon[i]!;
    const side = difference(polygon[(i + 1) % polygon.length]!, c);
    const denominator = cross(direction, side);
    if (Math.abs(denominator) <= EPS.area) continue;
    const offset = difference(c, a);
    const t = cross(offset, side) / denominator;
    const u = cross(offset, direction) / denominator;
    if (t > 0 && t < 1 && u >= -EPS.point && u <= 1 + EPS.point) cuts.push(t);
  }
  cuts.sort((x, y) => x - y);
  return cuts.slice(1).every((end, i) => {
    const mid = (cuts[i]! + end) / 2;
    return pointInPolygon([a[0] + mid * direction[0], a[1] + mid * direction[1]], polygon, tolerance);
  });
};

/** Fixed-orientation containment for the canonical filled outer contours. */
export const apertureContains = (
  opening: CanonicalSection2D,
  projectedObject: CanonicalSection2D,
  tolerance = EPS.projection,
): boolean => projectedObject.polygons.length > 0 && projectedObject.polygons.every(object =>
  object.length >= 3 && opening.polygons.some(polygon =>
    object.every(point => pointInPolygon(point, polygon, tolerance))
    && object.every((a, i) => edgeFits(a, object[(i + 1) % object.length]!, polygon, tolerance))));
