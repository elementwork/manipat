import { createVoxelInstancedRender } from "@manipat/renderer-three";
import { describe, expect, it } from "vitest";
import {
  CUBE_DIFFICULTY_SPECS,
  VoxelStructure,
  cubeStructureMetrics,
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
    engineVersion: "0.2.0",
    schemaVersion: 2,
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
        paintingConvention: "exposed-except-ground-bottom",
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
    difficulty: { raw: 30, normalized: 0.6, band: 3, components: {} },
    validation: { passed: false, checks: [] },
    fingerprints: { figure: "test" },
    metadata: {
      // Recorded components describe the figure truthfully; whether
      // the figure meets the band-3 ranges is checked separately.
      difficultyComponents: (() => {
        const metrics = cubeStructureMetrics(structure);
        const spec = CUBE_DIFFICULTY_SPECS[3];
        return {
          band: 3,
          targetCubeRange: [...spec.targetCubeRange],
          cubeCount: metrics.cubeCount,
          floatingTarget: metrics.floatingCount,
          floatingCount: metrics.floatingCount,
          hiddenEssentialTarget: [...spec.hiddenEssentialRange],
          hiddenEssentialCount: metrics.hiddenEssentialCount,
          hiddenCount: metrics.hiddenCount,
          depthLayersTarget: [...spec.depthLayersRange],
          depthLayers: metrics.depthLayers,
          structureKind: metrics.structureKind,
          targetPaintedFaces,
          targetPaintedFacesWeights: [...spec.targetPaintedFacesWeights],
          generationAttempts: 1,
          downgradedFrom: null,
        };
      })(),
    },
  };
};

