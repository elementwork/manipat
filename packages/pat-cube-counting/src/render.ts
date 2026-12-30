import type { Vec2 } from "@manipat/core";
import { svgDocument, svgPolygon } from "@manipat/svg";
import type { CubeCoordinate, VoxelStructure } from "./voxel-grid.js";

/** Scale factor to convert unit coordinates to pixel-scale coordinates matching golden SVG format. */
const SCALE = 50;
const COS_30 = Math.sqrt(3) / 2;
const project = (x: number, y: number, z: number): Vec2 => [
  (x - y) * COS_30 * SCALE,
  ((x + y) * 0.5 - z) * SCALE,
];

/**
 * This projection collapses the +X/+Y/+Z viewing ray, so the visible cube
 * planes are top, x-max, and y-max. Using x-min/y-min draws the rear planes;
 * their shared vertical edge projects through the top diamond and makes cubes
 * look open or flat.
 */
export type VoxelFaceKind = "top" | "x-max" | "y-max";

export interface VoxelFace {
  readonly cube: CubeCoordinate;
  readonly kind: VoxelFaceKind;
  readonly polygon: readonly Vec2[];
  /** Painter depth: larger is nearer the camera. */
  readonly depth: number;
}

const facePolygon = (cube: CubeCoordinate, kind: VoxelFaceKind): readonly Vec2[] => {
  const { x, y, z } = cube;
  if (kind === "top") {
    return [
      project(x, y, z + 1),
      project(x + 1, y, z + 1),
      project(x + 1, y + 1, z + 1),
      project(x, y + 1, z + 1),
    ];
  }
  if (kind === "x-max") {
    return [
      project(x + 1, y, z),
      project(x + 1, y + 1, z),
      project(x + 1, y + 1, z + 1),
      project(x + 1, y, z + 1),
    ];
  }
  return [
    project(x, y + 1, z),
    project(x + 1, y + 1, z),
    project(x + 1, y + 1, z + 1),
    project(x, y + 1, z + 1),
  ];
};

const isExposed = (structure: VoxelStructure, cube: CubeCoordinate, kind: VoxelFaceKind): boolean => {
  const { x, y, z } = cube;
  if (kind === "top") return !structure.has(x, y, z + 1);
  if (kind === "x-max") return !structure.has(x + 1, y, z);
  return !structure.has(x, y + 1, z);
};

const faceDepth = (cube: CubeCoordinate, kind: VoxelFaceKind): number => {
  const x = cube.x + (kind === "x-max" ? 1 : 0.5);
  const y = cube.y + (kind === "y-max" ? 1 : 0.5);
  const z = cube.z + (kind === "top" ? 1 : 0.5);
  // Points displaced by +[1,1,1] project to the same screen location and are
  // nearer this camera. Paint smaller x+y+z first, then nearer faces last.
  return x + y + z;
};

/**
 * The two triangular silhouette cells a face covers, in exact integer screen
 * coordinates (a = x - y, b = x + y - 2z). Every camera-facing face is a
 * rhombus made of two cells of this triangular grid, and face edges always
 * lie on grid lines, so coverage of a face by other faces is constant within
 * each cell. That makes fully-covered-face culling and silhouette comparison
 * exact integer set operations instead of polygon clipping.
 */
export const voxelFaceCellKeys = (
  cube: CubeCoordinate,
  kind: VoxelFaceKind,
): readonly [string, string] => {
  const a = cube.x - cube.y;
  const b = cube.x + cube.y - 2 * cube.z;
  const cell = (p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]): string =>
    [p, q, r].map(([u, v]) => `${u}:${v}`).sort().join("|");
  if (kind === "top") {
    return [
      cell([a, b - 2], [a + 1, b - 1], [a, b]),
      cell([a, b - 2], [a, b], [a - 1, b - 1]),
    ];
  }
  if (kind === "x-max") {
    return [
      cell([a + 1, b + 1], [a, b + 2], [a, b]),
      cell([a + 1, b + 1], [a, b], [a + 1, b - 1]),
    ];
  }
  return [
    cell([a - 1, b + 1], [a, b + 2], [a, b]),
    cell([a - 1, b + 1], [a, b], [a - 1, b - 1]),
  ];
};

