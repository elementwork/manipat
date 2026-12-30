import { createRandomSource, type RandomSource, type Vec2, type Vec3 } from "@manipat/core";
import { areFacesAdjacent, buildFaceAdjacency } from "./adjacency.js";
import { faceOutwardNormal, orientPolyhedronFaces } from "./patterns.js";
import { createNetFoldSolver } from "./solver.js";
import type {
  LogicalPolyhedron,
  NetConnection,
  NetFace,
  PolyhedronNet,
} from "./types.js";

/**
 * Legacy fixed hinge trees for the static solids, retained for previews
 * and deterministic layout requests. The layout itself is produced by
 * the same rigid unfolding as sampled nets: the previous hand-drawn
 * coordinates were mirror layouts (invisible while solids were
 * unmarked and achiral, wrong once markings carry chirality), and they
 * also froze the static solids' dimensions.
 */
const LEGACY_TREES: Readonly<Partial<Record<
  LogicalPolyhedron["id"],
  { readonly rootFaceId: string; readonly connections: readonly NetConnection[] }
>>> = {
  cube: {
    rootFaceId: "front",
    connections: [
      { faceA: "front", faceB: "left" }, { faceA: "front", faceB: "right" },
      { faceA: "front", faceB: "top" }, { faceA: "front", faceB: "bottom" },
      { faceA: "top", faceB: "back" },
    ],
  },
  "triangular-prism": {
    rootFaceId: "rect-12",
    connections: [
      { faceA: "rect-01", faceB: "rect-12" },
      { faceA: "rect-12", faceB: "rect-20" },
      { faceA: "rect-12", faceB: "triangle-a" },
      { faceA: "rect-12", faceB: "triangle-b" },
    ],
  },
  "square-pyramid": {
    rootFaceId: "base",
    connections: [
      { faceA: "base", faceB: "side-front" }, { faceA: "base", faceB: "side-right" },
      { faceA: "base", faceB: "side-back" }, { faceA: "base", faceB: "side-left" },
    ],
  },
};

const distance3 = (a: Vec3, b: Vec3): number => Math.hypot(
  b[0] - a[0],
  b[1] - a[1],
  b[2] - a[2],
);

const distance2 = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

interface PrismNetDefinition {
  readonly profileVertexIds: readonly number[];
  readonly backProfileVertexIds: readonly number[];
  readonly sideFaceIds: readonly string[];
  readonly frontFaceId: string;
  readonly backFaceId: string;
}

export type NetLayoutStyle =
  | "legacy"
  | "strip-split-a"
  | "strip-split-b"
  | "fan-hub"
  | "spanning-tree";

export interface NetWithStyle {
  readonly net: PolyhedronNet;
  readonly style: NetLayoutStyle;
}

const prismDefinition = (polyhedron: LogicalPolyhedron): PrismNetDefinition | undefined => {
  switch (polyhedron.id) {
    case "trapezoidal-prism":
      return {
        profileVertexIds: [0, 1, 2, 3],
        backProfileVertexIds: [4, 5, 6, 7],
        sideFaceIds: ["side-bottom", "side-right", "side-top", "side-left"],
        frontFaceId: "end-front",
        backFaceId: "end-back",
      };
    case "house-prism":
      return {
        profileVertexIds: [0, 1, 2, 3, 4],
        backProfileVertexIds: [5, 6, 7, 8, 9],
        sideFaceIds: ["side-bottom", "side-right", "roof-right", "roof-left", "side-left"],
        frontFaceId: "end-front",
        backFaceId: "end-back",
      };
    default: {
      if (!polyhedron.id.startsWith("profile-") || polyhedron.vertices.length % 2 !== 0) return undefined;
      const count = polyhedron.vertices.length / 2;
      if (count < 3) return undefined;
      return {
        profileVertexIds: Array.from({ length: count }, (_, index) => index),
        backProfileVertexIds: Array.from({ length: count }, (_, index) => index + count),
        sideFaceIds: Array.from({ length: count }, (_, index) => `side-${index}`),
        frontFaceId: "end-front",
        backFaceId: "end-back",
      };
    }
  }
};

const profile2d = (vertices: readonly Vec3[]): readonly Vec2[] => {
  const first = vertices[0];
  if (first === undefined) return [];
  return vertices.map(([x, , z]): Vec2 => [x - first[0], -(z - first[2])]);
};

const polygonCenter = (polygon: readonly Vec2[]): Vec2 => [
  polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
  polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
];

const signedArea = (polygon: readonly Vec2[]): number => polygon.reduce((sum, [x1, y1], index) => {
  const [x2, y2] = polygon[(index + 1) % polygon.length] ?? [x1, y1];
  return sum + x1 * y2 - x2 * y1;
}, 0) / 2;

const reflectAcrossLine = (point: Vec2, a: Vec2, b: Vec2): Vec2 => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const denominator = dx * dx + dy * dy;
  if (denominator <= 1e-12) return point;
  const t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / denominator;
  const projection: Vec2 = [a[0] + t * dx, a[1] + t * dy];
  return [2 * projection[0] - point[0], 2 * projection[1] - point[1]];
};

