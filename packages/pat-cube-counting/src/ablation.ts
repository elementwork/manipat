import { voxelFaceCellKeys, type VoxelFaceKind } from "./render.js";
import { VoxelStructure, type CubeCoordinate } from "./voxel-grid.js";

/**
 * Column ablation: a figure is ambiguous when a whole column can be removed
 * (or a column added at an empty footprint position) without changing the
 * rendered silhouette, while some painted-face category count changes. The
 * examinee sees the same silhouette either way, so no counting rule can
 * recover the generator's answer; DAT convention only licenses hidden cubes
 * that are structurally necessary.
 *
 * Addition candidates are the empty cells inside the footprint bounding box
 * (heights 1..maxHeight+1). A hidden column that could be added *outside*
 * the bounding box, behind a tall back-edge column, is resolved by the
 * standing convention "assume no unnecessary hidden cubes" and is not an
 * ambiguity of the figure as drawn; rejecting it would reject every figure
 * with a tall back column. Inside the bounding box the empty cell is part
 * of the figure's extent, so a silhouette-preserving addition there is
 * treated as ambiguous, matching the audit's add/remove ablation rule.
 */
export interface ColumnAblationViolation {
  readonly type: "remove-column" | "add-column";
  readonly x: number;
  readonly y: number;
  /** Added column height; only for "add-column". */
  readonly height?: number;
}

const columnKey = (x: number, y: number): string => `${x},${y}`;

interface ColumnIndex {
  readonly columns: ReadonlyMap<string, readonly CubeCoordinate[]>;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly maxHeight: number;
}

const indexColumns = (structure: VoxelStructure): ColumnIndex => {
  const columns = new Map<string, CubeCoordinate[]>();
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxHeight = 0;
  for (const cube of structure.coordinates()) {
    const key = columnKey(cube.x, cube.y);
    const column = columns.get(key) ?? [];
    column.push(cube);
    columns.set(key, column);
    minX = Math.min(minX, cube.x);
    maxX = Math.max(maxX, cube.x);
    minY = Math.min(minY, cube.y);
    maxY = Math.max(maxY, cube.y);
    maxHeight = Math.max(maxHeight, cube.z + 1);
  }
  return { columns, minX, maxX, minY, maxY, maxHeight };
};

type CellKeyCache = Map<string, readonly [string, string]>;

const cellKeysOf = (
  cache: CellKeyCache,
  cube: CubeCoordinate,
  kind: VoxelFaceKind,
): readonly [string, string] => {
  const key = `${cube.x},${cube.y},${cube.z},${kind}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const cellKeys = voxelFaceCellKeys(cube, kind);
  cache.set(key, cellKeys);
  return cellKeys;
};

/**
 * Silhouette cell coverage and painted-face category counts contributed by
 * the given columns of a structure. Only these columns are inspected, so
 * ablation candidates cost O(column) instead of O(figure).
 */
const columnContributions = (
  structure: VoxelStructure,
  columns: ReadonlyMap<string, readonly CubeCoordinate[]>,
  cache: CellKeyCache,
): { readonly coverage: ReadonlyMap<string, number>; readonly paintedCounts: readonly number[] } => {
  const coverage = new Map<string, number>();
  const paintedCounts = [0, 0, 0, 0, 0, 0];
  const addFace = (cube: CubeCoordinate, kind: VoxelFaceKind): void => {
    for (const cellKey of cellKeysOf(cache, cube, kind)) {
      coverage.set(cellKey, (coverage.get(cellKey) ?? 0) + 1);
    }
  };
  for (const cubes of columns.values()) {
    for (const cube of cubes) {
      const painted = structure.exposedFaceCount(cube.x, cube.y, cube.z);
      paintedCounts[painted] = (paintedCounts[painted] ?? 0) + 1;
      if (!structure.has(cube.x, cube.y, cube.z + 1)) addFace(cube, "top");
      if (!structure.has(cube.x + 1, cube.y, cube.z)) addFace(cube, "x-max");
      if (!structure.has(cube.x, cube.y + 1, cube.z)) addFace(cube, "y-max");
    }
  }
  return { coverage, paintedCounts };
};

/**
 * Find column ablation violations. Only the modified column and its four
 * side neighbours can change exposed faces or painted counts, so each
 * candidate is checked by local delta against the base silhouette coverage
 * instead of rebuilding the whole figure.
 */
export const findColumnAblationViolations = (
  structure: VoxelStructure,
  limit = Number.POSITIVE_INFINITY,
): readonly ColumnAblationViolation[] => {
  if (structure.size === 0) return [];
  const index = indexColumns(structure);
  const cache: CellKeyCache = new Map();
  const baseCoverage = columnContributions(structure, index.columns, cache).coverage;
  const violations: ColumnAblationViolation[] = [];

  const isViolation = (x: number, y: number, addedHeight: number): boolean => {
    const affectedKeys = [
      columnKey(x, y),
      columnKey(x + 1, y),
      columnKey(x - 1, y),
      columnKey(x, y + 1),
      columnKey(x, y - 1),
    ];
    const beforeColumns = new Map<string, readonly CubeCoordinate[]>();
    const afterColumns = new Map<string, readonly CubeCoordinate[]>();
    for (const key of affectedKeys) {
      beforeColumns.set(key, index.columns.get(key) ?? []);
      afterColumns.set(key, index.columns.get(key) ?? []);
    }
    const addedCubes: CubeCoordinate[] = [];
    for (let z = 0; z < addedHeight; z += 1) addedCubes.push({ x, y, z });
    afterColumns.set(columnKey(x, y), addedCubes);

    const modifiedCubes = structure.coordinates().filter(
      (cube) => !(cube.x === x && cube.y === y),
    );
    modifiedCubes.push(...addedCubes);
    const modified = new VoxelStructure(modifiedCubes);

    const before = columnContributions(structure, beforeColumns, cache);
    const after = columnContributions(modified, afterColumns, cache);
    if (before.paintedCounts.every((count, painted) => count === after.paintedCounts[painted])) {
      return false;
    }
    const touchedCells = new Set([...before.coverage.keys(), ...after.coverage.keys()]);
    for (const cellKey of touchedCells) {
      const base = baseCoverage.get(cellKey) ?? 0;
      const afterCoverage = base - (before.coverage.get(cellKey) ?? 0)
        + (after.coverage.get(cellKey) ?? 0);
      if ((base > 0) !== (afterCoverage > 0)) return false;
    }
    return true;
  };

  for (const key of index.columns.keys()) {
    const [x = 0, y = 0] = key.split(",").map(Number);
    if (isViolation(x, y, 0)) {
      violations.push({ type: "remove-column", x, y });
      if (violations.length >= limit) return violations;
    }
  }
  for (let x = index.minX; x <= index.maxX; x += 1) {
    for (let y = index.minY; y <= index.maxY; y += 1) {
      if (index.columns.has(columnKey(x, y))) continue;
      for (let height = 1; height <= index.maxHeight + 1; height += 1) {
        if (isViolation(x, y, height)) {
          violations.push({ type: "add-column", x, y, height });
          if (violations.length >= limit) return violations;
        }
      }
    }
  }
  return violations;
};

/** True when no column can be added/removed without changing the silhouette. */
export const passesColumnAblation = (structure: VoxelStructure): boolean =>
  findColumnAblationViolations(structure, 1).length === 0;
