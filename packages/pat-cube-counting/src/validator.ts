import { questionVersionCheck, type ValidationCheck } from "@manipat/core";
import { passesColumnAblation, passesCubeAblation } from "./ablation.js";
import { CUBE_DIFFICULTY_SPECS, MAX_CUBE_COUNT, cubeStructureMetrics } from "./difficulty.js";
import { visibleVoxelFaces } from "./render.js";
import { solveCubeStructure } from "./solver.js";
import type { CubeCountingQuestion, CubeCountingValidationResult } from "./types.js";
import { VoxelStructure } from "./voxel-grid.js";

const check = (id: string, passed: boolean): ValidationCheck => ({ id, passed, severity: "error" });

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const rangeMatches = (value: unknown, expected: readonly [number, number]): boolean =>
  Array.isArray(value) && value.length === 2
  && value[0] === expected[0] && value[1] === expected[1];

export const validateCubeCountingQuestion = (
  question: CubeCountingQuestion,
): CubeCountingValidationResult => {
  const structure = new VoxelStructure(question.prompt.figure.cubes);
  const solution = solveCubeStructure(structure);
  const target = question.prompt.targetPaintedFaces;
  const correct = solution.counts[target] ?? 0;
  const matches = question.choices.flatMap((choice, index) => choice === correct ? [index] : []);
  const metrics = cubeStructureMetrics(structure);
  const spec = CUBE_DIFFICULTY_SPECS[question.difficulty.band];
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
  // Difficulty-band conformance (difficulty.ts): cube count inside
  // the band range, and the recorded difficultyComponents matching
  // the spec table and the figure's structural metrics (floating
  // target met exactly, hidden-essential and depth counts inside
  // their target ranges, asked N and its weights recorded,
  // downgradedFrom null — no silent downgrade exists).
  const components = question.metadata.difficultyComponents;
  const componentsConsistent = isRecord(components)
    && components.band === question.difficulty.band
    && rangeMatches(components.targetCubeRange, spec.targetCubeRange)
    && components.cubeCount === metrics.cubeCount
    && components.floatingTarget === metrics.floatingCount
    && rangeMatches(components.hiddenEssentialTarget, spec.hiddenEssentialRange)
    && components.hiddenEssentialCount === metrics.hiddenEssentialCount
    && rangeMatches(components.depthLayersTarget, spec.depthLayersRange)
    && components.depthLayers === metrics.depthLayers
    && components.structureKind === metrics.structureKind
    && components.targetPaintedFaces === target
    && Array.isArray(components.targetPaintedFacesWeights)
    && components.targetPaintedFacesWeights.length === 5
    && components.targetPaintedFacesWeights.every(
      (weight, index) => weight === spec.targetPaintedFacesWeights[index],
    )
    && components.downgradedFrom === null;
  const compactBlock = metrics.structureKind === "compact-block";
  const checks = [
    questionVersionCheck(question),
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
    // Only the ground-resting bottom is unpainted (Research §9.3,
    // owner decision 2026-12-30); a floating cube's exposed underside
    // is painted. The superseded "exposed-except-bottom" value fails.
    check("painting-convention", figure.paintingConvention === "exposed-except-ground-bottom"),
    check(
      "floating-count-consistent",
      (figure.floatingCount === undefined || figure.floatingCount === structure.floatingCount)
        && (metadataFloating === undefined || metadataFloating === structure.floatingCount),
    ),
    // Irregular footprint with height variation, except band 1 may
    // emit a compact rectangular block (full footprint, possibly one
    // flat layer) as a simple whole-block introductory figure.
    // Compact blocks above band 1 are rejected here.
    check(
      "irregular-footprint",
      (question.difficulty.band === 1 && compactBlock)
        || (metrics.columnCount < metrics.boundingArea
          && metrics.footprintDensity <= 0.9),
    ),
    check(
      "height-variation",
      (question.difficulty.band === 1 && compactBlock)
        || metrics.distinctHeights >= 2,
    ),
    check(
      "cube-count-band",
      metrics.cubeCount >= spec.targetCubeRange[0]
        && metrics.cubeCount <= spec.targetCubeRange[1],
    ),
    // Hard cap 32 cubes at any band (owner decision 2026-12-30).
    check("cube-count-cap", metrics.cubeCount <= MAX_CUBE_COUNT),
    check("difficulty-components-consistent", componentsConsistent),
    check(
      "floating-band",
      metrics.floatingCount >= spec.floatingRange[0]
        && metrics.floatingCount <= spec.floatingRange[1],
    ),
    check(
      "hidden-essential-band",
      metrics.hiddenEssentialCount >= spec.hiddenEssentialRange[0]
        && metrics.hiddenEssentialCount <= spec.hiddenEssentialRange[1],
    ),
    check(
      "depth-layers-band",
      metrics.depthLayers >= spec.depthLayersRange[0]
        && metrics.depthLayers <= spec.depthLayersRange[1],
    ),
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
