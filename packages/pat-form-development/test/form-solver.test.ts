import type { Vec2, Vec3 } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  CUBE,
  SQUARE_PYRAMID,
  TRAPEZOIDAL_PRISM,
  TRIANGULAR_PRISM,
  analyzeChoiceFoldability,
  createNet,
  createNetFoldSolver,
  createProfilePrism,
  generateFormDevelopmentQuestion,
  solveFormDevelopmentQuestion,
  validateFormDevelopmentQuestion,
  verifyNet,
} from "../src/index.js";
import type { PolyhedronNet } from "../src/index.js";

// Asymmetric profile: every profile edge has a distinct length. A right
// prism is nevertheless achiral (flipping it end-for-end mirrors the
// profile), so its mirror image genuinely folds from the unmarked net;
// chirality is locked separately with an irregular tetrahedron below.
const ASYMMETRIC_PRISM = createProfilePrism({
  id: "profile-oracle-asymmetric",
  profile: [
    [-1.4, -1],
    [1.1, -1],
    [1.4, -0.6],
    [1.4, 0.3],
    [0.2, 1.1],
    [-1.4, 0.1],
  ],
  depth: 1.7,
});

// Reflex profile vertex: the folded solid is concave at one edge.
const CONCAVE_PRISM = createProfilePrism({
  id: "profile-oracle-concave",
  profile: [
    [-1.5, -1],
    [1.5, -1],
    [1.5, 0.85],
    [1.65, 1.1],
    [-0.4, 1.1],
    [-1.5, 0.8],
  ],
  depth: 1.6,
});

// Collinear consecutive profile edges: two side faces are coplanar in the
// solid and share a full crease segment in a fan net.
const COLLINEAR_PRISM = createProfilePrism({
  id: "profile-oracle-collinear",
  profile: [
    [-1.5, -1],
    [1.5, -1],
    [1.5, 0.85],
    [1.5, 1.1],
    [-0.4, 1.1],
    [-1.5, 0.8],
  ],
  depth: 1.6,
});

const mirrorVertices = (vertices: readonly Vec3[]): readonly Vec3[] =>
  vertices.map(([x, y, z]): Vec3 => [-x, y, z]);

const mirrorNet = (net: PolyhedronNet): PolyhedronNet => ({
  ...net,
  faces: net.faces.map((face) => ({
    ...face,
    polygon: face.polygon.map(([x, y]): Vec2 => [-x, y]),
  })),
});

const rotateTranslate = (vertices: readonly Vec3[]): readonly Vec3[] => {
  // Rodrigues rotation about (1, 2, 3) by 0.7 rad, then a translation.
  const axisLength = Math.hypot(1, 2, 3);
  const [ax, ay, az] = [1 / axisLength, 2 / axisLength, 3 / axisLength];
  const cosine = Math.cos(0.7);
  const sine = Math.sin(0.7);
  return vertices.map(([x, y, z]): Vec3 => {
    const dot = ax * x + ay * y + az * z;
    return [
      x * cosine + (ay * z - az * y) * sine + ax * dot * (1 - cosine) + 3.25,
      y * cosine + (az * x - ax * z) * sine + ay * dot * (1 - cosine) - 1.5,
      z * cosine + (ax * y - ay * x) * sine + az * dot * (1 - cosine) + 0.75,
    ];
  });
};

// Irregular tetrahedron: all four faces are distinct scalene triangles, so
// the solid is chiral and its mirror image cannot be rotated onto it.
const TETRA_VERTICES: readonly Vec3[] = [
  [0, 0, 0],
  [2.3, 0, 0],
  [0.4, 1.9, 0],
  [0.7, 0.5, 1.6],
];

const distance3 = (a: Vec3, b: Vec3): number =>
  Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/** Apex in the net plane at given distances from an edge, opposite `away`. */
