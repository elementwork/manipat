import { createRandomSource, type Vec2 } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  CUBE,
  SQUARE_PYRAMID,
  analyzeChoiceFoldability,
  buildPresentedFaces,
  createConcaveCompositePrism,
  createNet,
  createNetFoldSolver,
  createSpanningTreeNet,
  generateFormDevelopmentQuestion,
  netLayoutSignature,
  patternForVertexOrder,
  renderFoldedChoice,
  renderNet,
  verifyNet,
  type FacePatternSpecs,
  type LogicalPolyhedron,
  type PolyhedronNet,
  type PresentedFace,
} from "../src/index.js";

/**
 * Hand-built patterned cube oracle (eruditionprep-style shaded cube):
 * front fully shaded, top diagonal-shaded toward vertex 6, right face
 * labelled "3" with the glyph top toward vertex 6, back dotted toward
 * vertex 2, left half-shaded toward its top edge. The legacy cross net's
 * polygon orders match the cube face vertex orders, so specs convert to
 * net anchors directly.
 */
const CUBE_SPECS: FacePatternSpecs = {
  front: { kind: "shaded" },
  top: { kind: "diagonal-shaded", anchorVertexId: 6 },
  right: { kind: "label", label: "3", anchorVertexId: 6 },
  back: { kind: "dot", anchorVertexId: 2 },
  left: { kind: "half-shaded", anchorEdgeVertexIds: [4, 7] },
};

const patternedNet = (
  polyhedron: LogicalPolyhedron,
  net: PolyhedronNet,
  specs: FacePatternSpecs,
): PolyhedronNet => ({
  ...net,
  faces: net.faces.map((netFace) => {
    const spec = specs[netFace.faceId];
    if (spec === undefined) return netFace;
    const face = polyhedron.faces.find(({ id }) => id === netFace.faceId)!;
    return { ...netFace, pattern: patternForVertexOrder(spec, face.vertexIds) };
  }),
});

const cubeNet = (): PolyhedronNet =>
  patternedNet(CUBE, createNet(CUBE, 0), CUBE_SPECS);

const choiceFor = (
  specs: FacePatternSpecs,
  chirality: "original" | "mirrored" = "original",
) => ({
  vertices: CUBE.vertices,
  presentedFaces: buildPresentedFaces(CUBE, specs),
  chirality,
});

