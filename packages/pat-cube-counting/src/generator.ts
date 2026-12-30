import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
} from "@manipat/core";
import { renderVoxelStructure } from "./render.js";
import { solveCubeStructure } from "./solver.js";
import type { CubeCountingFigure, CubeCountingQuestion } from "./types.js";
import { validateCubeCountingQuestion } from "./validator.js";
import { VoxelStructure } from "./voxel-grid.js";

interface ColumnCoordinate {
  readonly x: number;
  readonly y: number;
}

const columnKey = ({ x, y }: ColumnCoordinate): string => `${x},${y}`;
const PLANAR_DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const connectedFootprint = (
  random: RandomSource,
  side: number,
  targetColumns: number,
): readonly ColumnCoordinate[] => {
  const center = Math.floor(side / 2);
  const columns = new Map<string, ColumnCoordinate>();
  const start: ColumnCoordinate = { x: center, y: center };
  columns.set(columnKey(start), start);

  for (let step = 1; columns.size < targetColumns; step += 1) {
    const frontier = new Map<string, ColumnCoordinate>();
    for (const column of columns.values()) {
      for (const [dx, dy] of PLANAR_DIRECTIONS) {
        const candidate: ColumnCoordinate = { x: column.x + dx, y: column.y + dy };
        if (candidate.x < 0 || candidate.y < 0 || candidate.x >= side || candidate.y >= side) continue;
        const key = columnKey(candidate);
        if (!columns.has(key)) frontier.set(key, candidate);
      }
    }
    const candidates = [...frontier.values()];
    if (candidates.length === 0) break;
    const picked = random.fork(`footprint-${step}`).pick(candidates);
    columns.set(columnKey(picked), picked);
  }

  return [...columns.values()].sort((a, b) => a.y - b.y || a.x - b.x);
};

/** Build a sparse, connected DAT-style cube assembly with short runs and towers. */
const buildStructure = (seed: string, difficulty: 1 | 2 | 3 | 4 | 5): VoxelStructure => {
  const random = createRandomSource(seed);
  const side = difficulty >= 4 ? 5 : 4;
  const minimumColumns = 6 + difficulty;
  const maximumColumns = Math.min(side * side - 3, 9 + difficulty * 2);
  const targetColumns = random.fork("column-count").int(minimumColumns, maximumColumns);
  const footprint = connectedFootprint(random.fork("footprint"), side, targetColumns);
  const structure = new VoxelStructure();

  const maximumHeight = difficulty <= 1 ? 2 : difficulty <= 3 ? 3 : 4;
  const towerBudget = Math.max(2, Math.round(footprint.length * (0.22 + difficulty * 0.045)));
  const towerKeys = new Set(
    random.fork("tower-columns").shuffle(footprint).slice(0, towerBudget).map(columnKey),
  );

  // Construct from the camera toward the back. Raise a rear column
  // just enough to keep at least half its top diamond visible.
  for (const column of [...footprint].reverse()) {
    const local = random.fork(`height-${column.x}-${column.y}`);
    let height = 1;
    if (towerKeys.has(columnKey(column))) {
      height = local.int(2, maximumHeight);
    } else if (difficulty >= 3 && local.float(0, 1) < 0.22) {
      height = 2;
    }
    while (height < maximumHeight && !structure.hasVisibleTop(column.x, column.y, height)) height++;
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

const acceptedStructure = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5,
  minimumPaintCategories: number,
): {
  readonly structure: VoxelStructure;
  readonly solution: ReturnType<typeof solveCubeStructure>;
  readonly eligible: readonly (1 | 2 | 3 | 4 | 5)[];
} => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const structure = buildStructure(`${seed}:layout-${attempt}`, difficulty);
    if (!examLikeStructure(structure)) continue;
    const solution = solveCubeStructure(structure);
    const eligible = ([1, 2, 3, 4, 5] as const).filter(
      (painted) => (solution.counts[painted] ?? 0) > 0,
    );
    if (eligible.length >= minimumPaintCategories) return { structure, solution, eligible };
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

const answerChoices = (correct: number, total: number, random: RandomSource): readonly number[] => {
  const start = random.int(Math.max(0, correct - 4), Math.min(correct, total - 4));
  return random.shuffle(Array.from({ length: 5 }, (_, i) => start + i));
};

export const generateCubeCountingSet = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5 = 3,
  questionCount = 3,
): readonly CubeCountingQuestion[] => {
  const { structure, solution, eligible } = acceptedStructure(seed, difficulty, questionCount);
  const metrics = footprintMetrics(structure);
  const figure = figureFromStructure(structure);
  return createRandomSource(seed).fork("targets").shuffle(eligible).slice(0, questionCount).map((target) => {
    const correct = solution.counts[target] ?? 0;
    const choices = answerChoices(correct, structure.size, createRandomSource(seed).fork(`choices-${target}`));
    const correctChoiceIndex = choices.indexOf(correct);
    const base: CubeCountingQuestion = {
      id: `${figure.id}-faces-${target}`,
      engineVersion: "0.2.0",
      type: "cube-counting",
      seed,
      templateId: "visible-supported-columns-v3",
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
      },
    };
    const validation = validateCubeCountingQuestion(base);
    if (!validation.passed) throw new Error("Cube counting question failed validation");
    return { ...base, validation: { passed: true, checks: validation.checks } };
  });
};
