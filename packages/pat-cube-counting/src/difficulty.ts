import { visibleVoxelCubeKeys } from "./render.js";
import type { VoxelStructure } from "./voxel-grid.js";

export type CubeDifficultyBand = 1 | 2 | 3 | 4 | 5;

/** Hard maximum total cubes per figure, any band (owner decision 2026-12-30). */
export const MAX_CUBE_COUNT = 32;

/**
 * Figure family. `compact-block` is a full rectangular footprint
 * (every cell of its bounding rectangle occupied) — the simple
 * whole-block introductory figure that only band 1 may emit.
 * Everything else is the sparse tree footprint with towers and
 * floating cubes used at every band.
 */
export type CubeStructureKind = "compact-block" | "tree-footprint";

export interface CubeDifficultySpec {
  /**
   * Inclusive total cube-count range (floating cubes included).
   * Hard cap: 32 cubes at any band (owner decision 2026-12-30 —
   * real figures can exceed the low teens, so scale may rise toward
   * the cap with band, but never past it; the validator asserts
   * cubeCount <= MAX_CUBE_COUNT). Structural components below remain
   * the primary difficulty carriers.
   * The floor is 5, not 4: five distinct answer choices in
   * [1, cubeCount] need at least five cubes, and 0 is never a choice.
   */
  readonly targetCubeRange: readonly [number, number];
  /** Footprint column-count range the layout sampler draws from. */
  readonly columnRange: readonly [number, number];
  /** Layout grid side; smaller at low bands keeps figures shallow. */
  readonly side: number;
  /**
   * Footprint growth bias toward the back (small x + y): candidate
   * weight exp(-growthBias * (x + y)). Lower bias lets the footprint
   * spread toward the front, deepening the figure.
   */
  readonly growthBias: number;
  readonly maximumHeight: number;
  /** Tower budget as a proportion of the footprint column count. */
  readonly towerBudgetRatio: number;
  /**
   * Floating-cube count range (Research §9.2: side-face attached,
   * nothing beneath; definition unchanged pending the recorded
   * revisit). The exact target is drawn per figure inside the range
   * with band means 0.5 / 1 / 1.5 / 2 / 2.5.
   */
  readonly floatingRange: readonly [number, number];
  /**
   * Hidden essential cubes: cubes with no visible camera face whose
   * removal would leave an invalid figure (disconnected or
   * unsupported) — exactly the hidden supports DAT convention
   * licenses the examinee to assume (Research §9.3). Deeper burial
   * is a named difficulty knob (§9.4).
   */
  readonly hiddenEssentialRange: readonly [number, number];
  /**
   * Front-to-back depth layers: (max x+y) - (min x+y) + 1 over all
   * cubes, the number of diagonal layers in the isometric drawing.
   */
  readonly depthLayersRange: readonly [number, number];
  /**
   * Probability a band-1 figure with no floating cube is built as a
   * compact rectangular block instead of a tree footprint. Zero at
   * every other band: compact rectangles are introductory only, and
   * the validator rejects them above band 1.
   */
  readonly compactBlockProbability: number;
  /**
   * Sampling weights for the asked painted-face count N = 1..5
   * (weighted without replacement among categories present in the
   * figure). Low N forces hidden-cube reasoning, so its weight rises
   * with band; high N (isolated tops, floating cubes) is spotted
   * quickly and dominates band 1.
   */
  readonly targetPaintedFacesWeights: readonly [number, number, number, number, number];
}

/**
 * Batch-5 difficulty contract for cube counting. Difficulty is
 * structural — hidden essential cubes, floating cubes, depth layers,
 * and the asked N — at a realistic figure scale, not cube count
 * alone. The generator rejection-samples layouts against this table
 * (bounded attempts, then it throws: no silent fallback to an easier
 * figure), records the components in `metadata.difficultyComponents`,
 * and the validator re-checks cube count against the band range and
 * the recorded components against the figure.
 */
export const CUBE_DIFFICULTY_SPECS: Readonly<
  Record<CubeDifficultyBand, CubeDifficultySpec>
