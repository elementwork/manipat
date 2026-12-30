import type { Vec3 } from "@manipat/core";
import type {
  FacePattern,
  FacePatternKind,
  LogicalPolyhedron,
  PresentedFace,
} from "./types.js";

/**
 * Generator-side pattern specification: the same marking as `FacePattern`,
 * but its direction anchor names polyhedron vertex ids instead of indices
 * into a stored polygon order. One spec therefore converts losslessly to
 * the net representation (anchor index into the net polygon order) and to
 * the choice representation (anchor index into the presented cycle order),
 * which is what keeps net and folded rendering in the same face-local
 * coordinates.
 */
export interface FacePatternSpec {
  readonly kind: FacePatternKind;
  readonly anchorVertexId?: number;
  readonly anchorEdgeVertexIds?: readonly [number, number];
  readonly label?: string;
}

export type FacePatternSpecs = Readonly<Record<string, FacePatternSpec>>;

/** Converts a spec to a stored pattern for one concrete vertex order. */
export const patternForVertexOrder = (
  spec: FacePatternSpec,
  vertexIds: readonly number[],
): FacePattern => {
  const pattern: { -readonly [K in keyof FacePattern]: FacePattern[K] } = {
    kind: spec.kind,
  };
  if (spec.anchorVertexId !== undefined) {
    const index = vertexIds.indexOf(spec.anchorVertexId);
    if (index < 0) {
      throw new RangeError(
        `Pattern anchor vertex ${spec.anchorVertexId} is not on its face`,
      );
    }
    pattern.anchorVertex = index;
  }
  if (spec.anchorEdgeVertexIds !== undefined) {
    const [a, b] = spec.anchorEdgeVertexIds;
    const index = vertexIds.findIndex((vertex, position) => {
      const next = vertexIds[(position + 1) % vertexIds.length];
      return (vertex === a && next === b) || (vertex === b && next === a);
    });
    if (index < 0) {
      throw new RangeError(
        `Pattern anchor edge ${a}-${b} is not on its face`,
      );
    }
    pattern.anchorEdge = index;
  }
  if (spec.label !== undefined) pattern.label = spec.label;
  return pattern;
};

/** Recovers the vertex-id spec from a stored pattern on a known cycle. */
export const patternSpecForVertexOrder = (
  pattern: FacePattern,
  vertexIds: readonly number[],
): FacePatternSpec => {
  const spec: { -readonly [K in keyof FacePatternSpec]: FacePatternSpec[K] } = {
    kind: pattern.kind,
  };
  if (pattern.anchorVertex !== undefined) {
    const vertexId = vertexIds[pattern.anchorVertex];
    if (vertexId === undefined) throw new RangeError("Pattern anchor vertex out of range");
    spec.anchorVertexId = vertexId;
  }
  if (pattern.anchorEdge !== undefined) {
    const a = vertexIds[pattern.anchorEdge];
    const b = vertexIds[(pattern.anchorEdge + 1) % vertexIds.length];
    if (a === undefined || b === undefined) throw new RangeError("Pattern anchor edge out of range");
    spec.anchorEdgeVertexIds = [a, b];
  }
  if (pattern.label !== undefined) spec.label = pattern.label;
  return spec;
};

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface OrientedFace {
  readonly faceId: string;
  /** Vertex cycle counter-clockwise seen from outside the solid. */
  readonly vertexIds: readonly number[];
}

/**
 * Orients every face cycle counter-clockwise seen from outside, derived
 * from edge-sharing consistency plus the signed-volume sign. The stored
 * families do not all share one winding (profile-prism side faces wind
 * inward), and a centroid heuristic is unreliable for concave solids, so
 * orientation is reconstructed topologically instead.
 */
export const orientPolyhedronFaces = (
  polyhedron: LogicalPolyhedron,
): readonly OrientedFace[] => {
  const faces = polyhedron.faces;
  const edgeOwners = new Map<string, Array<{ face: number; from: number; to: number }>>();
  faces.forEach((face, faceIndex) => {
    face.vertexIds.forEach((from, position) => {
      const to = face.vertexIds[(position + 1) % face.vertexIds.length]!;
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      edgeOwners.set(key, [...(edgeOwners.get(key) ?? []), { face: faceIndex, from, to }]);
    });
  });

  const flipped: Array<boolean | null> = faces.map(() => null);
  for (let start = 0; start < faces.length; start += 1) {
    if (flipped[start] !== null) continue;
    flipped[start] = false;
    const queue = [start];
    while (queue.length > 0) {
      const faceIndex = queue.shift()!;
      const face = faces[faceIndex]!;
      face.vertexIds.forEach((from, position) => {
        const to = face.vertexIds[(position + 1) % face.vertexIds.length]!;
        const key = from < to ? `${from}:${to}` : `${to}:${from}`;
        for (const owner of edgeOwners.get(key) ?? []) {
          if (owner.face === faceIndex || flipped[owner.face] !== null) continue;
          // Consistently oriented neighbours traverse the shared edge in
          // opposite directions.
          const currentFrom = flipped[faceIndex] ? to : from;
          const neighbourFrom = owner.from;
          flipped[owner.face] = neighbourFrom === currentFrom;
          queue.push(owner.face);
        }
      });
    }
  }

  const cycles = faces.map((face, index) => ({
    faceId: face.id,
    vertexIds: flipped[index] ? [...face.vertexIds].reverse() : [...face.vertexIds],
  }));

  let signedVolume = 0;
  for (const { vertexIds } of cycles) {
    const points = vertexIds.map((id) => polyhedron.vertices[id]!);
    for (let index = 1; index + 1 < points.length; index += 1) {
      signedVolume += dot(points[0]!, cross(points[index]!, points[index + 1]!)) / 6;
    }
  }
  if (signedVolume >= 0) return cycles;
  return cycles.map((cycle) => ({
    faceId: cycle.faceId,
    vertexIds: [...cycle.vertexIds].reverse(),
  }));
};

