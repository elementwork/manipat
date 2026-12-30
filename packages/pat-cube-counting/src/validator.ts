import type { ValidationCheck } from "@manipat/core";
import { passesColumnAblation, passesCubeAblation } from "./ablation.js";
import { visibleVoxelFaces } from "./render.js";
import { solveCubeStructure } from "./solver.js";
import type { CubeCountingQuestion, CubeCountingValidationResult } from "./types.js";
import { VoxelStructure } from "./voxel-grid.js";

const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });

const footprintQuality = (structure: VoxelStructure): {
  readonly hasGap: boolean;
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
  if (columns.length === 0) return { hasGap: false, density: 1, distinctHeights: 0 };
  const minX = Math.min(...columns.map(({ x }) => x));
  const maxX = Math.max(...columns.map(({ x }) => x));
  const minY = Math.min(...columns.map(({ y }) => y));
  const maxY = Math.max(...columns.map(({ y }) => y));
  const boundingArea = (maxX - minX + 1) * (maxY - minY + 1);
  return {
    hasGap: columns.length < boundingArea,
    density: columns.length / boundingArea,
    distinctHeights: new Set(heights.values()).size,
  };
};

export const validateCubeCountingQuestion = (
  question: CubeCountingQuestion,
): CubeCountingValidationResult => {
  const structure = new VoxelStructure(question.prompt.figure.cubes);
  const solution = solveCubeStructure(structure);
  const target = question.prompt.targetPaintedFaces;
  const correct = solution.counts[target] ?? 0;
  const matches = question.choices.flatMap((choice, index) => choice === correct ? [index] : []);
  const footprint = footprintQuality(structure);
  const sortedChoices = [...question.choices].sort((a, b) => a - b);
  // The old generator always emitted {c-2, c-1, c, c+1, c+2}, so the median
  // choice was the answer without looking at the figure. A single question
  // cannot enforce the median-answer rate (that is a distribution property,
  // asserted in tests), but the deterministic centered window itself is
  // rejected here. Zero is never a valid choice: the answer is never 0, so
  // a 0 option is freely eliminable and its presence leaks that the answer
  // is small.
  const isCenteredWindow = sortedChoices.length === 5
    && sortedChoices.every((choice, index) => choice === correct - 2 + index);
  const svgPolygonCount = question.prompt.figure.svg.match(/<polygon\b/gu)?.length ?? 0;
  const figure = question.prompt.figure;
  const metadataFloating = question.metadata.floatingCount;
  const checks = [
    // Face-adjacency connectivity: a cube touching the structure only
    // along an edge or a corner is not connected (Research §9.3).
    check("connected", structure.isConnected()),
    check("grounded", structure.hasGroundCube()),
    // Every cube is grounded, rests on the cube below, or floats
    // attached by a side face with nothing beneath (Research §9.2).
    // Floating cubes are valid; detached or top-hanging cubes are not.
    check("supported", structure.isSupported()),
    check(
      "floating-side-attached",
      structure.floatingCubes().every(
        ({ x, y, z }) => structure.sideNeighbors(x, y, z).length > 0,
      ) && structure.unsupportedCubes().length === 0,
    ),
    // Bottom face of any cube is never painted (Research §9.3),
    // including a floating cube's exposed underside.
    check("painting-convention", figure.paintingConvention === "exposed-except-bottom"),
    check(
      "floating-count-consistent",
      (figure.floatingCount === undefined || figure.floatingCount === structure.floatingCount)
        && (metadataFloating === undefined || metadataFloating === structure.floatingCount),
    ),
    check("irregular-footprint", footprint.hasGap && footprint.density <= 0.9),
    check("height-variation", footprint.distinctHeights >= 2),
    check("target-range", target >= 1 && target <= 5),
    check("nonzero-answer", correct > 0),
    check("five-choices", question.choices.length === 5),
    check("unique-choices", new Set(question.choices).size === 5),
    check(
      "choices-in-range",
      question.choices.every(
        (choice) => Number.isInteger(choice) && choice >= 1 && choice <= structure.size,
      ),
    ),
    check("choice-set-not-centered-window", !isCenteredWindow),
    check("exactly-one-answer", matches.length === 1),
    check("correct-index", matches[0] === question.correctChoiceIndex),
    check("shared-figure-id", question.prompt.figure.id.length > 0),
    check("renderable", question.prompt.figure.svg.startsWith("<svg")),
    // The SVG must contain exactly the visible faces: a fully covered face
    // left in the file leaks hidden geometry to anyone inspecting the SVG.
    check("svg-visible-face-count", svgPolygonCount === visibleVoxelFaces(structure).length),
    // No whole column may be removable/addable (inside the footprint
    // bounding box) without changing the rendered picture while counts change.
    check("no-hidden-column-ablation", passesColumnAblation(structure)),
    // Same at single-cube granularity, which is what floating cubes
    // need: no occluded non-essential cube (floating or otherwise) may
    // be removable, and no hidden cube — in particular no hidden
    // side-attached floating cube beside a tower — may be addable
    // inside the bounding box, without changing the rendered picture while
    // counts change. Structurally necessary hidden cubes are exempt
    // (removing one leaves an invalid figure; see ablation.ts).
    check("no-hidden-cube-ablation", passesCubeAblation(structure)),
  ];
  return { passed: checks.every(({ passed }) => passed), checks, matchingChoiceIndices: matches };
};