const placeProfileOnHorizontalEdge = (
  profile: readonly Vec2[],
  edgeIndex: number,
  targetA: Vec2,
  targetB: Vec2,
  desiredSide: "above" | "below",
): readonly Vec2[] => {
  const sourceA = profile[edgeIndex];
  const sourceB = profile[(edgeIndex + 1) % profile.length];
  if (sourceA === undefined || sourceB === undefined) return profile;
  const sourceDx = sourceB[0] - sourceA[0];
  const sourceDy = sourceB[1] - sourceA[1];
  const targetDx = targetB[0] - targetA[0];
  const targetDy = targetB[1] - targetA[1];
  const sourceLength = Math.max(1e-12, Math.hypot(sourceDx, sourceDy));
  const targetLength = Math.hypot(targetDx, targetDy);
  const cosine = (sourceDx * targetDx + sourceDy * targetDy) / (sourceLength * Math.max(1e-12, targetLength));
  const sine = (sourceDx * targetDy - sourceDy * targetDx) / (sourceLength * Math.max(1e-12, targetLength));
  const scale = targetLength / sourceLength;
  let transformed = profile.map(([x, y]): Vec2 => {
    const rx = x - sourceA[0];
    const ry = y - sourceA[1];
    return [
      targetA[0] + (rx * cosine - ry * sine) * scale,
      targetA[1] + (rx * sine + ry * cosine) * scale,
    ];
  });
  const center = polygonCenter(transformed);
  const shouldReflect = desiredSide === "above"
    ? center[1] < targetA[1]
    : center[1] > targetA[1];
  if (shouldReflect) transformed = transformed.map(([x, y]): Vec2 => [x, 2 * targetA[1] - y]);
  return transformed;
};

const prismGeometry = (
  polyhedron: LogicalPolyhedron,
  definition: PrismNetDefinition,
): {
  readonly profile: readonly Vec2[];
  readonly depth: number;
  readonly edgeLengths: readonly number[];
} => {
  const front = definition.profileVertexIds.map((id) => polyhedron.vertices[id]);
  const back = definition.backProfileVertexIds.map((id) => polyhedron.vertices[id]);
  if (front.some((vertex) => vertex === undefined) || back.some((vertex) => vertex === undefined)) {
    throw new TypeError(`Polyhedron ${polyhedron.id} has incomplete prism profile vertices`);
  }
  const typedFront = front as readonly Vec3[];
  const typedBack = back as readonly Vec3[];
  return {
    profile: profile2d(typedFront),
    depth: distance3(typedFront[0]!, typedBack[0]!),
    edgeLengths: typedFront.map((vertex, index) =>
      distance3(vertex, typedFront[(index + 1) % typedFront.length]!)),
  };
};

const buildStripPrismNet = (
  polyhedron: LogicalPolyhedron,
  definition: PrismNetDefinition,
  frontIndex: number,
  backIndex: number,
): PolyhedronNet => {
  const { profile, depth, edgeLengths } = prismGeometry(polyhedron, definition);
  const cursors: number[] = [];
  let cursor = 0;
  const sideFaces: NetFace[] = definition.sideFaceIds.map((faceId, index) => {
    cursors.push(cursor);
    const width = edgeLengths[index] ?? 0;
    const polygon: readonly Vec2[] = [
      [cursor, 0], [cursor + width, 0], [cursor + width, depth], [cursor, depth],
    ];
    cursor += width;
    return { faceId, polygon };
  });

  const safeFront = ((frontIndex % sideFaces.length) + sideFaces.length) % sideFaces.length;
  const safeBack = ((backIndex % sideFaces.length) + sideFaces.length) % sideFaces.length;
  const frontX = cursors[safeFront] ?? 0;
  const backX = cursors[safeBack] ?? 0;
  const frontWidth = edgeLengths[safeFront] ?? 0;
  const backWidth = edgeLengths[safeBack] ?? 0;
  const frontPolygon = placeProfileOnHorizontalEdge(
    profile,
    safeFront,
    [frontX, 0],
    [frontX + frontWidth, 0],
    "below",
  );
  const backPolygon = placeProfileOnHorizontalEdge(
    profile,
    safeBack,
    [backX, depth],
    [backX + backWidth, depth],
    "above",
  );

  const connections: NetConnection[] = [];
  for (let index = 0; index < definition.sideFaceIds.length - 1; index += 1) {
    connections.push({
      faceA: definition.sideFaceIds[index]!,
      faceB: definition.sideFaceIds[index + 1]!,
    });
  }
  connections.push(
    { faceA: definition.sideFaceIds[safeFront]!, faceB: definition.frontFaceId },
    { faceA: definition.sideFaceIds[safeBack]!, faceB: definition.backFaceId },
  );

  return {
    polyhedronId: polyhedron.id,
    faces: [
      ...sideFaces,
      { faceId: definition.frontFaceId, polygon: frontPolygon },
      { faceId: definition.backFaceId, polygon: backPolygon },
    ],
    connections,
  };
};