describe("cube counting", () => {
  it("paints a floating underside; only the ground-resting bottom is unpainted (§9.3)", () => {
    const single = new VoxelStructure([{ x: 0, y: 0, z: 0 }]);
    // Ground-resting bottom unpainted: top + 4 sides.
    expect(single.exposedFaceCount(0, 0, 0)).toBe(5);
    single.add(0, 0, 1);
    expect(single.exposedFaceCount(0, 0, 0)).toBe(4);
    expect(single.exposedFaceCount(0, 0, 1)).toBe(5);
    // Floating cube beside the tower top: its exposed underside IS
    // painted (owner decision 2026-12-30 per ADA "except for the
    // bottom on which it is resting" + DAT Bootcamp/eruditionprep),
    // so top + 3 sides + underside = 5, not 4.
    single.add(1, 0, 1);
    expect(single.isFloating(1, 0, 1)).toBe(true);
    expect(single.exposedFaceCount(1, 0, 1)).toBe(5);
    // Figure A from the decision discussion: 3-layer column plus a
    // side-anchored floating cube at the top layer.
    const figureA = new VoxelStructure([
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 2 },
      { x: 1, y: 0, z: 2 },
    ]);
    expect(figureA.isFloating(1, 0, 2)).toBe(true);
    expect(figureA.exposedFaceCount(1, 0, 2)).toBe(5);
    // Column cubes each have 4 (z=0: 4 sides; z=1: 4 sides; z=2:
    // top + 3 sides), the floating cube has 5.
    expect(solveCubeStructure(figureA).counts)
      .toEqual({ 0: 0, 1: 0, 2: 0, 3: 0, 4: 3, 5: 1 });
  });

  it("tallies a floating chain with edge/corner contact exactly", () => {
    // Ground row (0..2, 1, 0), tower (0,0,0-1), floating arm
    // (1,0,1)-(2,0,1). The arm tip (2,0,1) additionally touches
    // (2,1,0) along an edge and (1,1,0) at a corner; diagonal contact
    // hides no face, and both arm cubes' exposed undersides are
    // painted (§9.3).
    // Hand tally: 3 painted x3 {(0,0,0),(0,1,0),(1,1,0)},
    // 4 painted x3 {(0,0,1),(1,0,1),(2,1,0)}, 5 painted x1 {(2,0,1)}.
    const structure = new VoxelStructure([
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 },
      { x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 2, y: 1, z: 0 },
    ]);
    expect(structure.floatingCubes()).toEqual([
      { x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 },
    ]);
    expect(structure.diagonalContacts(2, 0, 1)).toEqual({ edge: 1, corner: 1 });
    expect(structure.exposedFaceCount(2, 0, 1)).toBe(5);
    const solution = solveCubeStructure(structure);
    expect(solution.counts).toEqual({ 0: 0, 1: 0, 2: 0, 3: 3, 4: 3, 5: 1 });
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

    // (1,1,2) touches the tower top (0,0,1) only at one corner point:
    // likewise not a cemented connection (owner decision 2026-12-30:
    // edge-only and corner-only contact are both illegal).
    const cornerOnly: readonly CubeCoordinate[] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 1, y: 1, z: 2 },
    ];
    const cornerStructure = new VoxelStructure(cornerOnly);
    expect(cornerStructure.isConnected()).toBe(false);
    expect(cornerStructure.unsupportedCubes()).toEqual([{ x: 1, y: 1, z: 2 }]);
    const cornerValidation = validateCubeCountingQuestion(
      questionFor(cornerOnly, 5, [1, 3, 4, 5, 6], 3),
    );
    expect(cornerValidation.checks.find(({ id }) => id === "connected")?.passed).toBe(false);
    expect(cornerValidation.checks.find(({ id }) => id === "supported")?.passed).toBe(false);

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
    // Target 3 has count 3; apart from floating-band and cube-count-band
    // (this handmade figure has no floating cube and is below the
    // band-3 size range, so it is not a band-3 figure), the
    // ablation checks are the reason for rejection. The
    // occluded column's top cube is also individually removable without
    // changing the picture, so single-cube ablation fires too.
    const validation = validateCubeCountingQuestion(
      questionFor(auditCounterexampleCubes, 3, [1, 2, 3, 4, 6], 2),
    );
    expect(validation.passed).toBe(false);
    expect(validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).sort())
      .toEqual(["cube-count-band", "floating-band", "no-hidden-column-ablation", "no-hidden-cube-ablation"]);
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
      // One figure carries up to four questions (re-audit §9); a
      // downgrade to three must be recorded, never silent.
      expect(questions.length).toBeGreaterThanOrEqual(3);
      expect(questions.length).toBeLessThanOrEqual(4);
      expect(questions[0]!.metadata.sharedFigureActualQuestionCount)
        .toBe(questions.length);
      if (questions.length < 4) {
        expect(typeof questions[0]!.metadata.sharedFigureDowngradeReason).toBe("string");
      }
      expect(new Set(questions.map(({ prompt }) => prompt.targetPaintedFaces)).size)
        .toBe(questions.length);
      expect(new Set(questions.map(({ prompt }) => prompt.figure.id)).size).toBe(1);
      const first = questions[0]!;
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const components = first.metadata.difficultyComponents as {
        structureKind: string;
        cubeCount: number;
      };
      // Cube count inside the band range at every band.
      expect(components.cubeCount)
        .toBeGreaterThanOrEqual(CUBE_DIFFICULTY_SPECS[band].targetCubeRange[0]);
      expect(components.cubeCount)
        .toBeLessThanOrEqual(CUBE_DIFFICULTY_SPECS[band].targetCubeRange[1]);
      if (band === 1 && components.structureKind === "compact-block") {
        // Simple whole-block introductory figure: full rectangular
        // footprint, possibly a single flat layer.
        expect(Number(first.metadata.footprintDensity)).toBe(1);
        expect(Number(first.metadata.footprintColumns))
          .toBe(Number(first.metadata.footprintBoundingArea));
      } else {
        expect(components.structureKind).toBe("tree-footprint");
        expect(Number(first.metadata.footprintDensity)).toBeLessThanOrEqual(0.9);
        expect(Number(first.metadata.footprintColumns))
          .toBeLessThan(Number(first.metadata.footprintBoundingArea));
        expect(Number(first.metadata.distinctColumnHeights)).toBeGreaterThanOrEqual(2);
      }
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
  }, 180_000); // larger band-4/5 figures (up to the 32-cube cap) generate slower

  it("builds one Three.js instance per voxel", () => {
    const structure = new VoxelStructure([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }]);
    using render = createVoxelInstancedRender(structure.centers());
    expect(render.mesh.count).toBe(2);
  });

  it("meets the band difficulty contract across distributions", () => {
    // Batch-5 distribution assertions (50 figures per band): cube
    // count medians rising by band toward the hard cap of 32 cubes
    // (owner decision 2026-12-30; max must never exceed 32),
    // structural components (floating,
    // hidden essential, depth) rising with band, compact blocks only
    // at band 1, asked N shifting down with band, median choice
    // never the systematic answer, and 0 never a choice.
    interface BandStats {
      sizeMedian: number;
      floatingMean: number;
      hiddenMean: number;
      depthMean: number;
      targetMean: number;
      compactCount: number;
    }
    const stats = new Map<number, BandStats>();
    let questionTotal = 0;
    let medianIsAnswer = 0;
    for (const band of [1, 2, 3, 4, 5] as const) {
      const spec = CUBE_DIFFICULTY_SPECS[band];
      const sizes: number[] = [];
      let floatingTotal = 0;
      let hiddenTotal = 0;
      let depthTotal = 0;
      let targetTotal = 0;
      let targetCount = 0;
      let compactCount = 0;
      for (let index = 0; index < 50; index += 1) {
        const questions = generateCubeCountingSet(`cube-band-${band}-${index}`, band);
        const components = questions[0]!.metadata.difficultyComponents as {
          cubeCount: number;
          floatingCount: number;
          hiddenEssentialCount: number;
          depthLayers: number;
          structureKind: string;
          downgradedFrom: unknown;
        };
        expect(components.cubeCount).toBeGreaterThanOrEqual(spec.targetCubeRange[0]);
        expect(components.cubeCount).toBeLessThanOrEqual(spec.targetCubeRange[1]);
        expect(components.cubeCount).toBeLessThanOrEqual(32);
        expect(components.hiddenEssentialCount)
          .toBeGreaterThanOrEqual(spec.hiddenEssentialRange[0]);
        expect(components.hiddenEssentialCount)
          .toBeLessThanOrEqual(spec.hiddenEssentialRange[1]);
        expect(components.depthLayers).toBeGreaterThanOrEqual(spec.depthLayersRange[0]);
        expect(components.depthLayers).toBeLessThanOrEqual(spec.depthLayersRange[1]);
        expect(components.downgradedFrom).toBeNull();
        sizes.push(components.cubeCount);
        floatingTotal += components.floatingCount;
        hiddenTotal += components.hiddenEssentialCount;
        depthTotal += components.depthLayers;
        if (components.structureKind === "compact-block") compactCount += 1;
        for (const question of questions) {
          targetTotal += question.prompt.targetPaintedFaces;
          targetCount += 1;
          questionTotal += 1;
          expect(question.choices).not.toContain(0);
          const sorted = [...question.choices].sort((a, b) => a - b);
          if (sorted[2] === question.choices[question.correctChoiceIndex]) {
            medianIsAnswer += 1;
          }
        }
      }
      sizes.sort((a, b) => a - b);
      stats.set(band, {
        sizeMedian: sizes[Math.floor(sizes.length / 2)]!,
        floatingMean: floatingTotal / 50,
        hiddenMean: hiddenTotal / 50,
        depthMean: depthTotal / 50,
        targetMean: targetTotal / targetCount,
        compactCount,
      });
    }
    const medians = [1, 2, 3, 4, 5].map((band) => stats.get(band)!.sizeMedian);
    for (let index = 1; index < medians.length; index += 1) {
      expect(medians[index]!).toBeGreaterThanOrEqual(medians[index - 1]!);
    }
    expect(stats.get(5)!.sizeMedian).toBeLessThanOrEqual(32);
    expect(stats.get(5)!.sizeMedian).toBeGreaterThanOrEqual(20);
    expect(stats.get(1)!.compactCount).toBeGreaterThan(0);
    for (const band of [2, 3, 4, 5]) {
      expect(stats.get(band)!.compactCount).toBe(0);
    }
    expect(stats.get(5)!.floatingMean).toBeGreaterThan(stats.get(3)!.floatingMean);
    expect(stats.get(3)!.floatingMean).toBeGreaterThan(stats.get(1)!.floatingMean);
    expect(stats.get(5)!.hiddenMean).toBeGreaterThan(stats.get(1)!.hiddenMean + 1);
    expect(stats.get(5)!.depthMean).toBeGreaterThan(stats.get(1)!.depthMean);
    expect(stats.get(5)!.targetMean).toBeLessThan(stats.get(1)!.targetMean);
    expect(medianIsAnswer / questionTotal).toBeLessThanOrEqual(0.4);
  }, 60_000);

  it("rejects a compact block above band 1 and a relabelled band", () => {
    const [question] = generateCubeCountingSet("cube-band-negative", 1);
    const relabelled: CubeCountingQuestion = {
      ...question!,
      difficulty: { ...question!.difficulty, band: 5 },
    };
    const validation = validateCubeCountingQuestion(relabelled);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "cube-count-band")?.passed)
      .toBe(false);
    expect(validation.checks.find(
      ({ id }) => id === "difficulty-components-consistent",
    )?.passed).toBe(false);
  });
});