describe("patterned form development", () => {
  it("folds a known patterned cube net with correct adjacency and opposites", () => {
    const solver = createNetFoldSolver(cubeNet());
    expect(solver.validNet).toBe(true);
    const analysis = solver.analyze(choiceFor(CUBE_SPECS));
    expect(analysis.foldable).toBe(true);
    const opposite = new Set(analysis.oppositePairs.map(([a, b]) => `${a}|${b}`));
    expect(opposite.has("front|back") || opposite.has("back|front")).toBe(true);
    expect(opposite.has("top|bottom") || opposite.has("bottom|top")).toBe(true);
    expect(opposite.has("left|right") || opposite.has("right|left")).toBe(true);
    // Every view turn of the same marked solid still folds.
    for (const viewQuarterTurns of [0, 1, 2, 3] as const) {
      expect(solver.analyze({ ...choiceFor(CUBE_SPECS), viewQuarterTurns }).foldable)
        .toBe(true);
    }
  });

  it("rejects the mirror solid and the mirrored net as chirality errors", () => {
    const solver = createNetFoldSolver(cubeNet());
    // Same markings folded the other way: geometry folds, markings do not.
    expect(solver.analyze(choiceFor(CUBE_SPECS, "mirrored")))
      .toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // A mirrored net folds only into the mirrored marked solid.
    const mirroredNet: PolyhedronNet = {
      ...cubeNet(),
      faces: cubeNet().faces.map((face) => ({
        ...face,
        polygon: face.polygon.map(([x, y]): Vec2 => [-x, y]),
      })),
    };
    const mirroredSolver = createNetFoldSolver(mirroredNet);
    expect(mirroredSolver.validNet).toBe(true);
    expect(mirroredSolver.analyze(choiceFor(CUBE_SPECS)).foldable).toBe(false);
    expect(mirroredSolver.analyze(choiceFor(CUBE_SPECS, "mirrored")).foldable)
      .toBe(true);
  });

  it("rejects pattern orientation errors in face-local coordinates", () => {
    const solver = createNetFoldSolver(cubeNet());
    // Diagonal shading rotated to the next corner.
    expect(solver.analyze(choiceFor({
      ...CUBE_SPECS,
      top: { kind: "diagonal-shaded", anchorVertexId: 7 },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // Numbered face with the glyph top pointing at the wrong corner.
    expect(solver.analyze(choiceFor({
      ...CUBE_SPECS,
      right: { kind: "label", label: "3", anchorVertexId: 5 },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // Wrong glyph entirely.
    expect(solver.analyze(choiceFor({
      ...CUBE_SPECS,
      right: { kind: "label", label: "5", anchorVertexId: 6 },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // Half-shading toward the wrong edge.
    expect(solver.analyze(choiceFor({
      ...CUBE_SPECS,
      left: { kind: "half-shaded", anchorEdgeVertexIds: [3, 0] },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
  });

  it("rejects adjacency errors: relative faces appearing adjacent", () => {
    const solver = createNetFoldSolver(cubeNet());
    // Label moved from right to its opposite face (left): the marked
    // faces' relative positions no longer match the net.
    expect(solver.analyze(choiceFor({
      front: CUBE_SPECS.front!,
      top: CUBE_SPECS.top!,
      back: CUBE_SPECS.back!,
      left: { kind: "label", label: "3", anchorVertexId: 7 },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // Diagonal shading moved from top to bottom (opposite face).
    expect(solver.analyze(choiceFor({
      front: CUBE_SPECS.front!,
      right: CUBE_SPECS.right!,
      back: CUBE_SPECS.back!,
      left: CUBE_SPECS.left!,
      bottom: { kind: "diagonal-shaded", anchorVertexId: 2 },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // Shaded and dotted faces swapped.
    expect(solver.analyze(choiceFor({
      ...CUBE_SPECS,
      front: { kind: "dot", anchorVertexId: 5 },
      back: { kind: "shaded" },
    }))).toMatchObject({ foldable: false, reason: "pattern-mismatch" });
  });

  it("requires presented markings to judge a marked net", () => {
    const solver = createNetFoldSolver(cubeNet());
    expect(solver.analyze({ vertices: CUBE.vertices, chirality: "original" }))
      .toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    // Markings drawn on the choice but absent from an unmarked net.
    const unmarked = createNetFoldSolver(createNet(CUBE, 0));
    expect(unmarked.analyze(choiceFor(CUBE_SPECS)))
      .toMatchObject({ foldable: false, reason: "pattern-mismatch" });
    expect(unmarked.analyze({ vertices: CUBE.vertices, chirality: "mirrored" })
      .foldable).toBe(true);
  });

  it("accepts the mirror when markings are orientation-free", () => {
    // Shading alone does not break the cube's symmetry, so the mirror is
    // genuinely the same marked solid rotated — the solver must not
    // invent a chirality the markings do not create.
    const specs: FacePatternSpecs = {
      front: { kind: "shaded" },
      top: { kind: "shaded" },
    };
    const solver = createNetFoldSolver(
      patternedNet(CUBE, createNet(CUBE, 0), specs),
    );
    expect(solver.analyze(choiceFor(specs)).foldable).toBe(true);
    expect(solver.analyze(choiceFor(specs, "mirrored")).foldable).toBe(true);
  });

  it("renders markings in face-local coordinates on net and choice", () => {
    const net = cubeNet();
    const netSvg = renderNet(net, {});
    // Shaded + diagonal + half regions and the dot are polygons; the
    // label is affine-transformed text whose top points at its anchor.
    expect(netSvg).toContain("<text");
    expect(netSvg).toContain(">3</text>");
    const matrix = /matrix\(([^)]+)\)/u.exec(netSvg)?.[1]
      ?.trim().split(/\s+/u).map(Number);
    expect(matrix).toHaveLength(6);
    const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
    // Glyph up vector (-c, -d) must point from the right face's centroid
    // toward its anchor vertex in the net drawing.
    const rightFace = net.faces.find(({ faceId }) => faceId === "right")!;
    const centroid: Vec2 = [
      rightFace.polygon.reduce((sum, [x]) => sum + x, 0) / rightFace.polygon.length,
      rightFace.polygon.reduce((sum, [, y]) => sum + y, 0) / rightFace.polygon.length,
    ];
    const anchor = rightFace.polygon[rightFace.pattern!.anchorVertex!]!;
    const up: Vec2 = [-c, -d];
    expect(up[0] * (anchor[0] - centroid[0]) + up[1] * (anchor[1] - centroid[1]))
      .toBeGreaterThan(0);
    expect(Math.hypot(e - centroid[0], f - centroid[1])).toBeLessThan(1e-9);
    // Positive determinant: the glyph is rotated/foreshortened, never
    // mirrored, on the printed side.
    expect(a * d - b * c).toBeGreaterThan(0);

    const presentedFaces = buildPresentedFaces(CUBE, CUBE_SPECS);
    const choiceSvg = renderFoldedChoice(CUBE, {
      polyhedronId: "cube",
      vertices: CUBE.vertices,
      presentedFaces,
      patterns: {},
      chirality: "original",
      fingerprint: "",
      viewQuarterTurns: 0,
    }, "Form development choice A");
    expect(choiceSvg).toContain("data-face-id=");
    const choiceMatrix = /matrix\(([^)]+)\)/u.exec(choiceSvg)?.[1]
      ?.trim().split(/\s+/u).map(Number);
    if (choiceMatrix !== undefined) {
      const [ca, cb, cc, cd] = choiceMatrix as [number, number, number, number];
      expect(ca * cd - cb * cc).toBeGreaterThan(0);
    }
    // Pattern polygons are drawn inside their faces (more polygons than
    // the three visible face outlines alone).
    expect(choiceSvg.match(/<polygon/gu)?.length ?? 0).toBeGreaterThan(6);
  });

  it("samples diverse spanning-tree net layouts that verify and fold", () => {
    const signatures = new Set<string>();
    for (let index = 0; index < 40; index += 1) {
      const sampled = createSpanningTreeNet(
        CUBE,
        createRandomSource(`cube-net-${index}`),
      );
      expect(sampled.style).toBe("spanning-tree");
      expect(sampled.signature).toBe(netLayoutSignature(sampled.net));
      expect(verifyNet(CUBE, sampled.net).valid).toBe(true);
      const net = patternedNet(CUBE, sampled.net, CUBE_SPECS);
      expect(analyzeChoiceFoldability(net, choiceFor(CUBE_SPECS)).foldable).toBe(true);
      expect(analyzeChoiceFoldability(net, choiceFor(CUBE_SPECS, "mirrored")).foldable)
        .toBe(false);
      signatures.add(sampled.signature);
    }
    expect(signatures.size).toBeGreaterThanOrEqual(8);
  });

  it("produces patterned pyramid and concave-composite solids", () => {
    // Pyramid: sampled net + markings fold; mirror rejected.
    const pyramidSpecs: FacePatternSpecs = {
      "side-front": { kind: "diagonal-shaded", anchorVertexId: 4 },
      "side-right": { kind: "label", label: "7", anchorVertexId: 4 },
      "side-back": { kind: "stripes", anchorVertexId: 4 },
    };
    const pyramidNet = patternedNet(
      SQUARE_PYRAMID,
      createSpanningTreeNet(SQUARE_PYRAMID, createRandomSource("pyramid-net")).net,
      pyramidSpecs,
    );
    expect(verifyNet(SQUARE_PYRAMID, pyramidNet).valid).toBe(true);
    expect(analyzeChoiceFoldability(pyramidNet, {
      vertices: SQUARE_PYRAMID.vertices,
      presentedFaces: buildPresentedFaces(SQUARE_PYRAMID, pyramidSpecs),
      chirality: "original",
    }).foldable).toBe(true);
    expect(analyzeChoiceFoldability(pyramidNet, {
      vertices: SQUARE_PYRAMID.vertices,
      presentedFaces: buildPresentedFaces(SQUARE_PYRAMID, pyramidSpecs),
      chirality: "mirrored",
    }).foldable).toBe(false);

    // Concave composite: reflex profile, sampled net, patterned fold.
    const concave = createConcaveCompositePrism({
      width: 3,
      height: 2.4,
      depth: 2,
      stepFractionX: 0.5,
      stepFractionZ: 0.5,
      variant: "l-step",
    });
    const concaveSpecs: FacePatternSpecs = {
      "end-front": { kind: "diagonal-shaded", anchorVertexId: 2 },
      "side-1": { kind: "label", label: "R", anchorVertexId: 8 },
      "side-2": { kind: "stripes", anchorVertexId: 9 },
    };
    const concaveNet = patternedNet(
      concave,
      createSpanningTreeNet(concave, createRandomSource("concave-net")).net,
      concaveSpecs,
    );
    expect(verifyNet(concave, concaveNet).valid).toBe(true);
    const presentedFaces: readonly PresentedFace[] =
      buildPresentedFaces(concave, concaveSpecs);
    expect(analyzeChoiceFoldability(concaveNet, {
      vertices: concave.vertices,
      presentedFaces,
      chirality: "original",
    }).foldable).toBe(true);
    expect(analyzeChoiceFoldability(concaveNet, {
      vertices: concave.vertices,
      presentedFaces,
      chirality: "mirrored",
    }).foldable).toBe(false);
  });

  it("rejects nets whose faces overlap with aligned boundaries", () => {
    // Regression: edge-crossing/centre overlap tests missed overlaps
    // whose boundaries align (common in prism nets), letting visibly
    // overlapping concave-composite nets through.
    const net = createNet(CUBE, 0);
    const front = net.faces.find(({ faceId }) => faceId === "front")!;
    const overlapping: PolyhedronNet = {
      ...net,
      faces: net.faces.map((face) => face.faceId === "left"
        ? { ...face, polygon: front.polygon }
        : face),
    };
    const verification = verifyNet(CUBE, overlapping);
    expect(verification.valid).toBe(false);
    expect(verification.errors.some((error) => error.includes("overlap"))).toBe(true);
  });

  it("exposes statistics metadata for coordinator sampling", () => {
    for (let index = 0; index < 24; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generateFormDevelopmentQuestion(`stats-${index}`, band);
      expect(typeof question.metadata.solidFamily).toBe("string");
      expect(question.metadata.patternedFaceCount).toBeGreaterThanOrEqual(2);
      expect(question.metadata.distractorKinds).toHaveLength(3);
      expect(typeof question.metadata.netLayoutSignature).toBe("string");
      expect(question.metadata.netLayoutSignature)
        .toBe(netLayoutSignature(question.prompt.net));
    }
  });
});