const buildFanPrismNet = (
  polyhedron: LogicalPolyhedron,
  definition: PrismNetDefinition,
  backIndex: number,
): PolyhedronNet => {
  const { profile, depth, edgeLengths } = prismGeometry(polyhedron, definition);
  const area = signedArea(profile);
  const sideFaces: NetFace[] = definition.sideFaceIds.map((faceId, index) => {
    const a = profile[index]!;
    const b = profile[(index + 1) % profile.length]!;
    const edgeLength = Math.max(1e-12, edgeLengths[index] ?? distance2(a, b));
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const outward: Vec2 = area >= 0
      ? [dy / edgeLength, -dx / edgeLength]
      : [-dy / edgeLength, dx / edgeLength];
    const offset: Vec2 = [outward[0] * depth, outward[1] * depth];
    return {
      faceId,
      polygon: [
        a,
        b,
        [b[0] + offset[0], b[1] + offset[1]],
        [a[0] + offset[0], a[1] + offset[1]],
      ],
    };
  });

  const safeBack = ((backIndex % sideFaces.length) + sideFaces.length) % sideFaces.length;
  const sourceA = profile[safeBack]!;
  const sourceB = profile[(safeBack + 1) % profile.length]!;
  const edgeLength = Math.max(1e-12, edgeLengths[safeBack] ?? distance2(sourceA, sourceB));
  const dx = sourceB[0] - sourceA[0];
  const dy = sourceB[1] - sourceA[1];
  const outward: Vec2 = area >= 0
    ? [dy / edgeLength, -dx / edgeLength]
    : [-dy / edgeLength, dx / edgeLength];
  const offset: Vec2 = [outward[0] * depth, outward[1] * depth];
  const outerA: Vec2 = [sourceA[0] + offset[0], sourceA[1] + offset[1]];
  const outerB: Vec2 = [sourceB[0] + offset[0], sourceB[1] + offset[1]];
  const backPolygon = profile.map(([x, y]): Vec2 =>
    reflectAcrossLine([x + offset[0], y + offset[1]], outerA, outerB));

  return {
    polyhedronId: polyhedron.id,
    faces: [
      { faceId: definition.frontFaceId, polygon: profile },
      ...sideFaces,
      { faceId: definition.backFaceId, polygon: backPolygon },
    ],
    connections: [
      ...definition.sideFaceIds.map((faceId): NetConnection => ({
        faceA: definition.frontFaceId,
        faceB: faceId,
      })),
      { faceA: definition.sideFaceIds[safeBack]!, faceB: definition.backFaceId },
    ],
  };
};

const cross = (a: Vec2, b: Vec2, c: Vec2): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * Ear-clipping triangulation of a simple (possibly concave) polygon.
 * Used for exact overlap area: edge-crossing/centre tests miss overlaps
 * whose boundaries align (prism nets align edges constantly), which let
 * visibly overlapping concave-composite nets through.
 */
