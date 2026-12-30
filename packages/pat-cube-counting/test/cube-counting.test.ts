import { createVoxelInstancedRender } from "@manipat/renderer-three";
import { describe, expect, it } from "vitest";
import {
  VoxelStructure,
  exposedVoxelFaces,
  findColumnAblationViolations,
  findCubeAblationViolations,
  generateCubeCountingSet,
  passesColumnAblation,
  renderVoxelStructure,
  solveCubeStructure,
  validateCubeCountingQuestion,
  visibleVoxelFaces,
  voxelPictureSignature,
  voxelSilhouetteCellKeys,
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
        paintingConvention: "exposed-except-bottom",
        floatingCount: structure.floatingCount,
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
  it("never paints any bottom face: grounded, stacked, or floating (Research §9.3)", () => {
    const single = new VoxelStructure([{ x: 0, y: 0, z: 0 }]);
    expect(single.exposedFaceCount(0, 0, 0)).toBe(5);
    single.add(0, 0, 1);
    expect(single.exposedFaceCount(0, 0, 0)).toBe(4);
    expect(single.exposedFaceCount(0, 0, 1)).toBe(5);
    // Floating cube beside the tower top: its underside is exposed to
    // the air but still never painted, so it has 4 painted faces
    // (top, +x, +y, -y), not 5. The old resting-bottom-only rule
    // counted the floating underside and got this wrong.
    single.add(1, 0, 1);
    expect(single.isFloating(1, 0, 1)).toBe(true);
    expect(single.exposedFaceCount(1, 0, 1)).toBe(4);
  });

  it("tallies a floating chain with edge/corner contact exactly", () => {
    // Ground row (0..2, 1, 0), tower (0,0,0-1), floating arm
    // (1,0,1)-(2,0,1). The arm tip (2,0,1) additionally touches
    // (2,1,0) along an edge and (1,1,0) at a corner; diagonal contact
    // hides no face and its exposed bottom is never painted.
    // Hand tally: 3 painted x4 {(0,0,0),(1,0,1),(0,1,0),(1,1,0)},
    // 4 painted x3 {(0,0,1),(2,0,1),(2,1,0)}.
    const structure = new VoxelStructure([
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 },
      { x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 2, y: 1, z: 0 },
    ]);
    expect(structure.floatingCubes()).toEqual([
      { x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 },
    ]);
    expect(structure.diagonalContacts(2, 0, 1)).toEqual({ edge: 1, corner: 1 });
    expect(structure.exposedFaceCount(2, 0, 1)).toBe(4);
    const solution = solveCubeStructure(structure);
    expect(solution.counts).toEqual({ 0: 0, 1: 0, 2: 0, 3: 4, 4: 3, 5: 0 });
    expect(Object.values(solution.counts).reduce((sum, count) => sum + count, 0))
      .toBe(structure.size);
  });

  it("rejects edge/corner-only connection and unsupported hanging cubes", () => {
    // (1,1,1) touches the tower top (0,0,1) only along an edge: not a
    // cemented connection, and not floating (no side-face attachment).
    const edgeOnly: readonly CubeCoordinate[] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 1, y: 1, z: 1 },
    ];
    const structure = new VoxelStructure(edgeOnly);
    expect(structure.isConnected()).toBe(false);
    expect(structure.unsupportedCubes()).toEqual([{ x: 1, y: 1, z: 1 }]);
    const validation = validateCubeCountingQuestion(
      questionFor(edgeOnly, 5, [1, 3, 4, 5, 6], 3),
    );
    expect(validation.checks.find(({ id }) => id === "connected")?.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "supported")?.passed).toBe(false);

    const hanging = new VoxelStructure([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 2 }]);
    expect(hanging.isSupported()).toBe(false);
    expect(hanging.floatingCount).toBe(0);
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
    // isolates the ablation checks as the reason for rejection. The
    // occluded column's top cube is also individually removable without
    // changing the picture, so single-cube ablation fires too.
    const validation = validateCubeCountingQuestion(
      questionFor(auditCounterexampleCubes, 3, [1, 2, 3, 4, 6], 2),
    );
    expect(validation.passed).toBe(false);
    expect(validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).sort())
      .toEqual(["no-hidden-column-ablation", "no-hidden-cube-ablation"]);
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

  it("rejects an occluded non-essential floating cube, and its hidden addition", () => {
    // Columns (0,0):3, (1,1):3, (1,2):4 plus ground connectors. The
    // floating cube (0,1,2) sits exactly behind the (1,2,3) cube in
    // projection: adding or removing it leaves the rendered picture
    // identical while category counts change (same picture, different
    // answer), so both directions are ablation violations.
    const column = (x: number, y: number, height: number): CubeCoordinate[] =>
      Array.from({ length: height }, (_, z) => ({ x, y, z }));
    const base: readonly CubeCoordinate[] = [
      ...column(0, 0, 3), ...column(1, 1, 3), ...column(1, 2, 4),
      { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 },
    ];
    const withFloating = new VoxelStructure([...base, { x: 0, y: 1, z: 2 }]);
    expect(withFloating.isFloating(0, 1, 2)).toBe(true);
    expect(voxelPictureSignature(withFloating))
      .toBe(voxelPictureSignature(new VoxelStructure(base)));
    expect(findCubeAblationViolations(withFloating)).toContainEqual(
      { type: "remove-cube", cube: { x: 0, y: 1, z: 2 } },
    );
    expect(findCubeAblationViolations(new VoxelStructure(base))).toContainEqual(
      { type: "add-cube", cube: { x: 0, y: 1, z: 2 } },
    );
  });

  it("licenses a structurally necessary hidden support cube", () => {
    // (0,0,0) is invisible (both front neighbours present, tower cube
    // above), but removing it leaves (0,0,1) with no side attachment
    // and disconnects it: exactly the hidden support DAT convention
    // tells the examinee to assume, so it is not an ablation violation.
    const structure = new VoxelStructure([
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 0 },
    ]);
    expect(findCubeAblationViolations(structure)).toEqual([]);
    expect(findColumnAblationViolations(structure)).toEqual([]);
  });

  it("distinguishes a notch-filling floating cube by picture, not silhouette", () => {
    // The floating cube (1,2,2) fills a screen-space notch: removing
    // its column leaves the silhouette identical, but the internal
    // line art changes, so the examinee can see it and it must not be
    // treated as hidden. (Silhouette-only ablation rejected most
    // readable floating figures for exactly this reason.)
    const cubes: readonly CubeCoordinate[] = [
      { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 },
      { x: 1, y: 1, z: 0 }, { x: 2, y: 1, z: 0 }, { x: 0, y: 2, z: 0 },
      { x: 0, y: 3, z: 0 }, { x: 1, y: 3, z: 0 }, { x: 0, y: 4, z: 0 },
      { x: 0, y: 5, z: 0 }, { x: 1, y: 5, z: 0 },
      { x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 1 }, { x: 0, y: 1, z: 1 },
      { x: 1, y: 1, z: 1 },
      { x: 0, y: 0, z: 2 }, { x: 1, y: 0, z: 2 }, { x: 2, y: 0, z: 2 },
      { x: 0, y: 1, z: 2 }, { x: 1, y: 1, z: 2 }, { x: 1, y: 2, z: 2 },
    ];
    const structure = new VoxelStructure(cubes);
    const without = new VoxelStructure(
      cubes.filter(({ x, y }) => !(x === 1 && y === 2)),
    );
    expect(structure.isFloating(1, 2, 2)).toBe(true);
    expect([...voxelSilhouetteCellKeys(structure)].sort())
      .toEqual([...voxelSilhouetteCellKeys(without)].sort());
    expect(voxelPictureSignature(structure)).not.toBe(voxelPictureSignature(without));
    expect(findColumnAblationViolations(structure)).not.toContainEqual(
      { type: "remove-column", x: 1, y: 2 },
    );
  });

  it("generates floating cubes at the designed rate per difficulty", () => {
    const expected: Readonly<Record<number, readonly number[]>> = {
      1: [0, 1],
      2: [1],
      3: [1, 2],
      4: [2],
      5: [2, 3],
    };
    for (const difficulty of [1, 2, 3, 4, 5] as const) {
      let floatingTotal = 0;
      const figures = 40;
      for (let index = 0; index < figures; index += 1) {
        const questions = generateCubeCountingSet(`floating-${difficulty}-${index}`, difficulty);
        const first = questions[0] as CubeCountingQuestion;
        const floatingCount = Number(first.metadata.floatingCount);
        expect(expected[difficulty]).toContain(floatingCount);
        expect(first.prompt.figure.floatingCount).toBe(floatingCount);
        const structure = new VoxelStructure(first.prompt.figure.cubes);
        expect(structure.floatingCount).toBe(floatingCount);
        // Generated floating cubes are held by exactly one side face
        // at placement; a chain anchor may gain a second side neighbour
        // (the next arm cube), never a support beneath.
        for (const cube of structure.floatingCubes()) {
          expect(structure.has(cube.x, cube.y, cube.z - 1)).toBe(false);
          expect(structure.sideNeighbors(cube.x, cube.y, cube.z).length)
            .toBeGreaterThanOrEqual(1);
        }
        for (const question of questions) {
          expect(validateCubeCountingQuestion(question).passed).toBe(true);
          expect(question.choices).not.toContain(0);
        }
        floatingTotal += floatingCount;
      }
      // Mean floating count rises monotonically: 0.5/1/1.5/2/2.5 by
      // design; assert with sampling margin.
      expect(floatingTotal / figures).toBeGreaterThanOrEqual(difficulty * 0.5 - 0.35);
      expect(floatingTotal / figures).toBeLessThanOrEqual(difficulty * 0.5 + 0.35);
    }
  }, 60_000);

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
