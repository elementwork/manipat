import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
} from "@manipat/core";
import { passesColumnAblation } from "./ablation.js";
import { renderVoxelStructure, visibleVoxelFaces } from "./render.js";
import { solveCubeStructure, type CubeCountSolution } from "./solver.js";
import type { CubeCountingFigure, CubeCountingQuestion } from "./types.js";
import { validateCubeCountingQuestion } from "./validator.js";
import { VoxelStructure } from "./voxel-grid.js";

interface ColumnCoordinate {
  readonly x: number;
  readonly y: number;
}

const columnKey = ({ x, y }: ColumnCoordinate): string => `${x},${y}`;
const PLANAR_DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/**
 * Connected footprint with diagonal back-closure: a column at (x, y) with
 * x > 0 and y > 0 requires the diagonal back column (x - 1, y - 1). Without
 * closure, an empty diagonal-back cell inside the bounding box of a tall
 * column could hide an added column (silhouette-preserving addition), and a
 * present back column shorter than its diagonal front neighbour is itself
 * fully occluded. Growth is biased toward the back (small x + y) and starts
 * on a back edge, which keeps the footprint sparse at the front where
 * occlusion ambiguity arises. Together with the height rule in
 * buildStructure this raises the ablation pass rate per attempt from near
 * zero (unconstrained heights: ~96% of difficulty-5 figures contained a
 * fully occluded column) to roughly 70/49/33/23/15% for difficulties 1-5
 * in prototype sampling, so rejection sampling over attempts is cheap.
 */
const connectedFootprint = (
  random: RandomSource,
  side: number,
  targetColumns: number,
): readonly ColumnCoordinate[] => {
  const columns = new Map<string, ColumnCoordinate>();
  const startOptions: ColumnCoordinate[] = [];
  for (let x = 0; x < side; x += 1) startOptions.push({ x, y: 0 });
  for (let y = 1; y < side; y += 1) startOptions.push({ x: 0, y });
  const start = random.fork("footprint-start").pick(startOptions);
  columns.set(columnKey(start), start);

  for (let step = 1; columns.size < targetColumns; step += 1) {
    const frontier = new Map<string, ColumnCoordinate>();
    for (const column of columns.values()) {
      for (const [dx, dy] of PLANAR_DIRECTIONS) {
        const candidate: ColumnCoordinate = { x: column.x + dx, y: column.y + dy };
        if (candidate.x < 0 || candidate.y < 0 || candidate.x >= side || candidate.y >= side) continue;
        if (
          candidate.x > 0
          && candidate.y > 0
          && !columns.has(columnKey({ x: candidate.x - 1, y: candidate.y - 1 }))
        ) continue;
        const key = columnKey(candidate);
        if (!columns.has(key)) frontier.set(key, candidate);
      }
    }
    const candidates = [...frontier.values()];
    if (candidates.length === 0) break;
    // Weighted pick favouring back cells; deterministic via the forked RNG.
    const local = random.fork(`footprint-${step}`);
    const weights = candidates.map(({ x, y }) => Math.exp(-0.3 * (x + y)));
    let draw = local.float(0, weights.reduce((sum, weight) => sum + weight, 0));
    let picked = candidates[candidates.length - 1] as ColumnCoordinate;
    for (let index = 0; index < candidates.length; index += 1) {
      draw -= weights[index] as number;
      if (draw <= 0) {
        picked = candidates[index] as ColumnCoordinate;
        break;
      }
    }
    columns.set(columnKey(picked), picked);
  }

  return [...columns.values()].sort((a, b) => a.y - b.y || a.x - b.x);
};

/**
 * Build a sparse, connected DAT-style cube assembly with short runs and
 * towers. Difficulty semantics are unchanged (column-count range, maximum
 * height, tower budget proportion); the layout grid is two cells wider per
 * side than the original so the same column count stays sparse enough for
 * the ablation constraint. Tower columns are chosen preferentially at the
 * back, and a column's height is capped by its diagonal back neighbour:
 * a front column taller than its back neighbour by any amount fully
 * occludes that neighbour. Non-tower columns stay at height 1.
 */
