import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
} from "@manipat/core";
import { passesAblation } from "./ablation.js";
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
 * Tree-shaped connected footprint: each new column touches exactly one
 * existing column, so the footprint has no cycles. Growth is biased
 * toward the back (small x + y) and starts on a back edge, which keeps
 * the footprint sparse at the front where occlusion ambiguity arises.
 *
 * The tree shape is what makes hidden support cubes *necessary* now
 * that floating cubes exist. A ground cube with both front neighbours
 * present (and a cube above) contributes nothing to the picture; in a
 * dense footprint it could simply be deleted — the cube above would
 * float, side-attached to its neighbours — giving a
 * same-picture-different-answer figure that single-cube ablation
 * rightly rejects (this was ~90% of attempts with the previous dense
 * footprint). In a tree footprint with non-adjacent towers (see
 * buildStructure), deleting such a cube disconnects the tower above
 * and the front subtrees, so it is exactly the structurally necessary
 * hidden cube DAT convention licenses the examinee to assume
 * (Research §9.3). The previous diagonal back-closure constraint is
 * gone: it created the cycles that made supports dispensable, and the
 * addition ambiguity it guarded against is now checked directly by
 * picture-exact ablation.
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
        // Tree constraint: exactly one footprint neighbour, no cycles.
        const neighbourCount = PLANAR_DIRECTIONS.filter(([ndx, ndy]) =>
          columns.has(columnKey({ x: candidate.x + ndx, y: candidate.y + ndy }))).length;
        if (neighbourCount !== 1) continue;
        // No inner-corner notch: an empty cell with both front
        // neighbours present could gain an invisible ground cube
        // (top buried by the front neighbours' side faces, side faces
        // unexposed) without changing the picture — an add-cube
        // ambiguity. Reject growth that would complete such a notch;
        // a filled corner column is fine because in a tree footprint
        // it is an articulation point, hence structurally necessary.
        const createsNotch = (
          !columns.has(columnKey({ x: candidate.x - 1, y: candidate.y }))
          && columns.has(columnKey({ x: candidate.x - 1, y: candidate.y + 1 }))
        ) || (
          !columns.has(columnKey({ x: candidate.x, y: candidate.y - 1 }))
          && columns.has(columnKey({ x: candidate.x + 1, y: candidate.y - 1 }))
        );
        if (createsNotch) continue;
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
 * occludes that neighbour. Non-tower columns stay at height 1, and
 * towers are never side-adjacent: an elevated cube whose only side
 * neighbours are absent (or a floating arm anchored on it) cannot
 * survive deletion of its support column, which keeps occluded support
 * cubes structurally necessary under floating-cube rules.
 */
