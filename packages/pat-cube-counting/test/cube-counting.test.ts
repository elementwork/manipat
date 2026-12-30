import { createVoxelInstancedRender } from "@manipat/renderer-three";
import { describe, expect, it } from "vitest";
import {
  VoxelStructure,
  exposedVoxelFaces,
  findColumnAblationViolations,
  generateCubeCountingSet,
  passesColumnAblation,
  renderVoxelStructure,
  validateCubeCountingQuestion,
  visibleVoxelFaces,
  type CubeCountingQuestion,
  type CubeCoordinate,
} from "../src/index.js";

/** Column heights {(0,0):2,(1,0):1,(0,1):1,(1,1):3,(2,1):1,(2,2):1}. */
const auditCounterexampleCubes: readonly CubeCoordinate[] = [
  { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 1, y: 1, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: 2 },
  { x: 2, y: 1, z: 0 },
  { x: 2, y: 2, z: 0 },
];

const questionFor = (
  cubes: readonly CubeCoordinate[],
  targetPaintedFaces: 1 | 2 | 3 | 4 | 5,
  choices: readonly number[],
  correctChoiceIndex: number,
): CubeCountingQuestion => {
  const structure = new VoxelStructure(cubes);
  return {
    id: "test-question",
    engineVersion: "0.1.0",
    type: "cube-counting",
    seed: "test",
    templateId: "test",
    templateVersion: 1,
    prompt: {
      figure: {
        id: "test-figure",
        cubes: structure.coordinates(),
        svg: renderVoxelStructure(structure),
        fingerprint: "test",
        paintingConvention: "exposed-except-resting-bottom",
      },
      targetPaintedFaces,
    },
    choices,
    correctChoiceIndex,
    explanation: {
      type: "cube-counting",
      targetPaintedFaces,
      matchingCubes: [],
      count: choices[correctChoiceIndex] ?? 0,
    },
    difficulty: { raw: 30, normalized: 0.5, band: 3, components: {} },
    validation: { passed: false, checks: [] },
    fingerprints: { figure: "test" },
    metadata: {},
  };
};