const buildStructure = (seed: string, difficulty: 1 | 2 | 3 | 4 | 5): VoxelStructure => {
  const random = createRandomSource(seed);
  const side = difficulty >= 4 ? 7 : 6;
  const minimumColumns = 6 + difficulty;
  const maximumColumns = Math.min(side * side - 3, 9 + difficulty * 2);
  const targetColumns = random.fork("column-count").int(minimumColumns, maximumColumns);
  const footprint = connectedFootprint(random.fork("footprint"), side, targetColumns);
  const structure = new VoxelStructure();

  const maximumHeight = difficulty <= 1 ? 2 : difficulty <= 3 ? 3 : 4;
  const towerBudget = Math.max(2, Math.round(footprint.length * (0.22 + difficulty * 0.045)));
  const towerKeys = new Set(
    footprint
      .map((column) => ({
        column,
        score: column.x + column.y + random.fork(`tower-score-${column.x}-${column.y}`).float(0, 0.5),
      }))
      .sort((a, b) => a.score - b.score)
      .slice(0, towerBudget)
      .map(({ column }) => columnKey(column)),
  );

  const heights = new Map<string, number>();
  const backToFront = [...footprint].sort((a, b) => (a.x + a.y) - (b.x + b.y) || a.y - b.y || a.x - b.x);
  for (const column of backToFront) {
    const backHeight = column.x > 0 && column.y > 0
      ? heights.get(columnKey({ x: column.x - 1, y: column.y - 1 }))
      : undefined;
    const cap = backHeight === undefined ? maximumHeight : Math.min(maximumHeight, backHeight);
    const height = towerKeys.has(columnKey(column)) ? cap : 1;
    heights.set(columnKey(column), height);
    for (let z = 0; z < height; z += 1) structure.add(column.x, column.y, z);
  }

  return structure;
};

const footprintMetrics = (structure: VoxelStructure): {
  readonly columnCount: number;
  readonly boundingArea: number;
  readonly density: number;
  readonly distinctHeights: number;
} => {
  const heights = new Map<string, number>();
  for (const { x, y, z } of structure.coordinates()) {
    const key = `${x},${y}`;
    heights.set(key, Math.max(heights.get(key) ?? 0, z + 1));
  }
  const columns = [...heights.keys()].map((key) => {
    const [x = 0, y = 0] = key.split(",").map(Number);
    return { x, y };
  });
  const minX = Math.min(...columns.map(({ x }) => x));
  const maxX = Math.max(...columns.map(({ x }) => x));
  const minY = Math.min(...columns.map(({ y }) => y));
  const maxY = Math.max(...columns.map(({ y }) => y));
  const boundingArea = (maxX - minX + 1) * (maxY - minY + 1);
  return {
    columnCount: columns.length,
    boundingArea,
    density: columns.length / Math.max(1, boundingArea),
    distinctHeights: new Set(heights.values()).size,
  };
};

const examLikeStructure = (structure: VoxelStructure): boolean => {
  const metrics = footprintMetrics(structure);
  return structure.isConnected()
    && structure.isSupported()
    && metrics.columnCount < metrics.boundingArea
    && metrics.density <= 0.9
    && metrics.distinctHeights >= 2;
};

/**
 * Rejection-sample layouts until one is exam-like, has enough painted-face
 * categories, and passes column ablation. With the constructive constraints
 * in buildStructure the per-attempt pass rate is roughly 15% even at
 * difficulty 5 (expected ~7 attempts), so a 200-attempt cap makes failure
 * negligible (~0.85^200) while bounding worst-case work; ablation checking
 * early-exits on the first violation.
 */
const MAX_LAYOUT_ATTEMPTS = 200;

const acceptedStructure = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5,
  minimumPaintCategories: number,
): {
  readonly structure: VoxelStructure;
  readonly solution: CubeCountSolution;
  readonly eligible: readonly (1 | 2 | 3 | 4 | 5)[];
  readonly attempts: number;
} => {
  for (let attempt = 0; attempt < MAX_LAYOUT_ATTEMPTS; attempt += 1) {
    const structure = buildStructure(`${seed}:layout-${attempt}`, difficulty);
    if (!examLikeStructure(structure)) continue;
    const solution = solveCubeStructure(structure);
    const eligible = ([1, 2, 3, 4, 5] as const).filter(
      (painted) => (solution.counts[painted] ?? 0) > 0,
    );
    if (eligible.length < minimumPaintCategories) continue;
    if (!passesColumnAblation(structure)) continue;
    return { structure, solution, eligible, attempts: attempt + 1 };
  }
  throw new Error("Could not generate an irregular cube structure with enough painted-face categories");
};