const triangulatePolygon = (
  polygon: readonly Vec2[],
): readonly (readonly Vec2[])[] => {
  if (polygon.length < 3) return [];
  if (polygon.length === 3) return [polygon];
  const area = signedArea(polygon);
  const points = area >= 0 ? [...polygon] : [...polygon].reverse();
  const indices = points.map((_, index) => index);
  const triangles: Vec2[][] = [];
  const pointInTriangle = (point: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean =>
    cross(a, b, point) >= -1e-12
    && cross(b, c, point) >= -1e-12
    && cross(c, a, point) >= -1e-12;
  let guard = points.length * points.length + 10;
  while (indices.length > 3 && guard > 0) {
    guard -= 1;
    let clippedEar = false;
    for (let position = 0; position < indices.length; position += 1) {
      const previous = points[indices[(position + indices.length - 1) % indices.length]!]!;
      const current = points[indices[position]!]!;
      const next = points[indices[(position + 1) % indices.length]!]!;
      if (cross(previous, current, next) <= 1e-12) continue;
      const blocked = indices.some((index) => {
        const point = points[index]!;
        if (point === previous || point === current || point === next) return false;
        return pointInTriangle(point, previous, current, next);
      });
      if (blocked) continue;
      triangles.push([previous, current, next]);
      indices.splice(position, 1);
      clippedEar = true;
      break;
    }
    if (!clippedEar) break;
  }
  if (indices.length === 3) {
    triangles.push(indices.map((index) => points[index]!));
    return triangles;
  }
  // Degenerate fallback (collinear-heavy polygon): fan from the centroid.
  const center = polygonCenter(polygon);
  return polygon.map((point, index) => [
    center,
    point,
    polygon[(index + 1) % polygon.length]!,
  ]);
};

const clipToConvexPolygon = (
  subject: readonly Vec2[],
  clip: readonly Vec2[],
): readonly Vec2[] => {
  const orientation = signedArea(clip) >= 0 ? 1 : -1;
  let output: Vec2[] = [...subject];
  for (let edge = 0; edge < clip.length && output.length > 0; edge += 1) {
    const a = clip[edge]!;
    const b = clip[(edge + 1) % clip.length]!;
    const side = (point: Vec2): number =>
      orientation * cross(a, b, point);
    const input = output;
    output = [];
    for (let index = 0; index < input.length; index += 1) {
      const current = input[index]!;
      const previous = input[(index + input.length - 1) % input.length]!;
      const currentSide = side(current);
      const previousSide = side(previous);
      if ((currentSide >= -1e-12) !== (previousSide >= -1e-12)) {
        const fraction = previousSide / (previousSide - currentSide);
        output.push([
          previous[0] + (current[0] - previous[0]) * fraction,
          previous[1] + (current[1] - previous[1]) * fraction,
        ]);
      }
      if (currentSide >= -1e-12) output.push(current);
    }
  }
  return output;
};

const polygonsOverlap = (first: NetFace, second: NetFace): boolean => {
  // Bounding-box rejection first; most face pairs are far apart.
  const bounds = (polygon: readonly Vec2[]) => ({
    minX: Math.min(...polygon.map(([x]) => x)),
    maxX: Math.max(...polygon.map(([x]) => x)),
    minY: Math.min(...polygon.map(([, y]) => y)),
    maxY: Math.max(...polygon.map(([, y]) => y)),
  });
  const a = bounds(first.polygon);
  const b = bounds(second.polygon);
  if (a.maxX <= b.minX + 1e-12 || b.maxX <= a.minX + 1e-12
    || a.maxY <= b.minY + 1e-12 || b.maxY <= a.minY + 1e-12) return false;
  let intersectionArea = 0;
  for (const firstTriangle of triangulatePolygon(first.polygon)) {
    for (const secondTriangle of triangulatePolygon(second.polygon)) {
      intersectionArea += Math.abs(
        signedArea(clipToConvexPolygon(firstTriangle, secondTriangle)),
      );
      if (intersectionArea > 1e-9) return true;
    }
  }
  return intersectionArea > 1e-9;
};

const netHasOverlap = (net: PolyhedronNet): boolean => {
  for (let first = 0; first < net.faces.length; first += 1) {
    for (let second = first + 1; second < net.faces.length; second += 1) {
      if (polygonsOverlap(net.faces[first]!, net.faces[second]!)) return true;
    }
  }
  return false;
};

const attachmentOrder = (preferred: number, count: number): readonly number[] =>
  Array.from({ length: count }, (_, index) => index).sort((a, b) => {
    const normalizedPreferred = ((preferred % count) + count) % count;
    const distanceA = Math.min(
      (a - normalizedPreferred + count) % count,
      (normalizedPreferred - a + count) % count,
    );
    const distanceB = Math.min(
      (b - normalizedPreferred + count) % count,
      (normalizedPreferred - b + count) % count,
    );
    return distanceA - distanceB || a - b;
  });

/**
 * Search attachment edges deterministically instead of assuming one pair is
 * valid for every continuously generated profile. The first valid result stays
 * close to the preferred layout while guaranteeing non-overlapping net faces.
 */
const buildSafeStripPrismNet = (
  polyhedron: LogicalPolyhedron,
  definition: PrismNetDefinition,
  preferredFront: number,
  preferredBack: number,
): PolyhedronNet => {
  const count = definition.sideFaceIds.length;
  const fronts = attachmentOrder(preferredFront, count);
  const backs = attachmentOrder(preferredBack, count);
  for (const front of fronts) {
    for (const back of backs) {
      const net = buildStripPrismNet(polyhedron, definition, front, back);
      if (!netHasOverlap(net)) return net;
    }
  }
  throw new TypeError(`Could not construct a non-overlapping strip net for ${polyhedron.id}`);
};

/**
 * Spanning-tree net sampling (batch 4, spec §21.3): the net layout is a
 * random spanning tree of the face-adjacency graph, unfolded rigidly
 * across its hinge edges. This replaces the three deterministic layout
 * routines as the generator's net source, so layout diversity is a
 * measurable distribution (see `netLayoutSignature`) instead of three
 * fixed patterns. Candidate trees whose unfolding overlaps itself,
 * touches along a non-hinge segment, or is excessively elongated are
 * rejected and resampled.
 */
export interface SampledNet {
  readonly net: PolyhedronNet;
  readonly style: NetLayoutStyle;
  /** Canonical hinge-tree signature: sorted "faceA~faceB" pairs. */
  readonly signature: string;
}

export const netLayoutSignature = (net: PolyhedronNet): string =>
  net.connections
    .map(({ faceA, faceB }) => (faceA < faceB ? `${faceA}~${faceB}` : `${faceB}~${faceA}`))
    .sort()
    .join("|");

const subtract3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface UnfoldedFace {
  readonly faceId: string;
  /** Net polygon in the polyhedron face's stored vertex order. */
  readonly polygon: readonly Vec2[];
}

/** Rigidly unfolds one spanning tree of the adjacency graph into the plane. */
const unfoldSpanningTree = (
  polyhedron: LogicalPolyhedron,
  treeEdges: readonly (readonly [number, number])[],
  rootIndex: number,
): PolyhedronNet => {
  const faces = polyhedron.faces;
  const oriented = orientPolyhedronFaces(polyhedron);
  const neighbours = new Map<number, number[]>();
  for (const [a, b] of treeEdges) {
    neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
    neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
  }

  const placed = new Map<number, UnfoldedFace>();
  const rootFace = faces[rootIndex]!;
  const rootVertices = rootFace.vertexIds.map((id) => polyhedron.vertices[id]!);
  const origin = rootVertices[0]!;
  const edge0 = subtract3(rootVertices[1]!, origin);
  const edge0Length = Math.max(1e-12, Math.hypot(...edge0));
  const axisU: Vec3 = [edge0[0] / edge0Length, edge0[1] / edge0Length, edge0[2] / edge0Length];
  const normal = faceOutwardNormal(polyhedron.vertices, oriented[rootIndex]!.vertexIds);
  // Printed side toward the viewer: screen x follows axisU, screen y is
  // the negated in-plane axis cross(normal, axisU).
  const axisV = cross3(normal, axisU);
  placed.set(rootIndex, {
    faceId: rootFace.id,
    polygon: rootVertices.map((vertex): Vec2 => {
      const relative = subtract3(vertex, origin);
      return [dot3(relative, axisU), -dot3(relative, axisV)];
    }),
  });

  const queue = [rootIndex];
  while (queue.length > 0) {
    const faceIndex = queue.shift()!;
    const face = faces[faceIndex]!;
    const placedFace = placed.get(faceIndex)!;
    const placedByVertex = new Map(
      face.vertexIds.map((id, position) => [id, placedFace.polygon[position]!] as const),
    );
    for (const neighbourIndex of neighbours.get(faceIndex) ?? []) {
      if (placed.has(neighbourIndex)) continue;
      const neighbour = faces[neighbourIndex]!;
      const shared = neighbour.vertexIds.filter((id) => placedByVertex.has(id));
      if (shared.length !== 2) {
        throw new TypeError(`Faces ${face.id} and ${neighbour.id} do not share one edge`);
      }
      const [sharedA, sharedB] = shared as [number, number];
      const pointA = placedByVertex.get(sharedA)!;
      const pointB = placedByVertex.get(sharedB)!;
      const vertexA = polyhedron.vertices[sharedA]!;
      const vertexB = polyhedron.vertices[sharedB]!;
      const edgeVector = subtract3(vertexB, vertexA);
      const edgeLength = Math.max(1e-12, Math.hypot(...edgeVector));
      const screenEdge: Vec2 = [pointB[0] - pointA[0], pointB[1] - pointA[1]];
      const screenLength = Math.max(1e-12, Math.hypot(...screenEdge));
      const along: Vec2 = [screenEdge[0] / screenLength, screenEdge[1] / screenLength];
      const perpendicular: Vec2 = [-along[1], along[0]];
      // Rigid placement in the hinge edge's face-local frame: each vertex
      // keeps its signed coordinates (s along the edge, t along
      // normal x edge-direction) from the 3D face. The sign of t is
      // per-vertex — a concave face extends to both sides of a hinge
      // line, and forcing one side would fold the polygon over itself.
      // Screen offset is s*along - t*perpendicular because the printed
      // side faces the viewer while screen y points down.
      const edgeDirection: Vec3 = [
        edgeVector[0] / edgeLength,
        edgeVector[1] / edgeLength,
        edgeVector[2] / edgeLength,
      ];
      const neighbourNormal = faceOutwardNormal(
        polyhedron.vertices,
        oriented[neighbourIndex]!.vertexIds,
      );
      const inPlanePerpendicular = cross3(neighbourNormal, edgeDirection);
      const polygon = neighbour.vertexIds.map((id): Vec2 => {
        if (id === sharedA) return pointA;
        if (id === sharedB) return pointB;
        const vertex = polyhedron.vertices[id]!;
        const relative = subtract3(vertex, vertexA);
        const s = dot3(relative, edgeDirection);
        const t = dot3(relative, inPlanePerpendicular);
        return [
          pointA[0] + along[0] * s - perpendicular[0] * t,
          pointA[1] + along[1] * s - perpendicular[1] * t,
        ];
      });
      placed.set(neighbourIndex, { faceId: neighbour.id, polygon });
      queue.push(neighbourIndex);
    }
  }
  if (placed.size !== faces.length) {
    throw new TypeError(`Spanning tree does not reach every face of ${polyhedron.id}`);
  }
  return {
    polyhedronId: polyhedron.id,
    faces: faces.map((_, index) => placed.get(index)!),
    connections: treeEdges.map(([a, b]): NetConnection => ({
      faceA: faces[a]!.id,
      faceB: faces[b]!.id,
    })),
  };
};

/**
 * True when two net faces share a fully coincident edge segment that is
 * not their hinge (or a hinge pair shares anything but exactly one).
 * The fold solver treats a coincident segment in the drawing as a joined
 * crease, so an accidental full coincidence would constrain the folding
 * wrongly. Partial collinear contact and T-junctions are allowed: prism
 * nets inherently align edges that way, the solver ignores them, and the
 * face outlines remain unambiguous.
 */
const netHasAmbiguousContact = (net: PolyhedronNet): boolean => {
  const tolerance = 1e-9;
  const connected = new Set(
    net.connections.map(({ faceA, faceB }) =>
      faceA < faceB ? `${faceA}|${faceB}` : `${faceB}|${faceA}`),
  );
  const edgesOf = (polygon: readonly Vec2[]): Array<readonly [Vec2, Vec2]> =>
    polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]!] as const);
  for (let first = 0; first < net.faces.length; first += 1) {
    for (let second = first + 1; second < net.faces.length; second += 1) {
      const faceA = net.faces[first]!;
      const faceB = net.faces[second]!;
      const hingePair = connected.has(
        faceA.faceId < faceB.faceId
          ? `${faceA.faceId}|${faceB.faceId}`
          : `${faceB.faceId}|${faceA.faceId}`,
      );
      let coincidentSegments = 0;
      for (const [a, b] of edgesOf(faceA.polygon)) {
        for (const [c, d] of edgesOf(faceB.polygon)) {
          if (distance2(a, b) <= tolerance || distance2(c, d) <= tolerance) continue;
          if ((distance2(a, d) <= 1e-7 && distance2(b, c) <= 1e-7)
            || (distance2(a, c) <= 1e-7 && distance2(b, d) <= 1e-7)) {
            coincidentSegments += 1;
          }
        }
      }
      if (hingePair ? coincidentSegments !== 1 : coincidentSegments !== 0) {
        return true;
      }
    }
  }
  return false;
};