const netApex = (
  edgeStart: Vec2,
  edgeEnd: Vec2,
  distanceStart: number,
  distanceEnd: number,
  away: Vec2,
): Vec2 => {
  const edge: Vec2 = [edgeEnd[0] - edgeStart[0], edgeEnd[1] - edgeStart[1]];
  const edgeLength = Math.hypot(...edge);
  const along = (distanceStart ** 2 - distanceEnd ** 2 + edgeLength ** 2)
    / (2 * edgeLength);
  const height = Math.sqrt(Math.max(0, distanceStart ** 2 - along ** 2));
  const unit: Vec2 = [edge[0] / edgeLength, edge[1] / edgeLength];
  const base: Vec2 = [
    edgeStart[0] + unit[0] * along,
    edgeStart[1] + unit[1] * along,
  ];
  const perpendicular: Vec2 = [-unit[1], unit[0]];
  const candidate: Vec2 = [
    base[0] + perpendicular[0] * height,
    base[1] + perpendicular[1] * height,
  ];
  const side = (point: Vec2): number =>
    edge[0] * (point[1] - edgeStart[1]) - edge[1] * (point[0] - edgeStart[0]);
  return side(candidate) * side(away) < 0
    ? candidate
    : [base[0] - perpendicular[0] * height, base[1] - perpendicular[1] * height];
};

/**
 * Net of the tetrahedron with face ABC in the middle. Net coordinates are
 * screen coordinates (y down); ABC is placed as seen from its exterior
 * side (the side away from D), and each other face is attached outward
 * across its shared edge at true size.
 */
const tetraNet = (): PolyhedronNet => {
  const [a, b, c, d] = TETRA_VERTICES as [Vec3, Vec3, Vec3, Vec3];
  const netA: Vec2 = [0, 0];
  const netB: Vec2 = [distance3(a, b), 0];
  const netC = netApex(netA, netB, distance3(a, c), distance3(b, c), [0, -1]);
  const netDab = netApex(netA, netB, distance3(a, d), distance3(b, d), netC);
  const netDac = netApex(netA, netC, distance3(a, d), distance3(c, d), netB);
  const netDbc = netApex(netB, netC, distance3(b, d), distance3(c, d), netA);
  return {
    polyhedronId: "profile-oracle-tetrahedron",
    faces: [
      { faceId: "abc", polygon: [netA, netB, netC] },
      { faceId: "abd", polygon: [netA, netB, netDab] },
      { faceId: "acd", polygon: [netA, netC, netDac] },
      { faceId: "bcd", polygon: [netB, netC, netDbc] },
    ],
    connections: [
      { faceA: "abc", faceB: "abd" },
      { faceA: "abc", faceB: "acd" },
      { faceA: "abc", faceB: "bcd" },
    ],
  };
};