describe("cube counting", () => {
  it("applies the unpainted resting-bottom convention", () => {
    const single = new VoxelStructure([{ x: 0, y: 0, z: 0 }]);
    expect(single.exposedFaceCount(0, 0, 0)).toBe(5);
    single.add(0, 0, 1);
    expect(single.exposedFaceCount(0, 0, 0)).toBe(4);
    expect(single.exposedFaceCount(0, 0, 1)).toBe(5);
  });

  it("renders one cube with the front vertical corner below the top diamond", () => {
    const single = new VoxelStructure([{ x: 0, y: 0, z: 0 }]);
    const svg = renderVoxelStructure(single);
    expect(svg.match(/<polygon\b/gu)).toHaveLength(3);
    // project(1, 1, 0) = (0, 50): this is the lower front corner shared by
    // x-max/y-max. The old rear-face renderer never reached this point.
    expect(svg).toContain("0,50");
    expect(svg).toContain("Closed isometric stack");
  });

  it("culls a shared side while retaining the closed surface of adjacent cubes", () => {
    const pair = new VoxelStructure([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
    ]);
    const svg = renderVoxelStructure(pair);
    expect(svg.match(/<polygon\b/gu)).toHaveLength(5);
  });

  it("culls fully covered faces from the SVG instead of painting over them", () => {
    // Audit counterexample: column (0,0) is completely occluded by the
    // diagonal front column (1,1). Its three exposed faces must not appear
    // in the SVG file at all (file-level leak), so the polygon count equals
    // the visible-face count, not the exposed-face count.
    const structure = new VoxelStructure(auditCounterexampleCubes);
    expect(exposedVoxelFaces(structure)).toHaveLength(18);
    expect(visibleVoxelFaces(structure)).toHaveLength(15);
    const svg = renderVoxelStructure(structure);
    expect(svg.match(/<polygon\b/gu)).toHaveLength(visibleVoxelFaces(structure).length);
  });

  it("rejects the audit counterexample: a fully occluded non-essential column", () => {
    const structure = new VoxelStructure(auditCounterexampleCubes);
    expect(passesColumnAblation(structure)).toBe(false);
    expect(findColumnAblationViolations(structure)).toContainEqual(
      { type: "remove-column", x: 0, y: 0 },
    );
    // Target 3 has count 3; every other validator check passes, so this
    // isolates the ablation check as the reason for rejection.
    const validation = validateCubeCountingQuestion(
      questionFor(auditCounterexampleCubes, 3, [1, 2, 3, 4, 6], 2),
    );
    expect(validation.passed).toBe(false);
    expect(validation.checks.filter(({ passed }) => !passed).map(({ id }) => id))
      .toEqual(["no-hidden-column-ablation"]);
  });

  it("rejects a figure where a hidden column can be added inside the footprint", () => {
    // The counterexample with the occluded column removed: adding a column
    // of height 1 or 2 at the empty (0,0) cell leaves the silhouette
    // unchanged while painted-face counts change.
    const cubes = auditCounterexampleCubes.filter(({ x, y }) => !(x === 0 && y === 0));
    const structure = new VoxelStructure(cubes);
    expect(findColumnAblationViolations(structure)).toContainEqual(
      { type: "add-column", x: 0, y: 0, height: 2 },
    );
    const validation = validateCubeCountingQuestion(questionFor(cubes, 4, [1, 2, 4, 5, 7], 2));
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "no-hidden-column-ablation")?.passed)
      .toBe(false);
  });

  it("rejects the old centered choice window and zero choices", () => {
    const [question] = generateCubeCountingSet("choice-window", 3);
    const correct = question!.choices[question!.correctChoiceIndex] as number;
    const centered = {
      ...question!,
      choices: [correct - 2, correct - 1, correct, correct + 1, correct + 2],
      correctChoiceIndex: 2,
    };
    const centeredValidation = validateCubeCountingQuestion(centered);
    expect(centeredValidation.checks.find(
      ({ id }) => id === "choice-set-not-centered-window",
    )?.passed).toBe(false);

    const withZero = { ...question!, choices: [0, ...question!.choices.slice(1)] };
    const zeroValidation = validateCubeCountingQuestion(withZero);
    expect(zeroValidation.checks.find(({ id }) => id === "choices-in-range")?.passed)
      .toBe(false);
  });

  it("is deterministic for a fixed seed", () => {
    const first = generateCubeCountingSet("deterministic", 5);
    const second = generateCubeCountingSet("deterministic", 5);
    expect(second.map(({ id, choices, correctChoiceIndex }) => ({ id, choices, correctChoiceIndex })))
      .toEqual(first.map(({ id, choices, correctChoiceIndex }) => ({ id, choices, correctChoiceIndex })));
  });

  it("generates sparse shared figures with three valid questions", () => {
    // Also collects the choice-set distribution: the old generator always
    // emitted {c-2..c+2}, so the median choice was the answer 100% of the
    // time. Error-model distractors with a uniformly chosen answer rank
    // should put the median at about the chance rate (<=25% by design;
    // asserted with margin), never emit 0, and never emit the centered
    // window. The lower bound guards against a never-median leak.
    let questionTotal = 0;
    let medianIsAnswer = 0;
    for (let index = 0; index < 1_000; index += 1) {
      const questions = generateCubeCountingSet(`cubes-${index}`, ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5);
      expect(questions).toHaveLength(3);
      expect(new Set(questions.map(({ prompt }) => prompt.figure.id)).size).toBe(1);
      const first = questions[0]!;
      expect(Number(first.metadata.footprintDensity)).toBeLessThanOrEqual(0.9);
      expect(Number(first.metadata.footprintColumns)).toBeLessThan(Number(first.metadata.footprintBoundingArea));
      expect(Number(first.metadata.distinctColumnHeights)).toBeGreaterThanOrEqual(2);
      for (const question of questions) {
        const validation = validateCubeCountingQuestion(question);
        expect(validation.passed).toBe(true);
        expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
        expect(question.choices).not.toContain(0);
        const sorted = [...question.choices].sort((a, b) => a - b);
        const correct = question.choices[question.correctChoiceIndex] as number;
        expect(sorted).not.toEqual([correct - 2, correct - 1, correct, correct + 1, correct + 2]);
        questionTotal += 1;
        if (sorted[2] === correct) medianIsAnswer += 1;
      }
    }
    const medianRate = medianIsAnswer / questionTotal;
    expect(medianRate).toBeLessThanOrEqual(0.3);
    expect(medianRate).toBeGreaterThanOrEqual(0.05);
  }, 60_000);

  it("builds one Three.js instance per voxel", () => {
    const structure = new VoxelStructure([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }]);
    using render = createVoxelInstancedRender(structure.centers());
    expect(render.mesh.count).toBe(2);
  });
});