/** Outward unit normal of an oriented face cycle (Newell). */
export const faceOutwardNormal = (
  vertices: readonly Vec3[],
  vertexIds: readonly number[],
): Vec3 => {
  let normal: Vec3 = [0, 0, 0];
  vertexIds.forEach((from, position) => {
    const a = vertices[from]!;
    const b = vertices[vertexIds[(position + 1) % vertexIds.length]!]!;
    normal = [
      normal[0] + (a[1] - b[1]) * (a[2] + b[2]),
      normal[1] + (a[2] - b[2]) * (a[0] + b[0]),
      normal[2] + (a[0] - b[0]) * (a[1] + b[1]),
    ];
  });
  const length = Math.hypot(...normal);
  if (length <= 1e-12) return [0, 0, 0];
  return [normal[0] / length, normal[1] / length, normal[2] / length];
};

export const faceCentroid = (
  vertices: readonly Vec3[],
  vertexIds: readonly number[],
): Vec3 => [
  vertexIds.reduce((sum, id) => sum + vertices[id]![0], 0) / vertexIds.length,
  vertexIds.reduce((sum, id) => sum + vertices[id]![1], 0) / vertexIds.length,
  vertexIds.reduce((sum, id) => sum + vertices[id]![2], 0) / vertexIds.length,
];

/**
 * Distance from the face centroid to the nearest edge line, in model
 * units. Pattern artwork is scaled by this inradius so it stays inside
 * the face at true size on both the net and the folded solid.
 */
export const faceInradius = (
  vertices: readonly Vec3[],
  vertexIds: readonly number[],
): number => {
  const centroid = faceCentroid(vertices, vertexIds);
  let inradius = Number.POSITIVE_INFINITY;
  vertexIds.forEach((from, position) => {
    const a = vertices[from]!;
    const b = vertices[vertexIds[(position + 1) % vertexIds.length]!]!;
    const edge = subtract(b, a);
    const edgeLength = Math.hypot(...edge);
    if (edgeLength <= 1e-12) return;
    const distance = Math.hypot(...cross(subtract(centroid, a), edge)) / edgeLength;
    inradius = Math.min(inradius, distance);
  });
  return Number.isFinite(inradius) ? inradius : 0;
};

/** Builds the presented (drawn) faces of a choice from pattern specs. */
export const buildPresentedFaces = (
  polyhedron: LogicalPolyhedron,
  specs: FacePatternSpecs,
): readonly PresentedFace[] =>
  orientPolyhedronFaces(polyhedron).map(({ faceId, vertexIds }) => {
    const spec = specs[faceId];
    return {
      faceId,
      vertexIds,
      ...(spec === undefined
        ? {}
        : { pattern: patternForVertexOrder(spec, vertexIds) }),
    };
  });

/** Markings keyed by face id, mirroring the presented faces. */
export const patternsRecord = (
  presentedFaces: readonly PresentedFace[],
): Readonly<Record<string, FacePattern>> =>
  Object.fromEntries(
    presentedFaces.flatMap(({ faceId, pattern }) =>
      pattern === undefined ? [] : [[faceId, pattern] as const]),
  );

/**
 * True when every presented face is planar. Deformation distractors are
 * constrained by this check so no choice draws a twisted non-planar quad
 * (the audit's taper defect) as if it were a real solid face.
 */
export const facesArePlanar = (
  vertices: readonly Vec3[],
  presentedFaces: readonly PresentedFace[],
): boolean =>
  presentedFaces.every(({ vertexIds }) => {
    if (vertexIds.length <= 3) return true;
    const normal = faceOutwardNormal(vertices, vertexIds);
    const centroid = faceCentroid(vertices, vertexIds);
    return vertexIds.every((id) => {
      const vertex = vertices[id]!;
      const distance = Math.abs(
        (vertex[0] - centroid[0]) * normal[0]
        + (vertex[1] - centroid[1]) * normal[1]
        + (vertex[2] - centroid[2]) * normal[2],
      );
      return distance <= 1e-7;
    });
  });
