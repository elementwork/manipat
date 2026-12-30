import { voxelFaceCellKeys, voxelPictureSignature, type VoxelFaceKind } from "./render.js";
import type { CubeCoordinate, VoxelStructure } from "./voxel-grid.js";

/**
 * Ablation: a figure is ambiguous when cubes can be removed (or added)
 * without changing the rendered silhouette, while some painted-face
 * category count changes. The examinee sees the same silhouette either
 * way, so no counting rule can recover the generator's answer; DAT
 * convention only licenses hidden cubes that are structurally
 * necessary (Research §3.5/§9.3).
 *
 * Two ablation granularities are checked:
 *
 * - Whole columns (remove a footprint column, or add a ground column at
 *   an empty footprint cell inside the bounding box). This catches the
 *   classic fully-occluded column behind a taller diagonal-front column.
 * - Single cubes (remove one cube, or add one cube at an empty cell
 *   inside the bounding box, at any height). This is what floating
 *   cubes require: a floating cube tucked behind a tower can be fully
 *   occluded without its whole column being removable, and a hidden
 *   floating cube could be added in the empty space beside a tower
 *   (side-attached, nothing beneath) without changing the rendered picture.
 *   Height-map-only column ablation cannot see either case.
 *
 * Necessity exemption: a removal only counts as a violation when the
 * remaining structure is still a valid figure (face-connected, grounded,
 * every cube grounded / supported from below / side-attached floating).
 * If removing the cube disconnects the structure or leaves a cube
 * hanging with no side attachment, the cube is structurally necessary —
 * exactly the hidden support cube DAT convention tells the examinee to
 * assume — so its invisibility is not an ambiguity. Symmetrically, an
 * addition only counts when the enlarged structure is still valid: an
 * added cube touching the structure only along an edge or a corner is
 * not face-connected and is resolved by convention, not ambiguity.
 *
 * Addition candidates are the empty cells inside the footprint bounding
 * box (columns: heights 1..maxHeight+1; single cubes: z = 0..maxZ). A
 * hidden cube that could be added *outside* the bounding box, behind a
 * tall back-edge column, is resolved by the standing convention "assume
 * no unnecessary hidden cubes" and is not an ambiguity of the figure as
 * drawn; rejecting it would reject every figure with a tall back
 * column. Inside the bounding box the empty cell is part of the
 * figure's extent, so a silhouette-preserving addition there is treated
 * as ambiguous, matching the audit's add/remove ablation rule.
 *
 * Criterion (口径): the modification must leave the *rendered picture*
 * identical — silhouette plus visible stroke segments, compared
 * exactly via voxelPictureSignature — while changing a category count.
 * Batch 1 used the silhouette alone, which was conservative for
 * height-map columns but rejects most readable floating figures: a
 * floating cube in front of a tower typically fills a screen-space
 * notch, leaving the silhouette unchanged while adding internal lines
 * the examinee can plainly see. The picture criterion is the precise
 * same-picture-different-answer test; the silhouette delta is kept as
 * a cheap pre-filter (identical picture implies identical silhouette).
 */
export interface ColumnAblationViolation {
  readonly type: "remove-column" | "add-column";
  readonly x: number;
  readonly y: number;
  /** Added column height; only for "add-column". */
  readonly height?: number;
}

export interface CubeAblationViolation {
  readonly type: "remove-cube" | "add-cube";
  readonly cube: CubeCoordinate;
}

const columnKey = (x: number, y: number): string => `${x},${y}`;
const cellKey = ({ x, y, z }: CubeCoordinate): string => `${x},${y},${z}`;

const FACE_OFFSETS = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
] as const;

interface Bounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly columns: ReadonlySet<string>;
}

const boundsOf = (structure: VoxelStructure): Bounds => {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = 0;
  const columns = new Set<string>();
  for (const cube of structure.coordinates()) {
    minX = Math.min(minX, cube.x);
    maxX = Math.max(maxX, cube.x);
    minY = Math.min(minY, cube.y);
    maxY = Math.max(maxY, cube.y);
    maxZ = Math.max(maxZ, cube.z);
    columns.add(columnKey(cube.x, cube.y));
  }
  return { minX, maxX, minY, maxY, maxZ, columns };
};

/** A structure the examinee could legitimately be looking at. */
const isValidFigure = (structure: VoxelStructure): boolean =>
  structure.size > 0
  && structure.hasGroundCube()
  && structure.isConnected()
  && structure.isSupported();