describe("form fold-reconstruction solver", () => {
  it("locks chirality with a chiral tetrahedron oracle", () => {
    const net = tetraNet();
    const solver = createNetFoldSolver(net);
    expect(solver.validNet).toBe(true);
    // Folded into the screen, printed side out: the tetrahedron folds.
    const analysis = solver.analyze({
      vertices: TETRA_VERTICES,
      chirality: "original",
    });
    expect(analysis.foldable).toBe(true);
    expect(analysis.adjacentPairs).toHaveLength(6);
    expect(analysis.nonadjacentPairs).toEqual([]);
    // The mirror solid (folded out of the screen) must not be accepted,
    // however it is presented.
    expect(solver.analyze({
      vertices: mirrorVertices(TETRA_VERTICES),
      chirality: "original",
    }).foldable).toBe(false);
    expect(solver.analyze({
      vertices: TETRA_VERTICES,
      chirality: "mirrored",
    }).foldable).toBe(false);
    // A mirrored net is not equivalent: it folds into the mirror solid
    // only, never into the original.
    const mirrored = createNetFoldSolver(mirrorNet(net));
    expect(mirrored.validNet).toBe(true);
    expect(mirrored.analyze({
      vertices: TETRA_VERTICES,
      chirality: "original",
    }).foldable).toBe(false);
    expect(mirrored.analyze({
      vertices: mirrorVertices(TETRA_VERTICES),
      chirality: "original",
    }).foldable).toBe(true);
    // Rigid motion preserves foldability.
    expect(solver.analyze({
      vertices: rotateTranslate(TETRA_VERTICES),
      chirality: "original",
    }).foldable).toBe(true);
  });

  it("locks the fold convention with an asymmetric oracle", () => {
    for (const variant of [0, 1, 2]) {
      const net = createNet(ASYMMETRIC_PRISM, variant);
      const solver = createNetFoldSolver(net);
      expect(solver.validNet).toBe(true);
      // Printed side out, folded into the screen: the solid itself folds.
      expect(solver.analyze({
        vertices: ASYMMETRIC_PRISM.vertices,
        chirality: "original",
      }).foldable).toBe(true);
      // Achiral boundary: the mirror of a right prism is the same solid
      // flipped end-for-end, so it folds from the unmarked net either way.
      expect(solver.analyze({
        vertices: mirrorVertices(ASYMMETRIC_PRISM.vertices),
        chirality: "original",
      }).foldable).toBe(true);
      expect(solver.analyze({
        vertices: ASYMMETRIC_PRISM.vertices,
        chirality: "mirrored",
      }).foldable).toBe(true);
      const mirrored = createNetFoldSolver(mirrorNet(net));
      expect(mirrored.analyze({
        vertices: ASYMMETRIC_PRISM.vertices,
        chirality: "original",
      }).foldable).toBe(true);
      // Rigid motion and view turns preserve foldability; scaling does not.
      expect(solver.analyze({
        vertices: rotateTranslate(ASYMMETRIC_PRISM.vertices),
        chirality: "original",
      }).foldable).toBe(true);
      for (const viewQuarterTurns of [0, 1, 2, 3] as const) {
        expect(solver.analyze({
          vertices: ASYMMETRIC_PRISM.vertices,
          chirality: "original",
          viewQuarterTurns,
        }).foldable).toBe(true);
      }
      expect(solver.analyze({
        vertices: ASYMMETRIC_PRISM.vertices.map(
          ([x, y, z]): Vec3 => [x * 1.05, y * 1.05, z * 1.05],
        ),
        chirality: "original",
      }).foldable).toBe(false);
    }
  });

  it("reconstructs folded adjacency, opposite faces, and normals", () => {
    const net = createNet(ASYMMETRIC_PRISM, 0);
    const analysis = analyzeChoiceFoldability(net, {
      vertices: ASYMMETRIC_PRISM.vertices,
      chirality: "original",
    });
    expect(analysis.foldable).toBe(true);
    expect(analysis.correspondence).toHaveLength(ASYMMETRIC_PRISM.faces.length);
    for (const { outwardNormal } of analysis.correspondence) {
      expect(Math.hypot(...outwardNormal)).toBeCloseTo(1, 9);
    }
    // Prism ends are opposite and nonadjacent; every side face is adjacent
    // to both ends and to its two cyclic neighbours.
    expect(analysis.oppositePairs).toContainEqual(["end-front", "end-back"]);
    expect(analysis.nonadjacentPairs).toContainEqual(["end-front", "end-back"]);
    const adjacent = new Set(analysis.adjacentPairs.map(([a, b]) => `${a}|${b}`));
    for (let side = 0; side < 6; side += 1) {
      expect(adjacent.has(`end-front|side-${side}`)
        || adjacent.has(`side-${side}|end-front`)).toBe(true);
      const next = (side + 1) % 6;
      expect(adjacent.has(`side-${side}|side-${next}`)
        || adjacent.has(`side-${next}|side-${side}`)).toBe(true);
    }
    expect(analysis.adjacentPairs).toHaveLength(18);
  });

  it("folds concave and coplanar-neighbour solids", () => {
    for (const prism of [CONCAVE_PRISM, COLLINEAR_PRISM]) {
      for (const variant of [0, 1, 2]) {
        const net = createNet(prism, variant);
        expect(verifyNet(prism, net).valid, `${prism.id}:${variant}`).toBe(true);
        expect(analyzeChoiceFoldability(net, {
          vertices: prism.vertices,
          chirality: "original",
        }).foldable, `${prism.id}:${variant}`).toBe(true);
        // Right prisms are achiral: the mirror folds too (see above).
        expect(analyzeChoiceFoldability(net, {
          vertices: mirrorVertices(prism.vertices),
          chirality: "original",
        }).foldable, `${prism.id}:${variant} mirror`).toBe(true);
      }
    }
  });

  it("accepts the mirror of an achiral unmarked solid", () => {
    // Boundary of the unmarked decision: a cube / symmetric trapezoid
    // prism mirror is the same solid rotated, so it genuinely folds.
    for (const solid of [CUBE, TRAPEZOIDAL_PRISM]) {
      const net = createNet(solid, 0);
      expect(analyzeChoiceFoldability(net, {
        vertices: mirrorVertices(solid.vertices),
        chirality: "original",
      }).foldable).toBe(true);
    }
  });

  it("folds the static legacy solids from true-dimension nets", () => {
    for (const solid of [CUBE, TRIANGULAR_PRISM, SQUARE_PYRAMID]) {
      const net = createNet(solid, 0);
      expect(verifyNet(solid, net)).toEqual({ valid: true, errors: [] });
      expect(analyzeChoiceFoldability(net, {
        vertices: solid.vertices,
        chirality: "original",
      }).foldable).toBe(true);
      expect(analyzeChoiceFoldability(net, {
        vertices: solid.vertices.map(([x, y, z]): Vec3 => [x, y, z * 1.2]),
        chirality: "original",
      }).foldable).toBe(false);
    }
  });

  it("rejects malformed nets and choices without presented geometry", () => {
    const net = createNet(ASYMMETRIC_PRISM, 0);
    const shifted: PolyhedronNet = {
      ...net,
      faces: net.faces.map((face, index) => index === 0
        ? { ...face, polygon: face.polygon.map(([x, y]): Vec2 => [x + 0.01, y]) }
        : face),
    };
    expect(createNetFoldSolver(shifted).validNet).toBe(false);
    expect(analyzeChoiceFoldability(shifted, {
      vertices: ASYMMETRIC_PRISM.vertices,
      chirality: "original",
    })).toMatchObject({ foldable: false, reason: "malformed-net" });
    expect(analyzeChoiceFoldability(net, { chirality: "original" }))
      .toMatchObject({ foldable: false, reason: "malformed-choice" });
    expect(analyzeChoiceFoldability(net, {
      vertices: ASYMMETRIC_PRISM.vertices.slice(1),
      chirality: "original",
    })).toMatchObject({ foldable: false, reason: "vertex-count-mismatch" });
  });

  it("verifyNet checks true face dimensions", () => {
    const net = createNet(ASYMMETRIC_PRISM, 0);
    const scaled: PolyhedronNet = {
      ...net,
      faces: net.faces.map((face, index) => {
        if (index !== 0) return face;
        const center: Vec2 = [
          face.polygon.reduce((sum, [x]) => sum + x, 0) / face.polygon.length,
          face.polygon.reduce((sum, [, y]) => sum + y, 0) / face.polygon.length,
        ];
        return {
          ...face,
          polygon: face.polygon.map(([x, y]): Vec2 => [
            center[0] + (x - center[0]) * 1.1,
            center[1] + (y - center[1]) * 1.1,
          ]),
        };
      }),
    };
    const verification = verifyNet(ASYMMETRIC_PRISM, scaled);
    expect(verification.valid).toBe(false);
    expect(verification.errors.some((error) => error.includes("dimensions"))).toBe(true);
  });

  it("does not depend on stored answer or internal-model fields", () => {
    const question = generateFormDevelopmentQuestion("solver-independence", 4);
    const scrambled = {
      ...question,
      correctChoiceIndex: (question.correctChoiceIndex + 1) % 4,
      prompt: {
        ...question.prompt,
        polyhedron: CUBE,
        targetFingerprint: "scrambled",
      },
      choices: question.choices.map((choice) => ({
        ...choice,
        fingerprint: "scrambled",
        mutation: "scrambled",
      })),
    };
    expect(solveFormDevelopmentQuestion(scrambled))
      .toEqual([question.correctChoiceIndex]);
  });

  it("validator fails multi-solution and no-solution questions", () => {
    const question = generateFormDevelopmentQuestion("solver-negative", 3);
    const correct = question.choices[question.correctChoiceIndex]!;
    const otherIndex = (question.correctChoiceIndex + 1) % 4;

    const duplicated = {
      ...question,
      choices: question.choices.map((choice, index) => index === otherIndex
        ? {
          ...correct,
          fingerprint: "duplicate-geometry",
          svg: correct.svg.replace(
            /choice [A-D]/gu,
            `choice ${String.fromCharCode(65 + otherIndex)}`,
          ),
        }
        : choice),
    };
    expect(solveFormDevelopmentQuestion(duplicated)).toHaveLength(2);
    const duplicatedValidation = validateFormDevelopmentQuestion(duplicated);
    expect(duplicatedValidation.passed).toBe(false);
    expect(duplicatedValidation.checks
      .find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);
    expect(duplicatedValidation.checks
      .find(({ id }) => id === "distractors-not-foldable")?.passed).toBe(false);

    const scaled = {
      ...question,
      choices: question.choices.map((choice) => ({
        ...choice,
        vertices: choice.vertices?.map(
          ([x, y, z]): Vec3 => [x * 1.2, y * 1.2, z * 1.2],
        ),
      })),
    };
    expect(solveFormDevelopmentQuestion(scaled)).toEqual([]);
    const scaledValidation = validateFormDevelopmentQuestion(scaled);
    expect(scaledValidation.passed).toBe(false);
    expect(scaledValidation.checks
      .find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);
    expect(scaledValidation.checks
      .find(({ id }) => id === "correct-index")?.passed).toBe(false);
  });

  it("validator judges marked questions and duplicate renderings", () => {
    // Batch 4 replaced the pattern-free fail-closed scope check with a
    // marking-aware solver: generated marked questions validate, and
    // rotating one directional marking on the correct choice destroys
    // the unique answer.
    const question = generateFormDevelopmentQuestion("solver-scope", 2);
    expect(question.metadata.patternedFaceCount).toBeGreaterThanOrEqual(2);
    expect(validateFormDevelopmentQuestion(question).passed).toBe(true);
    const correct = question.choices[question.correctChoiceIndex]!;
    const directional = correct.presentedFaces!.find(
      ({ pattern }) => pattern?.anchorVertex !== undefined,
    )!;
    const tamperedFaces = correct.presentedFaces!.map((face) =>
      face.faceId === directional.faceId
        ? {
          ...face,
          pattern: {
            ...face.pattern!,
            anchorVertex: (face.pattern!.anchorVertex! + 1) % face.vertexIds.length,
          },
        }
        : face);
    const marked = {
      ...question,
      choices: question.choices.map((choice, index) =>
        index === question.correctChoiceIndex
          ? { ...choice, presentedFaces: tamperedFaces }
          : choice),
    };
    expect(solveFormDevelopmentQuestion(marked)).toEqual([]);
    const markedValidation = validateFormDevelopmentQuestion(marked);
    expect(markedValidation.passed).toBe(false);
    expect(markedValidation.checks
      .find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);

    const first = question.choices[0]!;
    const duplicateRendering = {
      ...question,
      choices: question.choices.map((choice, index) => index === 1
        ? { ...choice, svg: first.svg.replace(/choice [A-D]/gu, "choice B") }
        : choice),
    };
    expect(validateFormDevelopmentQuestion(duplicateRendering).checks
      .find(({ id }) => id === "unique-rendered-choices")?.passed).toBe(false);
  });

  it("judges every generated distractor non-foldable across difficulties", () => {
    for (let difficulty = 1; difficulty <= 5; difficulty += 1) {
      for (let index = 0; index < 12; index += 1) {
        const question = generateFormDevelopmentQuestion(
          `solver-sample-${difficulty}-${index}`,
          difficulty as 1 | 2 | 3 | 4 | 5,
        );
        const solver = createNetFoldSolver(question.prompt.net);
        question.choices.forEach((choice, choiceIndex) => {
          expect(solver.analyze({
            vertices: choice.vertices,
            presentedFaces: choice.presentedFaces,
            chirality: choice.chirality,
            viewQuarterTurns: choice.viewQuarterTurns,
          }).foldable, `${question.seed} choice ${choiceIndex}`)
            .toBe(choiceIndex === question.correctChoiceIndex);
        });
      }
    }
    // Generation-heavy (60 questions + solver analysis); explicit
    // timeout like the other generator suites so parallel test load
    // cannot flake it.
  }, 60_000);
});
