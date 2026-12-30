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