/**
 * True when faces touch along a partial segment or T-junction. Such nets
 * are geometrically valid (faces tile without overlap) but read as
 * overlapping flaps, so sampling prefers layouts without partial
 * contact and only accepts them when clean layouts are scarce.
 */
const netHasPartialContact = (net: PolyhedronNet): boolean => {
  const connected = new Set(
    net.connections.map(({ faceA, faceB }) =>
      faceA < faceB ? `${faceA}|${faceB}` : `${faceB}|${faceA}`),
  );
  const edgesOf = (polygon: readonly Vec2[]): Array<readonly [Vec2, Vec2]> =>
    polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]!] as const);
  for (let first = 0; first < net.faces.length; first += 1) {
    for (let second = first + 1; second < net.faces.length; second += 1) {
      const faceA = net.faces[first]!;
      const faceB = net.faces[second]!;
      const hingePair = connected.has(
        faceA.faceId < faceB.faceId
          ? `${faceA.faceId}|${faceB.faceId}`
          : `${faceB.faceId}|${faceA.faceId}`,
      );
      for (const [a, b] of edgesOf(faceA.polygon)) {
        const lengthAB = distance2(a, b);
        if (lengthAB <= 1e-9) continue;
        for (const [c, d] of edgesOf(faceB.polygon)) {
          const lengthCD = distance2(c, d);
          if (lengthCD <= 1e-9) continue;
          const collinear = Math.abs(cross(a, b, c)) / lengthAB <= 1e-7
            && Math.abs(cross(a, b, d)) / lengthAB <= 1e-7;
          if (!collinear) continue;
          const direction: Vec2 = [(b[0] - a[0]) / lengthAB, (b[1] - a[1]) / lengthAB];
          const project = (point: Vec2): number =>
            (point[0] - a[0]) * direction[0] + (point[1] - a[1]) * direction[1];
          const overlap = Math.min(lengthAB, Math.max(project(c), project(d)))
            - Math.max(0, Math.min(project(c), project(d)));
          if (overlap <= 1e-7) continue;
          const fullCoincidence = Math.abs(overlap - lengthAB) <= 1e-7
            && Math.abs(overlap - lengthCD) <= 1e-7;
          if (hingePair && fullCoincidence) continue;
          return true;
        }
      }
    }
  }
  return false;
};