type GridPoint = readonly [number, number];

/** The two triangular cells of a face, as grid-point triples. */
const faceCellTriangles = (
  cube: CubeCoordinate,
  kind: VoxelFaceKind,
): readonly [readonly [GridPoint, GridPoint, GridPoint], readonly [GridPoint, GridPoint, GridPoint]] => {
  const a = cube.x - cube.y;
  const b = cube.x + cube.y - 2 * cube.z;
  if (kind === "top") {
    return [
      [[a, b - 2], [a + 1, b - 1], [a, b]],
      [[a, b - 2], [a, b], [a - 1, b - 1]],
    ];
  }
  if (kind === "x-max") {
    return [
      [[a + 1, b + 1], [a, b + 2], [a, b]],
      [[a + 1, b + 1], [a, b], [a + 1, b - 1]],
    ];
  }
  return [
    [[a - 1, b + 1], [a, b + 2], [a, b]],
    [[a - 1, b + 1], [a, b], [a - 1, b - 1]],
  ];
};

/** All exposed camera-facing faces, far-to-near painter order. */
export const exposedVoxelFaces = (structure: VoxelStructure): readonly VoxelFace[] =>
  structure.coordinates().flatMap((cube) =>
    (["top", "x-max", "y-max"] as const)
      .filter((kind) => isExposed(structure, cube, kind))
      .map((kind) => ({
        cube,
        kind,
        polygon: facePolygon(cube, kind),
        depth: faceDepth(cube, kind),
      })))
    .sort((a, b) => a.depth - b.depth);

/**
 * Exposed faces that are not completely covered by nearer faces.
 *
 * A face whose two silhouette cells are both also covered by nearer exposed
 * faces contributes nothing to the rendered image; emitting it anyway would
 * leak hidden geometry through the SVG file (the polygon is present in the
 * file even though it is painted over). Partially covered faces are kept:
 * the nearer face paints over the covered cell, and the visible remainder
 * plus its stroke are part of the line art.
 */
export const visibleVoxelFaces = (structure: VoxelStructure): readonly VoxelFace[] => {
  const exposed = exposedVoxelFaces(structure);
  const nearestDepthByCell = new Map<string, number>();
  for (const face of exposed) {
    for (const cellKey of voxelFaceCellKeys(face.cube, face.kind)) {
      const nearest = nearestDepthByCell.get(cellKey);
      if (nearest === undefined || face.depth > nearest) {
        nearestDepthByCell.set(cellKey, face.depth);
      }
    }
  }
  return exposed.filter((face) =>
    voxelFaceCellKeys(face.cube, face.kind).some(
      (cellKey) => (nearestDepthByCell.get(cellKey) ?? Number.NEGATIVE_INFINITY) <= face.depth,
    ));
};

/** Silhouette of the structure as a set of exact triangular cell keys. */
export const voxelSilhouetteCellKeys = (structure: VoxelStructure): ReadonlySet<string> => {
  const cells = new Set<string>();
  for (const face of exposedVoxelFaces(structure)) {
    for (const cellKey of voxelFaceCellKeys(face.cube, face.kind)) cells.add(cellKey);
  }
  return cells;
};

/**
 * Exact signature of the rendered picture: the silhouette cells plus
 * the set of visible stroke segments, in integer grid coordinates.
 *
 * A segment is visible exactly when it is a rhombus edge of the topmost
 * (last-painted) face covering one of the cells it bounds: buried
 * faces are painted over by the top face's fill, and the rhombus
 * diagonal inside a face carries no stroke. Two structures with the
 * same signature render as the same line art (same outline, same
 * internal lines), which is the precise "same picture" criterion for
 * ablation. It is strictly finer than the silhouette alone: a floating
 * cube filling a screen-space notch in front of a tower leaves the
 * silhouette unchanged but adds visible internal lines, so it is
 * distinguishable in the picture and must not be treated as hidden.
 */