const figureFromStructure = (structure: VoxelStructure): CubeCountingFigure => {
  const cubes = structure.coordinates();
  const fingerprint = fingerprint64(canonicalStringify(cubes as unknown as JsonValue));
  return {
    id: `cube-figure-${fingerprint}`,
    cubes,
    svg: renderVoxelStructure(structure),
    fingerprint,
    paintingConvention: "exposed-except-resting-bottom",
  };
};

export const generateCubeCountingFigure = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5 = 3,
): CubeCountingFigure => figureFromStructure(acceptedStructure(seed, difficulty, 3).structure);

/**
 * Distractor counts drawn from examinee error models instead of the old
 * deterministic {c-2..c+2} window (whose median was always the answer):
 *  - the count of another painted-face category (tally slip / wrong row);
 *  - counting the resting bottom face as painted (bottom-face miscount;
 *    this only models the error, the true counting rule is unchanged);
 *  - counting only camera-visible faces per cube;
 *  - omitting cubes with no visible face, or omitting the ground layer
 *    (missed hidden cubes);
 *  - counting columns that contain a matching cube instead of cubes;
 *  - asymmetric near misses c±k as a fallback pool.
 * Zero is never emitted: the answer is never 0, so 0 would be freely
 * eliminable and its presence would leak that the answer is small.
 *
 * The rank of the correct count among the five sorted choices is chosen
 * first (uniformly among feasible ranks), so the median choice is the
 * answer at about the chance rate (~20% when all ranks are feasible, less
 * for small answers where few distinct values fit below) instead of
 * always. Distractors nearest the correct count are preferred, with
 * seeded jitter so the set is not a deterministic function of the answer.
 */
const answerChoices = (
  random: RandomSource,
  structure: VoxelStructure,
  solution: CubeCountSolution,
  target: 1 | 2 | 3 | 4 | 5,
): readonly number[] => {
  const correct = solution.counts[target] ?? 0;
  const total = structure.size;
  const pool = new Map<number, number>();
  const addCandidate = (value: number, priority: number): void => {
    if (!Number.isInteger(value) || value < 1 || value > total || value === correct) return;
    const existing = pool.get(value);
    if (existing === undefined || priority < existing) pool.set(value, priority);
  };

  for (let painted = 0; painted <= 5; painted += 1) {
    if (painted !== target) addCandidate(solution.counts[painted] ?? 0, 0);
  }

  const visibleCubeKeys = new Set(
    visibleVoxelFaces(structure).map(({ cube }) => `${cube.x},${cube.y},${cube.z}`),
  );
  let bottomMiscount = 0;
  let visibleFacesOnly = 0;
  let omitInvisible = 0;
  let omitGroundLayer = 0;
  const matchingColumns = new Set<string>();
  for (const cube of structure.coordinates()) {
    const painted = structure.exposedFaceCount(cube.x, cube.y, cube.z);
    if (painted + (cube.z === 0 ? 1 : 0) === target) bottomMiscount += 1;
    const cameraFaces = (structure.has(cube.x, cube.y, cube.z + 1) ? 0 : 1)
      + (structure.has(cube.x + 1, cube.y, cube.z) ? 0 : 1)
      + (structure.has(cube.x, cube.y + 1, cube.z) ? 0 : 1);
    if (cameraFaces === target) visibleFacesOnly += 1;
    if (painted === target) {
      matchingColumns.add(`${cube.x},${cube.y}`);
      if (visibleCubeKeys.has(`${cube.x},${cube.y},${cube.z}`)) omitInvisible += 1;
      if (cube.z > 0) omitGroundLayer += 1;
    }
  }
  addCandidate(bottomMiscount, 0);
  addCandidate(visibleFacesOnly, 0);
  addCandidate(omitInvisible, 0);
  addCandidate(omitGroundLayer, 0);
  addCandidate(matchingColumns.size, 1);
  for (const delta of [1, 2, 3, 4]) {
    addCandidate(correct - delta, 2);
    addCandidate(correct + delta, 2);
  }

  const scored = [...pool.entries()].map(([value, priority]) => ({
    value,
    score: Math.abs(value - correct) + priority * 1.5
      + random.fork(`distractor-jitter-${value}`).float(0, 2),
  }));
  const below = scored.filter(({ value }) => value < correct).sort((a, b) => a.score - b.score);
  const above = scored.filter(({ value }) => value > correct).sort((a, b) => a.score - b.score);
  const feasibleRanks = [0, 1, 2, 3, 4].filter(
    (rank) => below.length >= rank && above.length >= 4 - rank,
  );
  const rank = random.fork("answer-rank").pick(feasibleRanks);
  const selectedBelow = below.slice(0, rank).map(({ value }) => value);
  const selectedAbove = above.slice(0, 4 - rank).map(({ value }) => value);
  // Nearest-distractor selection can accidentally recreate the old centered
  // window {c-2..c+2} (only possible at rank 2). Swap one distractor for
  // the next candidate on the same side, preserving the chosen rank; the
  // c±3/c±4 fallback pool guarantees such a candidate exists whenever the
  // structure has at least 8 cubes, which the column minimum ensures.
  const isCenteredWindow = [...selectedBelow, correct, ...selectedAbove]
    .sort((a, b) => a - b)
    .every((value, index) => value === correct - 2 + index);
  if (isCenteredWindow) {
    const nextBelow = below[rank]?.value;
    const nextAbove = above[4 - rank]?.value;
    if (nextBelow !== undefined && selectedBelow.length > 0) {
      selectedBelow[selectedBelow.length - 1] = nextBelow;
    } else if (nextAbove !== undefined && selectedAbove.length > 0) {
      selectedAbove[selectedAbove.length - 1] = nextAbove;
    }
  }
  return random.fork("choice-order").shuffle([correct, ...selectedBelow, ...selectedAbove]);
};