describe("shared-figure question count (re-audit §9)", () => {
  it("carries four questions on one figure with distinct non-zero targets", () => {
    const questions = generateCubeCountingSet("four-per-figure", 3, 4);
    expect(questions).toHaveLength(4);
    expect(new Set(questions.map(({ prompt }) => prompt.figure.id)).size).toBe(1);
    expect(new Set(questions.map(({ prompt }) => prompt.targetPaintedFaces)).size).toBe(4);
    for (const question of questions) {
      expect(validateCubeCountingQuestion(question).passed).toBe(true);
      expect(question.choices[question.correctChoiceIndex]).toBeGreaterThan(0);
      expect(question.metadata.sharedFigureQuestionCount).toBe(4);
      expect(question.metadata.sharedFigureActualQuestionCount).toBe(4);
      expect(question.metadata.sharedFigureDowngradeReason).toBeNull();
    }
  });

  it("downgrades with a recorded reason when the tally lacks categories", () => {
    // Band-1 figures are too small to offer five non-zero categories.
    const questions = generateCubeCountingSet("downgrade-five", 1, 5);
    expect(questions.length).toBeLessThan(5);
    expect(questions.length).toBeGreaterThanOrEqual(3);
    expect(questions[0]!.metadata.sharedFigureQuestionCount).toBe(5);
    expect(questions[0]!.metadata.sharedFigureActualQuestionCount)
      .toBe(questions.length);
    expect(typeof questions[0]!.metadata.sharedFigureDowngradeReason).toBe("string");
    for (const question of questions) {
      expect(validateCubeCountingQuestion(question).passed).toBe(true);
    }
  }, 60_000);
});