/**
 * Addition validity, local form: when the base structure is already a
 * valid figure, adding cubes that face-touch it and are each grounded,
 * supported from below, or side-attached floating keeps it valid, so
 * no full connectivity scan per candidate is needed. (When the base is
 * invalid the caller falls back to isValidFigure on the modified
 * structure; the figure already fails other validator checks then.)
 */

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
 * Silhouette cell coverage and painted-face category counts contributed
 * by the given cubes of a structure. Only these cubes are inspected, so
 * ablation candidates cost O(affected neighbourhood) instead of
 * O(figure): a modification can only change the painted count or the
 * exposed camera faces of the modified cells and their face neighbours
 * (edge/corner neighbours are unaffected — only shared faces hide
 * paint, and only face neighbours occlude a camera face's exposure).
 */
const contributions = (
  structure: VoxelStructure,
  cubes: readonly CubeCoordinate[],
  cache: CellKeyCache,
): { readonly coverage: ReadonlyMap<string, number>; readonly paintedCounts: readonly number[] } => {
  const coverage = new Map<string, number>();
  const paintedCounts = [0, 0, 0, 0, 0, 0];
  const addFace = (cube: CubeCoordinate, kind: VoxelFaceKind): void => {
    for (const key of cellKeysOf(cache, cube, kind)) {
      coverage.set(key, (coverage.get(key) ?? 0) + 1);
    }
  };
  for (const cube of cubes) {
    if (!structure.has(cube.x, cube.y, cube.z)) continue;
    const painted = structure.exposedFaceCount(cube.x, cube.y, cube.z);
    paintedCounts[painted] = (paintedCounts[painted] ?? 0) + 1;
    if (!structure.has(cube.x, cube.y, cube.z + 1)) addFace(cube, "top");
    if (!structure.has(cube.x + 1, cube.y, cube.z)) addFace(cube, "x-max");
    if (!structure.has(cube.x, cube.y + 1, cube.z)) addFace(cube, "y-max");
  }
  return { coverage, paintedCounts };
};

interface AblationContext {
  readonly structure: VoxelStructure;
  readonly cubes: readonly CubeCoordinate[];
  readonly bounds: Bounds;
  readonly baseCoverage: ReadonlyMap<string, number>;
  readonly cache: CellKeyCache;
  readonly baseValid: boolean;
  basePicture: string | undefined;
}

const contextOf = (structure: VoxelStructure): AblationContext => {
  const cache: CellKeyCache = new Map();
  const cubes = structure.coordinates();
  return {
    structure,
    cubes,
    bounds: boundsOf(structure),
    baseCoverage: contributions(structure, cubes, cache).coverage,
    cache,
    baseValid: isValidFigure(structure),
    basePicture: undefined,
  };
};

/**
 * True when replacing the structure's cubes at `modifiedCells` (the
 * modified structure is given in full) leaves the rendered picture
 * identical while some painted-face category count changes. The local
 * silhouette/count delta is checked first; only candidates passing it
 * pay for the exact picture-signature comparison. The caller is
 * responsible for the validity/necessity condition on the modified
 * structure.
 */
const isPicturePreservingCountChange = (
  context: AblationContext,
  modified: VoxelStructure,
  modifiedCells: readonly CubeCoordinate[],
): boolean => {
  const affected = new Map<string, CubeCoordinate>();
  for (const cell of modifiedCells) {
    affected.set(cellKey(cell), cell);
    for (const [dx, dy, dz] of FACE_OFFSETS) {
      const neighbour = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
      affected.set(cellKey(neighbour), neighbour);
    }
  }
  const affectedCubes = [...affected.values()];
  const before = contributions(context.structure, affectedCubes, context.cache);
  const after = contributions(modified, affectedCubes, context.cache);
  if (before.paintedCounts.every((count, painted) => count === after.paintedCounts[painted])) {
    return false;
  }
  const touchedCells = new Set([...before.coverage.keys(), ...after.coverage.keys()]);
  for (const key of touchedCells) {
    const base = context.baseCoverage.get(key) ?? 0;
    const afterCoverage = base - (before.coverage.get(key) ?? 0)
      + (after.coverage.get(key) ?? 0);
    if ((base > 0) !== (afterCoverage > 0)) return false;
  }
  context.basePicture ??= voxelPictureSignature(context.structure);
  return voxelPictureSignature(modified) === context.basePicture;
};

/** Find whole-column ablation violations (see module comment). */
export const findColumnAblationViolations = (
  structure: VoxelStructure,
  limit = Number.POSITIVE_INFINITY,
): readonly ColumnAblationViolation[] => {
  if (structure.size === 0) return [];
  const context = contextOf(structure);
  const { bounds } = context;
  const violations: ColumnAblationViolation[] = [];

  const isViolation = (x: number, y: number, addedHeight: number): boolean => {
    const addedCubes: CubeCoordinate[] = [];
    for (let z = 0; z < addedHeight; z += 1) addedCubes.push({ x, y, z });
    const existingColumn = context.cubes.filter((cube) => cube.x === x && cube.y === y);
    const modified = structure.clone();
    for (const cube of existingColumn) modified.remove(cube.x, cube.y, cube.z);
    for (const cube of addedCubes) modified.add(cube.x, cube.y, cube.z);
    if (addedHeight > 0 && context.baseValid) {
      // Local addition validity: a ground column is supported; it only
      // needs a side face-touch with the existing structure.
      const faceTouch = addedCubes.some(({ z }) =>
        structure.has(x + 1, y, z) || structure.has(x - 1, y, z)
        || structure.has(x, y + 1, z) || structure.has(x, y - 1, z));
      if (!faceTouch) return false;
    } else if (!isValidFigure(modified)) {
      return false;
    }
    return isPicturePreservingCountChange(
      context,
      modified,
      [...existingColumn, ...addedCubes],
    );
  };

  // Additions first: they are the common violation in sparse figures,
  // so limit=1 checks (generator/validator) exit sooner. The full
  // violation list order is not part of the API contract.
  for (let x = bounds.minX; x <= bounds.maxX; x += 1) {
    for (let y = bounds.minY; y <= bounds.maxY; y += 1) {
      if (bounds.columns.has(columnKey(x, y))) continue;
      // Height maxZ + 2 would put a cube above every existing cube,
      // which always changes the picture, so it is never a violation.
      for (let height = 1; height <= bounds.maxZ + 1; height += 1) {
        if (isViolation(x, y, height)) {
          violations.push({ type: "add-column", x, y, height });
          if (violations.length >= limit) return violations;
        }
      }
    }
  }
  for (const key of bounds.columns) {
    const [x = 0, y = 0] = key.split(",").map(Number);
    if (isViolation(x, y, 0)) {
      violations.push({ type: "remove-column", x, y });
      if (violations.length >= limit) return violations;
    }
  }
  return violations;
};

/**
 * Bounded memo for pass/fail ablation results, keyed by the exact cube
 * set. One figure drives several questions and is re-validated per
 * question, so without this the same ablation scan repeats per
 * question. Pure function of the cube set; eviction is wholesale.
 */
const ablationCache = new Map<string, boolean>();
const cachedPasses = (
  kind: "column" | "cube",
  structure: VoxelStructure,
  compute: () => boolean,
): boolean => {
  const key = `${kind}:${structure.coordinates().map(cellKey).join(";")}`;
  const cached = ablationCache.get(key);
  if (cached !== undefined) return cached;
  const result = compute();
  if (ablationCache.size >= 1024) ablationCache.clear();
  ablationCache.set(key, result);
  return result;
};

/** True when no column can be added/removed without changing the rendered picture. */
export const passesColumnAblation = (structure: VoxelStructure): boolean =>
  cachedPasses("column", structure, () =>
    findColumnAblationViolations(structure, 1).length === 0);

/**
 * Find single-cube ablation violations (see module comment). This is
 * the check that extends hidden-cube necessity to floating structures:
 * an occluded floating cube whose removal leaves a valid figure, or a
 * hidden floating cube that could be added beside a tower inside the
 * bounding box, both make the figure same-picture-different-answer.
 */
export const findCubeAblationViolations = (
  structure: VoxelStructure,
  limit = Number.POSITIVE_INFINITY,
): readonly CubeAblationViolation[] => {
  if (structure.size === 0) return [];
  const context = contextOf(structure);
  const { bounds } = context;
  const violations: CubeAblationViolation[] = [];

  // Additions first, as in column ablation (common violation, early
  // exit for limit=1); full-list order is not an API contract.
  for (let x = bounds.minX; x <= bounds.maxX; x += 1) {
    for (let y = bounds.minY; y <= bounds.maxY; y += 1) {
      for (let z = 0; z <= bounds.maxZ; z += 1) {
        if (structure.has(x, y, z)) continue;
        const cube = { x, y, z };
        // Cheap validity pre-filter: the added cube must face-touch the
        // structure (edge/corner-only contact is not a connection) and
        // be grounded, supported from below, or side-attached floating.
        const faceTouch = FACE_OFFSETS.some(([dx, dy, dz]) =>
          structure.has(x + dx, y + dy, z + dz));
        if (!faceTouch) continue;
        const supported = z === 0
          || structure.has(x, y, z - 1)
          || structure.sideNeighbors(x, y, z).length > 0;
        if (!supported) continue;
        const modified = structure.clone();
        modified.add(x, y, z);
        if (!context.baseValid && !isValidFigure(modified)) continue;
        if (isPicturePreservingCountChange(context, modified, [cube])) {
          violations.push({ type: "add-cube", cube });
          if (violations.length >= limit) return violations;
        }
      }
    }
  }

  for (const cube of context.cubes) {
    const modified = structure.clone();
    modified.remove(cube.x, cube.y, cube.z);
    // Structurally necessary cubes (hidden supports, the sole ground
    // contact, the side anchor of a floating arm, ...) are licensed by
    // convention: removing one leaves an invalid figure, so the
    // examinee must assume it is there.
    if (!isValidFigure(modified)) continue;
    if (isPicturePreservingCountChange(context, modified, [cube])) {
      violations.push({ type: "remove-cube", cube });
      if (violations.length >= limit) return violations;
    }
  }
  return violations;
};

/** True when no single cube can be added/removed without changing the rendered picture. */
export const passesCubeAblation = (structure: VoxelStructure): boolean =>
  cachedPasses("cube", structure, () =>
    findCubeAblationViolations(structure, 1).length === 0);

/** True when the figure passes both column and single-cube ablation. */
export const passesAblation = (structure: VoxelStructure): boolean =>
  passesColumnAblation(structure) && passesCubeAblation(structure);