const netAspectRatio = (net: PolyhedronNet): number => {
  const points = net.faces.flatMap(({ polygon }) => polygon);
  const width = Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x));
  const height = Math.max(...points.map(([, y]) => y)) - Math.min(...points.map(([, y]) => y));
  return Math.max(width, height) / Math.max(1e-9, Math.min(width, height));
};

/**
 * Samples a net layout from random spanning trees of the face-adjacency
 * graph. Deterministic for a given random source. Falls back to the
 * deterministic layout routines only if no sampled tree unfolds cleanly.
 */
export const createSpanningTreeNet = (
  polyhedron: LogicalPolyhedron,
  random: RandomSource,
  attempts = 60,
): SampledNet => {
  const adjacency = buildFaceAdjacency(polyhedron);
  const faceIndex = new Map(polyhedron.faces.map((face, index) => [face.id, index]));
  const adjacencyEdges = adjacency.map(({ faceA, faceB }) =>
    [faceIndex.get(faceA)!, faceIndex.get(faceB)!] as const);
  const adjacencyList = new Map<number, number[]>();
  for (const [a, b] of adjacencyEdges) {
    adjacencyList.set(a, [...(adjacencyList.get(a) ?? []), b]);
    adjacencyList.set(b, [...(adjacencyList.get(b) ?? []), a]);
  }
  let best: { net: PolyhedronNet; aspect: number } | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const attemptRandom = random.fork(`tree-${attempt}`);
    const treeEdges: Array<readonly [number, number]> = [];
    if (attempt % 2 === 1) {
      // Depth-first tree: path-like unfoldings (a strip around a prism)
      // succeed far more often for concave solids, whose fan layouts
      // overlap in the notch. Alternating with Kruskal keeps layout
      // diversity while raising the clean-unfolding rate.
      const start = attemptRandom.fork("dfs-root")
        .int(0, polyhedron.faces.length - 1);
      const visited = new Set([start]);
      const stack = [start];
      while (stack.length > 0 && treeEdges.length < polyhedron.faces.length - 1) {
        const current = stack[stack.length - 1]!;
        const options = attemptRandom.fork(`dfs-${current}-${visited.size}`)
          .shuffle(adjacencyList.get(current) ?? [])
          .filter((neighbour) => !visited.has(neighbour));
        if (options.length === 0) {
          stack.pop();
          continue;
        }
        const next = options[0]!;
        visited.add(next);
        treeEdges.push([current, next] as const);
        stack.push(next);
      }
    } else {
      const shuffled = attemptRandom.shuffle(adjacencyEdges);
      const parent = polyhedron.faces.map((_, index) => index);
      const find = (value: number): number => {
        let root = value;
        while (parent[root] !== root) root = parent[root]!;
        return root;
      };
      for (const [a, b] of shuffled) {
        const rootA = find(a);
        const rootB = find(b);
        if (rootA === rootB) continue;
        parent[rootA] = rootB;
        treeEdges.push([a, b]);
        if (treeEdges.length === polyhedron.faces.length - 1) break;
      }
    }
    if (treeEdges.length !== polyhedron.faces.length - 1) continue;
    const rootIndex = random.fork(`root-${attempt}`).int(0, polyhedron.faces.length - 1);
    let net: PolyhedronNet;
    try {
      net = unfoldSpanningTree(polyhedron, treeEdges, rootIndex);
    } catch {
      continue;
    }
    if (netHasOverlap(net) || netHasAmbiguousContact(net)) continue;
    const aspect = netAspectRatio(net);
    // Compactness keeps the net from sprawling diagonally, which would
    // shrink the folded choices under the shared display scale.
    const points = net.faces.flatMap(({ polygon }) => polygon);
    const bboxArea = (Math.max(...points.map(([x]) => x))
      - Math.min(...points.map(([x]) => x)))
      * (Math.max(...points.map(([, y]) => y))
        - Math.min(...points.map(([, y]) => y)));
    const faceArea = net.faces.reduce(
      (sum, { polygon }) => sum + Math.abs(signedArea(polygon)),
      0,
    );
    const compactness = bboxArea / Math.max(1e-9, faceArea);
    const partialContact = netHasPartialContact(net);
    if ((aspect <= 2.4 && compactness <= 2.6 && !partialContact)
      || (attempt >= attempts / 2 && aspect <= 3.2)) {
      return { net, style: "spanning-tree", signature: netLayoutSignature(net) };
    }
    if (best === null || aspect < best.aspect) best = { net, aspect };
  }
  if (best !== null) {
    return { net: best.net, style: "spanning-tree", signature: netLayoutSignature(best.net) };
  }
  if (prismDefinition(polyhedron) === undefined && LEGACY_TREES[polyhedron.id] === undefined) {
    throw new TypeError(`Could not unfold a non-overlapping net for ${polyhedron.id}`);
  }
  const fallback = createNetWithStyle(polyhedron, random.fork("fallback").int(0, 2));
  return {
    net: fallback.net,
    style: fallback.style,
    signature: netLayoutSignature(fallback.net),
  };
};