export const voxelPictureSignature = (structure: VoxelStructure): string => {
  // Numeric encodings (grid coordinates are small integers): a point
  // (a, b) becomes one integer, a triangle/segment a packed integer.
  // This runs inside ablation candidate checks, so it avoids building
  // string keys per face.
  const pointId = ([u, v]: GridPoint): number => (u + 512) * 1024 + (v + 512);
  const triangleId = (triangle: readonly [GridPoint, GridPoint, GridPoint]): number => {
    const ids = triangle.map(pointId).sort((p, q) => p - q);
    return ((ids[0] as number) * 1048576 + (ids[1] as number)) * 1048576 + (ids[2] as number);
  };
  // Last face in painter order covering a cell is the one seen there.
  const topFaceByCell = new Map<number, VoxelFace>();
  for (const face of exposedVoxelFaces(structure)) {
    for (const triangle of faceCellTriangles(face.cube, face.kind)) {
      topFaceByCell.set(triangleId(triangle), face);
    }
  }
  const segments = new Set<number>();
  for (const [cell, face] of topFaceByCell) {
    const triangles = faceCellTriangles(face.cube, face.kind);
    for (const triangle of triangles) {
      if (triangleId(triangle) !== cell) continue;
      // Triangle edges: two are rhombus edges (stroked), one is the
      // rhombus diagonal shared with the face's other cell (not
      // stroked). The diagonal is the edge whose endpoints both appear
      // in the other triangle.
      const other = triangles.find((candidate) => triangleId(candidate) !== cell);
      const trianglePointIds = triangle.map(pointId);
      const diagonalPoints = new Set(
        (other ?? []).map(pointId).filter((id) => trianglePointIds.includes(id)),
      );
      const edges: readonly (readonly [number, number])[] = [
        [trianglePointIds[0] as number, trianglePointIds[1] as number],
        [trianglePointIds[1] as number, trianglePointIds[2] as number],
        [trianglePointIds[2] as number, trianglePointIds[0] as number],
      ];
      for (const [p, q] of edges) {
        if (diagonalPoints.has(p) && diagonalPoints.has(q)) continue;
        segments.add(Math.min(p, q) * 1048576 + Math.max(p, q));
      }
    }
  }
  return [
    [...topFaceByCell.keys()].sort((p, q) => p - q).join(";"),
    [...segments].sort((p, q) => p - q).join(";"),
  ].join("#");
};

/**
 * Render DAT-style isometric cube-counting line art.
 *
 * Only visible (exposed and not fully covered) camera-facing faces are
 * emitted. Opaque faces are painted far-to-near, so closer cubes hide rear
 * geometry while the front vertical corner and both side planes remain
 * closed by their polygon strokes.
 */
export const renderVoxelStructure = (structure: VoxelStructure): string => {
  const attrs = {
    fill: "white",
    stroke: "black",
    "stroke-width": 2,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  } as const;

  const visibleFaces = visibleVoxelFaces(structure);
  const polygons = visibleFaces.map(({ polygon }) => svgPolygon(polygon, attrs));
  const points = visibleFaces.flatMap(({ polygon }) => polygon);

  if (points.length === 0) {
    return svgDocument({
      viewBox: [-SCALE, -SCALE, SCALE * 2, SCALE * 2],
      title: "Cube counting structure",
      description: "Empty cube counting structure",
      children: [],
    });
  }

  const minX = Math.min(...points.map(([x]) => x));
  const maxX = Math.max(...points.map(([x]) => x));
  const minY = Math.min(...points.map(([, y]) => y));
  const maxY = Math.max(...points.map(([, y]) => y));
  const pad = SCALE * 0.2;

  return svgDocument({
    viewBox: [minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2],
    title: "Cube counting structure",
    description: "Closed isometric stack of identical cubes",
    children: polygons,
  });
};