const buildStructure = (seed: string, difficulty: 1 | 2 | 3 | 4 | 5): VoxelStructure => {
  const random = createRandomSource(seed);
  const side = difficulty >= 4 ? 7 : 6;
  // Column range scaled back from the pre-floating generator (which
  // reached a median of ~32 cubes at difficulty 5, far beyond real
  // item scale): floating cubes and hidden-support reasoning now carry
  // the difficulty instead of sheer cube count (Research §9.4).
  const minimumColumns = 5 + difficulty;
  const maximumColumns = Math.min(side * side - 3, 8 + difficulty);
  const targetColumns = random.fork("column-count").int(minimumColumns, maximumColumns);
  const footprint = connectedFootprint(random.fork("footprint"), side, targetColumns);
  const structure = new VoxelStructure();

  const maximumHeight = difficulty <= 1 ? 2 : 3;
  const towerBudget = Math.max(2, Math.round(footprint.length * (0.18 + difficulty * 0.03)));
  const towerKeys = new Set<string>();
  const towerCandidates = footprint
    .map((column) => ({
      column,
      score: column.x + column.y + random.fork(`tower-score-${column.x}-${column.y}`).float(0, 0.5),
    }))
    .sort((a, b) => a.score - b.score);
  for (const { column } of towerCandidates) {
    if (towerKeys.size >= towerBudget) break;
    const adjacentToTower = PLANAR_DIRECTIONS.some(([dx, dy]) =>
      towerKeys.has(columnKey({ x: column.x + dx, y: column.y + dy })));
    if (!adjacentToTower) towerKeys.add(columnKey(column));
  }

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

/**
 * Floating-cube target count by difficulty (Research §9.2: a cube
 * attached by only one side face, with nothing directly beneath it;
 * standard since 2020, and a named difficulty knob in §9.4). The target
 * is drawn once from the figure seed — not per layout attempt — so the
 * accepted figure's floating count follows this distribution exactly
 * and is measurable from metadata.floatingCount:
 *   d1: 0-1 (half of figures introduce a single floating cube)
 *   d2: 1
 *   d3: 1-2
 *   d4: 2
 *   d5: 2-3
 * Mean floating count therefore rises monotonically with difficulty
 * (0.5 / 1 / 1.5 / 2 / 2.5) while total cube count stays in the
 * existing range: difficulty comes from structure, not more cubes.
 */
const desiredFloatingCount = (seed: string, difficulty: 1 | 2 | 3 | 4 | 5): number => {
  const random = createRandomSource(seed).fork("floating-count");
  switch (difficulty) {
    case 1: return random.int(0, 1);
    case 2: return 1;
    case 3: return random.int(1, 2);
    case 4: return 2;
    case 5: return random.int(2, 3);
  }
};

/**
 * Every floating cube must be readable as floating in the isometric
 * drawing: at least two of its camera faces survive occlusion culling,
 * including at least one side face, so the examinee can see the cube
 * and the empty space beneath it rather than inferring it.
 */
const floatingReadable = (structure: VoxelStructure): boolean => {
  const floating = structure.floatingCubes();
  if (floating.length === 0) return true;
  const visibleByCube = new Map<string, { total: number; side: number }>();
  for (const face of visibleVoxelFaces(structure)) {
    const key = `${face.cube.x},${face.cube.y},${face.cube.z}`;
    const entry = visibleByCube.get(key) ?? { total: 0, side: 0 };
    entry.total += 1;
    if (face.kind !== "top") entry.side += 1;
    visibleByCube.set(key, entry);
  }
  return floating.every(({ x, y, z }) => {
    const entry = visibleByCube.get(`${x},${y},${z}`);
    return entry !== undefined && entry.total >= 2 && entry.side >= 1;
  });
};

/**
 * Add `target` floating cubes to a height-map base structure, making it
 * a genuinely non-height-map figure: each added cube has empty space
 * beneath it and is held by exactly one side face (Research §9.2).
 * Later cubes may anchor on an earlier floating cube, forming a
 * side-attached overhanging arm (favoured at higher difficulty).
 *
 * Candidate constraints, beyond the definition itself:
 * - nothing above the candidate (its top face stays exposed, and an
 *   existing floating cube never gains a support cube beneath it);
 * - the three front-below cells are empty, so the gap under the cube
 *   reads as empty space in the isometric view instead of being filled
 *   by a front column stepping up to meet it — this also excludes
 *   back-side attachment against a solid tower column;
 * - all floating cubes stay readable (see floatingReadable).
 *
 * Edge/corner contact is *additional* contact only: a candidate may
 * also touch the structure diagonally (favoured slightly, and measured
 * in metadata), but its sole structural connection is the one side
 * face. A cube connected only by an edge or a corner is never
 * generated and is rejected by the validator (Research §9.3).
 *
 * Returns false when no candidate can be placed, so the caller can
 * rejection-sample another layout.
 */
const addFloatingCubes = (
  structure: VoxelStructure,
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5,
  target: number,
): boolean => {
  const side = difficulty >= 4 ? 7 : 6;
  const random = createRandomSource(seed).fork("floating-placement");
  for (let placed = 0; placed < target; placed += 1) {
    interface Candidate {
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly score: number;
    }
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    for (const anchor of structure.coordinates()) {
      if (anchor.z < 1) continue;
      for (const [dx, dy] of PLANAR_DIRECTIONS) {
        const candidate = { x: anchor.x + dx, y: anchor.y + dy, z: anchor.z };
        const key = `${candidate.x},${candidate.y},${candidate.z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (candidate.x < -1 || candidate.y < -1
          || candidate.x > side || candidate.y > side) continue;
        if (structure.has(candidate.x, candidate.y, candidate.z)) continue;
        if (structure.has(candidate.x, candidate.y, candidate.z - 1)) continue;
        if (structure.has(candidate.x, candidate.y, candidate.z + 1)) continue;
        if (structure.sideNeighbors(candidate.x, candidate.y, candidate.z).length !== 1) continue;
        if (structure.has(candidate.x + 1, candidate.y, candidate.z - 1)
          || structure.has(candidate.x, candidate.y + 1, candidate.z - 1)
          || structure.has(candidate.x + 1, candidate.y + 1, candidate.z - 1)) continue;
        const trial = new VoxelStructure([...structure.coordinates(), candidate]);
        if (!floatingReadable(trial)) continue;
        const diagonal = structure.diagonalContacts(candidate.x, candidate.y, candidate.z);
        const frontAttachment = dx === 1 || dy === 1;
        const anchorFloating = structure.isFloating(anchor.x, anchor.y, anchor.z);
        const score = (frontAttachment ? 2 : 0)
          + Math.min(diagonal.edge + diagonal.corner, 3) * 0.8
          + (anchorFloating ? (difficulty >= 4 ? 1.2 : 0.2) : 0)
          + (candidate.z >= 2 ? 0.4 : 0)
          + random.fork(`candidate-${placed}-${key}`).float(0, 1.5);
        candidates.push({ ...candidate, score });
      }
    }
    if (candidates.length === 0) return false;
    candidates.sort((a, b) => b.score - a.score);
    const picked = candidates[0] as Candidate;
    structure.add(picked.x, picked.y, picked.z);
  }
  return structure.floatingCount === target;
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
    && structure.hasGroundCube()
    // Grounded / supported from below / side-attached floating.
    && structure.isSupported()
    && floatingReadable(structure)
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
  const floatingTarget = desiredFloatingCount(seed, difficulty);
  for (let attempt = 0; attempt < MAX_LAYOUT_ATTEMPTS; attempt += 1) {
    const structure = buildStructure(`${seed}:layout-${attempt}`, difficulty);
    if (!addFloatingCubes(structure, `${seed}:layout-${attempt}`, difficulty, floatingTarget)) {
      continue;
    }
    if (!examLikeStructure(structure)) continue;
    const solution = solveCubeStructure(structure);
    const eligible = ([1, 2, 3, 4, 5] as const).filter(
      (painted) => (solution.counts[painted] ?? 0) > 0,
    );
    if (eligible.length < minimumPaintCategories) continue;
    // Column ablation plus single-cube ablation: the latter is what
    // keeps floating structures unambiguous (no occluded non-essential
    // cube, no addable hidden floating cube inside the bounding box).
    if (!passesAblation(structure)) continue;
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
    paintingConvention: "exposed-except-bottom",
    floatingCount: structure.floatingCount,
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
 *  - counting an exposed bottom face as painted (bottom-face miscount:
 *    the ground-resting bottom or a floating cube's underside; this
 *    only models the error — Research §9.3 never paints any bottom);
 *  - counting only camera-visible faces per cube;
 *  - omitting cubes with no visible face, omitting the ground layer
 *    (missed hidden cubes), or omitting the floating cubes;
 *  - assuming every floating cube needs a support cube beneath it and
 *    counting those phantom supports (pre-2020 habit);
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
  let omitFloating = 0;
  const matchingColumns = new Set<string>();
  for (const cube of structure.coordinates()) {
    const painted = structure.exposedFaceCount(cube.x, cube.y, cube.z);
    // Exposed bottom = grounded cube or floating underside. A cube
    // resting on another cube has no exposed bottom to miscount.
    if (painted + (structure.has(cube.x, cube.y, cube.z - 1) ? 0 : 1) === target) {
      bottomMiscount += 1;
    }
    const cameraFaces = (structure.has(cube.x, cube.y, cube.z + 1) ? 0 : 1)
      + (structure.has(cube.x + 1, cube.y, cube.z) ? 0 : 1)
      + (structure.has(cube.x, cube.y + 1, cube.z) ? 0 : 1);
    if (cameraFaces === target) visibleFacesOnly += 1;
    if (painted === target) {
      matchingColumns.add(`${cube.x},${cube.y}`);
      if (visibleCubeKeys.has(`${cube.x},${cube.y},${cube.z}`)) omitInvisible += 1;
      if (cube.z > 0) omitGroundLayer += 1;
      if (!structure.isFloating(cube.x, cube.y, cube.z)) omitFloating += 1;
    }
  }
  addCandidate(bottomMiscount, 0);
  addCandidate(visibleFacesOnly, 0);
  addCandidate(omitInvisible, 0);
  addCandidate(omitGroundLayer, 0);
  addCandidate(omitFloating, 0);
  if (structure.floatingCount > 0) {
    // Phantom-support error model: insert a support cube under every
    // floating cube and recount the target category in that structure.
    const phantomCubes = [...structure.coordinates()];
    for (const cube of structure.floatingCubes()) {
      phantomCubes.push({ x: cube.x, y: cube.y, z: cube.z - 1 });
    }
    const phantom = new VoxelStructure(phantomCubes);
    addCandidate(solveCubeStructure(phantom).counts[target] ?? 0, 0);
  }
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
      templateId: "sparse-floating-columns-v4",
      templateVersion: 4,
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
          floatingCount: structure.floatingCount,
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
        floatingCount: structure.floatingCount,
        // Additional edge/corner-only contacts of the floating cubes
        // (their structural connection is the single side face).
        floatingEdgeCornerContacts: structure.floatingCubes().reduce(
          (sum, { x, y, z }) => {
            const diagonal = structure.diagonalContacts(x, y, z);
            return sum + diagonal.edge + diagonal.corner;
          },
          0,
        ),
      },
    };
    const validation = validateCubeCountingQuestion(base);
    if (!validation.passed) throw new Error("Cube counting question failed validation");
    return { ...base, validation: { passed: true, checks: validation.checks } };
  });
};