export const createNetWithStyle = (
  polyhedron: LogicalPolyhedron,
  variant = 0,
): NetWithStyle => {
  const definition = prismDefinition(polyhedron);
  if (definition === undefined) {
    const legacyTree = LEGACY_TREES[polyhedron.id];
    if (legacyTree !== undefined) {
      const faceIndex = new Map(polyhedron.faces.map((face, index) => [face.id, index]));
      const treeEdges = legacyTree.connections.map(({ faceA, faceB }) =>
        [faceIndex.get(faceA)!, faceIndex.get(faceB)!] as const);
      return {
        net: unfoldSpanningTree(
          polyhedron,
          treeEdges,
          faceIndex.get(legacyTree.rootFaceId)!,
        ),
        style: "legacy",
      };
    }
    // Generic fallback (e.g. concave composites): deterministic sampled
    // spanning-tree unfolding keyed by the variant.
    const sampled = createSpanningTreeNet(
      polyhedron,
      createRandomSource(`net-${polyhedron.id}-${variant}`),
    );
    return { net: sampled.net, style: sampled.style };
  }

  const count = definition.sideFaceIds.length;
  const normalizedVariant = ((variant % 3) + 3) % 3;
  if (normalizedVariant === 1) {
    const fan = buildFanPrismNet(polyhedron, definition, Math.floor(count / 2));
    if (!netHasOverlap(fan)) return { net: fan, style: "fan-hub" };
    return {
      net: buildSafeStripPrismNet(polyhedron, definition, 0, Math.max(1, Math.floor(count / 2))),
      style: "strip-split-a",
    };
  }
  if (normalizedVariant === 2) {
    return {
      net: buildSafeStripPrismNet(
        polyhedron,
        definition,
        Math.floor(count / 3),
        Math.floor(count * 2 / 3),
      ),
      style: "strip-split-b",
    };
  }
  return {
    net: buildSafeStripPrismNet(polyhedron, definition, 0, Math.max(1, Math.floor(count / 2))),
    style: "strip-split-a",
  };
};