export const generateCubeCountingSet = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5 = 3,
  questionCount = 3,
): readonly CubeCountingQuestion[] => {
  const { structure, solution, eligible, attempts } = acceptedStructure(seed, difficulty, questionCount);
  const metrics = footprintMetrics(structure);
  const figure = figureFromStructure(structure);
  return createRandomSource(seed).fork("targets").shuffle(eligible).slice(0, questionCount).map((target) => {
    const correct = solution.counts[target] ?? 0;
    const choices = answerChoices(
      createRandomSource(seed).fork(`choices-${target}`),
      structure,
      solution,
      target,
    );
    const correctChoiceIndex = choices.indexOf(correct);
    const base: CubeCountingQuestion = {
      id: `${figure.id}-faces-${target}`,
      engineVersion: "0.1.0",
      type: "cube-counting",
      seed,
      templateId: "sparse-supported-columns-v3",
      templateVersion: 3,
      prompt: { figure, targetPaintedFaces: target },
      choices,
      correctChoiceIndex,
      explanation: {
        type: "cube-counting",
        targetPaintedFaces: target,
        matchingCubes: solution.matchingCubes[target] ?? [],
        count: correct,
      },
      difficulty: {
        raw: difficulty * 10 + structure.size / 5,
        normalized: Math.min(1, (difficulty * 10 + structure.size / 5) / 60),
        band: difficulty,
        components: {
          cubeCount: structure.size,
          targetPaintedFaces: target,
          columnCount: metrics.columnCount,
          footprintDensity: metrics.density,
        },
      },
      validation: { passed: false, checks: [] },
      fingerprints: { figure: figure.fingerprint },
      metadata: {
        sharedFigureQuestionCount: questionCount,
        footprintColumns: metrics.columnCount,
        footprintBoundingArea: metrics.boundingArea,
        footprintDensity: metrics.density,
        distinctColumnHeights: metrics.distinctHeights,
        generationAttempts: attempts,
      },
    };
    const validation = validateCubeCountingQuestion(base);
    if (!validation.passed) throw new Error("Cube counting question failed validation");
    return { ...base, validation: { passed: true, checks: validation.checks } };
  });
};