> = {
  1: {
    targetCubeRange: [5, 8],
    columnRange: [4, 6],
    side: 5,
    growthBias: 0.45,
    maximumHeight: 2,
    towerBudgetRatio: 0.21,
    floatingRange: [0, 1],
    hiddenEssentialRange: [0, 1],
    depthLayersRange: [3, 5],
    compactBlockProbability: 0.65,
    targetPaintedFacesWeights: [0.3, 0.7, 1.5, 2, 2],
  },
  2: {
    targetCubeRange: [8, 13],
    columnRange: [6, 8],
    side: 6,
    growthBias: 0.38,
    maximumHeight: 2,
    towerBudgetRatio: 0.3,
    floatingRange: [1, 1],
    hiddenEssentialRange: [0, 2],
    depthLayersRange: [3, 6],
    compactBlockProbability: 0,
    targetPaintedFacesWeights: [0.5, 1, 1.5, 1.5, 1.25],
  },
  3: {
    targetCubeRange: [12, 19],
    columnRange: [7, 10],
    side: 7,
    growthBias: 0.3,
    maximumHeight: 3,
    towerBudgetRatio: 0.33,
    floatingRange: [1, 2],
    hiddenEssentialRange: [1, 2],
    depthLayersRange: [4, 7],
    compactBlockProbability: 0,
    targetPaintedFacesWeights: [1.25, 1.75, 1.25, 0.75, 0.5],
  },
  4: {
    targetCubeRange: [18, 28],
    columnRange: [10, 13],
    side: 8,
    growthBias: 0.22,
    maximumHeight: 3,
    towerBudgetRatio: 0.33,
    floatingRange: [2, 2],
    hiddenEssentialRange: [2, 5],
    depthLayersRange: [5, 9],
    compactBlockProbability: 0,
    targetPaintedFacesWeights: [2.5, 2.5, 1, 0.5, 0.35],
  },
  5: {
    targetCubeRange: [22, 32],
    columnRange: [12, 16],
    side: 9,
    growthBias: 0.16,
    maximumHeight: 3,
    towerBudgetRatio: 0.36,
    floatingRange: [2, 3],
    hiddenEssentialRange: [3, 7],
    depthLayersRange: [6, 10],
    compactBlockProbability: 0,
    targetPaintedFacesWeights: [4, 3, 1, 0.3, 0.3],
  },
};

export interface CubeStructureMetrics {
  readonly cubeCount: number;
  readonly columnCount: number;
  readonly boundingArea: number;
  readonly footprintDensity: number;
  readonly distinctHeights: number;
  readonly maximumHeight: number;
  readonly floatingCount: number;
  /** Cubes with no visible camera face at all. */
  readonly hiddenCount: number;
  /** Hidden cubes whose removal leaves an invalid figure. */
  readonly hiddenEssentialCount: number;
  readonly depthLayers: number;
  readonly structureKind: CubeStructureKind;
}

const isValidFigureShape = (structure: VoxelStructure): boolean =>
  structure.size > 0
  && structure.hasGroundCube()
  && structure.isConnected()
  && structure.isSupported();

/** Structural difficulty metrics of a figure (see spec field docs). */
export const cubeStructureMetrics = (
  structure: VoxelStructure,
): CubeStructureMetrics => {
  const cubes = structure.coordinates();
  const heights = new Map<string, number>();
  for (const { x, y, z } of cubes) {
    const key = `${x},${y}`;
    heights.set(key, Math.max(heights.get(key) ?? 0, z + 1));
  }
  const columns = [...heights.keys()].map((key) => {
    const [x = 0, y = 0] = key.split(",").map(Number);
    return { x, y };
  });
  const boundingArea = columns.length === 0
    ? 0
    : (Math.max(...columns.map(({ x }) => x)) - Math.min(...columns.map(({ x }) => x)) + 1)
      * (Math.max(...columns.map(({ y }) => y)) - Math.min(...columns.map(({ y }) => y)) + 1);
  const visibleCubeKeys = visibleVoxelCubeKeys(structure);
  let hiddenCount = 0;
  let hiddenEssentialCount = 0;
  for (const cube of cubes) {
    if (visibleCubeKeys.has(`${cube.x},${cube.y},${cube.z}`)) continue;
    hiddenCount += 1;
    const reduced = structure.clone();
    reduced.remove(cube.x, cube.y, cube.z);
    if (!isValidFigureShape(reduced)) hiddenEssentialCount += 1;
  }
  const diagonals = cubes.map(({ x, y }) => x + y);
  return {
    cubeCount: structure.size,
    columnCount: columns.length,
    boundingArea,
    footprintDensity: columns.length / Math.max(1, boundingArea),
    distinctHeights: new Set(heights.values()).size,
    maximumHeight: cubes.length === 0 ? 0 : Math.max(...cubes.map(({ z }) => z)) + 1,
    floatingCount: structure.floatingCount,
    hiddenCount,
    hiddenEssentialCount,
    depthLayers: diagonals.length === 0
      ? 0
      : Math.max(...diagonals) - Math.min(...diagonals) + 1,
    structureKind: columns.length > 0 && columns.length === boundingArea
      ? "compact-block"
      : "tree-footprint",
  };
};