export const createNet = (polyhedron: LogicalPolyhedron, variant = 0): PolyhedronNet =>
  createNetWithStyle(polyhedron, variant).net;

export interface NetVerification {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

/**
 * Undirected congruence between a net polygon and a solid face: the full
 * pairwise-distance matrices must agree under some cyclic shift, in either
 * traversal direction. (Traversal direction relative to the printed side
 * is the fold solver's concern; this checks true face dimensions, which
 * the audit found verifyNet never verified.)
 */
const netFaceMatchesSolidFace = (
  polygon: readonly Vec2[],
  vertexIds: readonly number[],
  vertices: readonly Vec3[],
  tolerance: number,
): boolean => {
  const size = polygon.length;
  if (size !== vertexIds.length || size < 3) return false;
  const solidPoints = vertexIds.map((id) => vertices[id]);
  if (solidPoints.some((point) => point === undefined)) return false;
  const points = solidPoints as readonly Vec3[];
  for (const direction of [1, -1] as const) {
    for (let shift = 0; shift < size; shift += 1) {
      let matches = true;
      for (let first = 0; first < size && matches; first += 1) {
        for (let second = 0; second < size; second += 1) {
          const solidFirst = points[((shift + direction * first) % size + size) % size]!;
          const solidSecond = points[((shift + direction * second) % size + size) % size]!;
          if (Math.abs(distance2(polygon[first]!, polygon[second]!)
            - distance3(solidFirst, solidSecond)) > tolerance) {
            matches = false;
            break;
          }
        }
      }
      if (matches) return true;
    }
  }
  return false;
};

export const verifyNet = (
  polyhedron: LogicalPolyhedron,
  net: PolyhedronNet,
): NetVerification => {
  const errors: string[] = [];
  const adjacency = buildFaceAdjacency(polyhedron);
  const faceIds = new Set(polyhedron.faces.map(({ id }) => id));
  const netIds = new Set(net.faces.map(({ faceId }) => faceId));
  if (net.polyhedronId !== polyhedron.id) errors.push("Net polyhedron id does not match");
  if (netIds.size !== faceIds.size || [...faceIds].some((id) => !netIds.has(id))) errors.push("Net does not contain every face exactly once");
  if (net.connections.length !== polyhedron.faces.length - 1) errors.push("Net connections do not form a spanning tree");
  if (net.connections.some(({ faceA, faceB }) => !areFacesAdjacent(adjacency, faceA, faceB))) errors.push("Net contains a non-adjacent face connection");
  const reached = new Set<string>([net.faces[0]?.faceId ?? ""]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const { faceA, faceB } of net.connections) {
      if (reached.has(faceA) && !reached.has(faceB)) { reached.add(faceB); changed = true; }
      if (reached.has(faceB) && !reached.has(faceA)) { reached.add(faceA); changed = true; }
    }
  }
  if (reached.size !== net.faces.length) errors.push("Net is disconnected");
  if (netHasOverlap(net)) errors.push("Net faces overlap");
  // Hinge structure from presentation geometry alone: connections form a
  // tree and each shares exactly one coincident edge segment in the plane,
  // with no unconnected pair of faces sharing a segment.
  if (!createNetFoldSolver(net).validNet) {
    errors.push("Net hinge connections do not share true coincident edges");
  }
  const extent = Math.max(
    ...polyhedron.vertices.flatMap((vertex) => vertex.map(Math.abs)),
    1e-9,
  );
  const tolerance = extent * 1e-6;
  for (const netFace of net.faces) {
    const solidFace = polyhedron.faces.find(({ id }) => id === netFace.faceId);
    if (solidFace === undefined
      || !netFaceMatchesSolidFace(
        netFace.polygon,
        solidFace.vertexIds,
        polyhedron.vertices,
        tolerance,
      )) {
      errors.push(`Net face ${netFace.faceId} dimensions do not match the solid face`);
    }
  }
  return { valid: errors.length === 0, errors };
};
