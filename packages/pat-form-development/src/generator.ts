import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
  type Vec2,
  type Vec3,
} from "@manipat/core";
import { buildFaceAdjacency } from "./adjacency.js";
import { createSpanningTreeNet } from "./nets.js";
import {
  buildPresentedFaces,
  facesArePlanar,
  faceInradius,
  faceOutwardNormal,
  orientPolyhedronFaces,
  patternForVertexOrder,
  patternsRecord,
  type FacePatternSpec,
  type FacePatternSpecs,
} from "./patterns.js";
import {
  createConcaveCompositePrism,
  createCube,
  createHousePrism,
  createProfilePrism,
  createSquarePyramid,
  createTrapezoidalPrism,
  createTriangularPrism,
} from "./polyhedra.js";
import {
  FORM_DISPLAY_SCALE,
  choiceVisibleFaces,
  polygonIntersectionArea,
  renderFoldedChoice,
  renderNet,
  sharedFormViewBoxes,
} from "./render.js";
import { createNetFoldSolver } from "./solver.js";
import type {
  FacePatternKind,
  FormDevelopmentChoice,
  FormDevelopmentQuestion,
  LogicalPolyhedron,
  PresentedFace,
} from "./types.js";
import { validateFormDevelopmentQuestion } from "./validator.js";

const VIEW_TURNS: readonly (0 | 1 | 2 | 3)[] = [0, 1, 2, 3];
const dimension = (value: number): number => Math.round(value * 1000) / 1000;

export type FormSolidFamily =
  | "cube"
  | "triangular-prism"
  | "square-pyramid"
  | "trapezoidal-prism"
  | "house-prism"
  | "profile-prism"
  | "concave-composite";

export type FormDistractorKind =
  | "mirror"
  | "pattern-swap"
  | "pattern-orientation"
  | "geometry-deformation";

const createChamferedProfilePrism = (random: RandomSource): LogicalPolyhedron => {
  const width = dimension(random.fork("width").float(2.5, 3.2));
  const height = dimension(random.fork("height").float(1.8, 2.5));
  const depth = dimension(random.fork("depth").float(1.6, 2.5));
  const lowerLeft = dimension(random.fork("lower-left").float(0.18, 0.34));
  const lowerRight = dimension(random.fork("lower-right").float(0.16, 0.31));
  const upperRight = dimension(random.fork("upper-right").float(0.19, 0.36));
  const upperLeft = dimension(random.fork("upper-left").float(0.16, 0.33));
  const halfW = width / 2;
  const halfH = height / 2;
  const profile: readonly Vec2[] = [
    [-halfW + lowerLeft, -halfH],
    [halfW - lowerRight, -halfH],
    [halfW, -halfH + lowerRight],
    [halfW, halfH - upperRight],
    [halfW - upperRight, halfH],
    [-halfW + upperLeft, halfH],
    [-halfW, halfH - upperLeft],
    [-halfW, -halfH + lowerLeft],
  ];
  return createProfilePrism({ id: "profile-chamfered-octagon", profile, depth });
};

const createCrownProfilePrism = (random: RandomSource): LogicalPolyhedron => {
  const width = dimension(random.fork("width").float(2.45, 3.15));
  const height = dimension(random.fork("height").float(1.8, 2.45));
  const depth = dimension(random.fork("depth").float(1.55, 2.45));
  const halfW = width / 2;
  const halfH = height / 2;
  const shoulder = dimension(random.fork("shoulder").float(0.18, 0.32));
  const peakOffset = dimension(random.fork("peak-offset").float(-0.22, 0.22)) * width;
  const peakInset = dimension(random.fork("peak-inset").float(0.22, 0.34)) * width;
  const profile: readonly Vec2[] = [
    [-halfW, -halfH],
    [halfW, -halfH],
    [halfW, halfH - shoulder],
    [peakOffset + peakInset, halfH],
    [peakOffset - peakInset, halfH],
    [-halfW, halfH - shoulder * dimension(random.fork("left-shoulder").float(0.8, 1.25))],
  ];
  return createProfilePrism({ id: "profile-asymmetric-crown", profile, depth });
};

const createClippedRoofPrism = (random: RandomSource): LogicalPolyhedron => {
  const width = dimension(random.fork("width").float(2.4, 3.1));
  const height = dimension(random.fork("height").float(1.9, 2.55));
  const depth = dimension(random.fork("depth").float(1.6, 2.5));
  const halfW = width / 2;
  const halfH = height / 2;
  const lowerClip = dimension(random.fork("lower-clip").float(0.16, 0.28));
  const peakX = dimension(random.fork("peak-x").float(-0.18, 0.16)) * width;
  const profile: readonly Vec2[] = [
    [-halfW + lowerClip, -halfH],
    [halfW - lowerClip * 0.8, -halfH],
    [halfW, -halfH + lowerClip * 0.8],
    [halfW, halfH * 0.28],
    [peakX, halfH],
    [-halfW, halfH * 0.1],
  ];
  return createProfilePrism({ id: "profile-clipped-roof", profile, depth });
};

interface FamilySolid {
  readonly family: FormSolidFamily;
  readonly polyhedron: LogicalPolyhedron;
}

const createFamilySolid = (
  family: FormSolidFamily,
  random: RandomSource,
): LogicalPolyhedron => {
  switch (family) {
    case "cube": {
      // Half of cube-family items are true cubes (all faces congruent, so
      // only the markings and adjacency can be judged); the rest are
      // near-cube boxes with distinct dimensions.
      if (random.fork("true-cube").chance(0.5)) {
        const side = dimension(random.fork("side").float(1.95, 2.35));
        return createCube({ width: side, depth: side, height: side });
      }
      return createCube({
        width: dimension(random.fork("width").float(1.85, 2.6)),
        depth: dimension(random.fork("depth").float(1.85, 2.6)),
        height: dimension(random.fork("height").float(1.85, 2.6)),
      });
    }
    case "triangular-prism":
      return createTriangularPrism({
        width: dimension(random.fork("width").float(2.2, 3.0)),
        height: dimension(random.fork("height").float(1.7, 2.4)),
        depth: dimension(random.fork("depth").float(1.8, 2.6)),
        apexOffset: dimension(random.fork("apex").float(-0.35, 0.35)),
      });
    case "square-pyramid": {
      const base = dimension(random.fork("base").float(2.2, 2.9));
      return createSquarePyramid({
        baseWidth: base,
        baseDepth: dimension(base * random.fork("base-ratio").float(0.85, 1.1)),
        height: dimension(random.fork("height").float(1.6, 2.3)),
        apexOffsetX: dimension(random.fork("apex-x").float(-0.3, 0.3)),
        apexOffsetY: dimension(random.fork("apex-y").float(-0.3, 0.3)),
      });
    }
    case "trapezoidal-prism": {
      const bottomWidth = dimension(random.fork("bottom-width").float(2.4, 3.2));
      const topWidth = dimension(random.fork("top-width").float(1.15, bottomWidth - 0.55));
      return createTrapezoidalPrism({
        bottomWidth,
        topWidth,
        height: dimension(random.fork("height").float(1.45, 2.35)),
        depth: dimension(random.fork("depth").float(1.55, 2.55)),
      });
    }
    case "house-prism":
      return createHousePrism({
        width: dimension(random.fork("width").float(2, 2.9)),
        depth: dimension(random.fork("depth").float(1.55, 2.55)),
        wallHeight: dimension(random.fork("wall-height").float(0.95, 1.65)),
        roofHeight: dimension(random.fork("roof-height").float(0.7, 1.35)),
      });
    case "profile-prism":
      return random.fork("profile-choice").pick([
        createCrownProfilePrism,
        createChamferedProfilePrism,
        createClippedRoofPrism,
      ] as const)(random.fork("profile"));
    case "concave-composite":
      return createConcaveCompositePrism({
        width: dimension(random.fork("width").float(2.6, 3.3)),
        height: dimension(random.fork("height").float(2.0, 2.7)),
        depth: dimension(random.fork("depth").float(1.7, 2.5)),
        stepFractionX: dimension(random.fork("step-x").float(0.35, 0.65)),
        stepFractionZ: dimension(random.fork("step-z").float(0.35, 0.65)),
        variant: random.fork("variant").pick(["l-step", "top-notch"] as const),
      });
    default:
      return family satisfies never;
  }
};

/**
 * Family production weights per band. Every family — cube, triangular
 * prism, pyramid, and concave composite included — has a real production
 * path; harder bands shift toward profile/concave solids and marking
 * distractors rather than only shrinking deformation size.
 */
const FAMILY_WEIGHTS: Readonly<Record<
  1 | 2 | 3 | 4 | 5,
  readonly (readonly [FormSolidFamily, number])[]
>> = {
  1: [["cube", 0.3], ["triangular-prism", 0.25], ["square-pyramid", 0.2], ["trapezoidal-prism", 0.25]],
  2: [["cube", 0.2], ["triangular-prism", 0.15], ["square-pyramid", 0.15], ["trapezoidal-prism", 0.2], ["house-prism", 0.15], ["concave-composite", 0.15]],
  3: [["cube", 0.15], ["triangular-prism", 0.1], ["square-pyramid", 0.1], ["trapezoidal-prism", 0.15], ["house-prism", 0.15], ["profile-prism", 0.2], ["concave-composite", 0.15]],
  4: [["cube", 0.1], ["triangular-prism", 0.05], ["square-pyramid", 0.1], ["trapezoidal-prism", 0.1], ["house-prism", 0.15], ["profile-prism", 0.3], ["concave-composite", 0.2]],
  5: [["cube", 0.1], ["square-pyramid", 0.05], ["house-prism", 0.1], ["profile-prism", 0.45], ["concave-composite", 0.3]],
};

const createQuestionSolid = (
  random: RandomSource,
  difficulty: 1 | 2 | 3 | 4 | 5,
): FamilySolid => {
  const weights = FAMILY_WEIGHTS[difficulty];
  const roll = random.fork("family").next();
  let cumulative = 0;
  let family = weights[weights.length - 1]![0];
  for (const [candidate, weight] of weights) {
    cumulative += weight;
    if (roll < cumulative) {
      family = candidate;
      break;
    }
  }
  return { family, polyhedron: createFamilySolid(family, random.fork(family)) };
};

/**
 * Pattern assignment. Markings go on faces that can actually be seen in a
 * folded choice (not downward-facing, not slivers), at least two of them
 * directional so the arrangement has a chirality the mirror distractor
 * can break, and some view of the correct solid shows at least two
 * marked faces so the item is judgeable from the drawing.
 */
const DIRECTIONAL_KINDS: readonly FacePatternKind[] = [
  "half-shaded",
  "diagonal-shaded",
  "stripes",
  "dot",
  "label",
];
const ALL_KINDS: readonly FacePatternKind[] = ["shaded", ...DIRECTIONAL_KINDS];
const LABEL_GLYPHS = ["2", "3", "5", "7", "R", "F", "P", "L"] as const;

const eligiblePatternFaces = (polyhedron: LogicalPolyhedron): readonly string[] => {
  const oriented = orientPolyhedronFaces(polyhedron);
  return oriented.flatMap(({ faceId, vertexIds }) => {
    const normal = faceOutwardNormal(polyhedron.vertices, vertexIds);
    if (normal[2] < -0.35) return [];
    if (faceInradius(polyhedron.vertices, vertexIds) < 0.26) return [];
    return [faceId];
  });
};

const patternedVisibleCount = (
  polyhedron: LogicalPolyhedron,
  presentedFaces: readonly PresentedFace[],
  chirality: "original" | "mirrored",
  viewQuarterTurns: 0 | 1 | 2 | 3,
): number =>
  choiceVisibleFaces(polyhedron, {
    polyhedronId: polyhedron.id,
    vertices: polyhedron.vertices,
    presentedFaces,
    patterns: patternsRecord(presentedFaces),
    chirality,
    fingerprint: "",
    viewQuarterTurns,
  }).filter(({ pattern }) => pattern !== undefined).length;

const assignPatterns = (
  polyhedron: LogicalPolyhedron,
  random: RandomSource,
  difficulty: 1 | 2 | 3 | 4 | 5,
): FacePatternSpecs => {
  const eligible = eligiblePatternFaces(polyhedron);
  const targetCount = Math.min(
    eligible.length,
    ({ 1: 2, 2: 2, 3: 3, 4: 3, 5: 4 } as const)[difficulty]
      + (difficulty >= 2 && difficulty <= 4 && random.fork("extra").chance(0.5) ? 1 : 0),
  );
  let best: { specs: FacePatternSpecs; visible: number } | null = null;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const attemptRandom = random.fork(`attempt-${attempt}`);
    const faceIds = attemptRandom.fork("faces").shuffle(eligible).slice(0, targetCount);
    const directional = attemptRandom.fork("directional").shuffle(DIRECTIONAL_KINDS);
    const kinds: FacePatternKind[] = faceIds.map((_, index) => {
      if (index < 2) return directional[index % directional.length]!;
      return attemptRandom.fork(`kind-${index}`).pick(ALL_KINDS);
    });
    // At most one label glyph per question keeps it a unique landmark.
    let labelSeen = false;
    const specs: Record<string, FacePatternSpec> = {};
    faceIds.forEach((faceId, index) => {
      let kind = kinds[index]!;
      if (kind === "label" && labelSeen) kind = "dot";
      if (kind === "label"
        && attemptRandom.fork(`label-keep-${index}`).chance(0.45)) {
        kind = attemptRandom.fork(`label-swap-${index}`).pick(["dot", "stripes"] as const);
      }
      if (kind === "label") labelSeen = true;
      const face = polyhedron.faces.find(({ id }) => id === faceId)!;
      const specRandom = attemptRandom.fork(`spec-${faceId}`);
      if (kind === "shaded") {
        specs[faceId] = { kind };
      } else if (kind === "half-shaded") {
        const edgeIndex = specRandom.fork("edge").int(0, face.vertexIds.length - 1);
        specs[faceId] = {
          kind,
          anchorEdgeVertexIds: [
            face.vertexIds[edgeIndex]!,
            face.vertexIds[(edgeIndex + 1) % face.vertexIds.length]!,
          ],
        };
      } else {
        specs[faceId] = {
          kind,
          anchorVertexId: specRandom.fork("vertex").pick(face.vertexIds),
          ...(kind === "label"
            ? { label: specRandom.fork("glyph").pick(LABEL_GLYPHS) }
            : {}),
        };
      }
    });
    const presentedFaces = buildPresentedFaces(polyhedron, specs);
    const visible = Math.max(...VIEW_TURNS.map((turn) =>
      patternedVisibleCount(polyhedron, presentedFaces, "original", turn)));
    if (visible >= 2) return specs;
    if (best === null || visible > best.visible) best = { specs, visible };
  }
  return best!.specs;
};

const centerOf = (vertices: readonly Vec3[]): Vec3 => [
  vertices.reduce((sum, [x]) => sum + x, 0) / vertices.length,
  vertices.reduce((sum, [, y]) => sum + y, 0) / vertices.length,
  vertices.reduce((sum, [, , z]) => sum + z, 0) / vertices.length,
];

const scaleAxis = (
  vertices: readonly Vec3[],
  axis: 0 | 1 | 2,
  factor: number,
): readonly Vec3[] => {
  const center = centerOf(vertices);
  return vertices.map((vertex): Vec3 => {
    const result: [number, number, number] = [vertex[0], vertex[1], vertex[2]];
    result[axis] = center[axis] + (vertex[axis] - center[axis]) * factor;
    return result;
  });
};

const taperUpper = (vertices: readonly Vec3[], amount: number): readonly Vec3[] => {
  const center = centerOf(vertices);
  const minZ = Math.min(...vertices.map(([, , z]) => z));
  const maxZ = Math.max(...vertices.map(([, , z]) => z));
  const span = Math.max(1e-9, maxZ - minZ);
  return vertices.map(([x, y, z]): Vec3 => {
    const heightRatio = (z - minZ) / span;
    const factor = 1 - amount * heightRatio;
    return [center[0] + (x - center[0]) * factor, y, z];
  });
};

const leanUpper = (vertices: readonly Vec3[], amount: number): readonly Vec3[] => {
  const minZ = Math.min(...vertices.map(([, , z]) => z));
  const maxZ = Math.max(...vertices.map(([, , z]) => z));
  const span = Math.max(1e-9, maxZ - minZ);
  const width = Math.max(...vertices.map(([x]) => x)) - Math.min(...vertices.map(([x]) => x));
  return vertices.map(([x, y, z]): Vec3 => [
    x + ((z - minZ) / span) * width * amount,
    y,
    z,
  ]);
};

const axisScaleAmount = (
  vertices: readonly Vec3[],
  axis: 0 | 1 | 2,
  baseAmount: number,
): number => {
  const spans: readonly number[] = [0, 1, 2].map((candidateAxis) => {
    const values = vertices.map((vertex) => vertex[candidateAxis] ?? 0);
    return Math.max(...values) - Math.min(...values);
  });
  const maximumSpan = Math.max(...spans, 1e-9);
  const axisSpan = Math.max(spans[axis] ?? 0, 1e-9);
  return Math.min(0.45, Math.max(baseAmount, 0.13 * maximumSpan / axisSpan));
};

/**
 * Geometry deformations. Every candidate is planarity-checked before use
 * (facesArePlanar): a deformation that would twist a face into a
 * non-planar quad is constrained out rather than drawn as an impossible
 * solid. For the current families taper/lean keep faces planar, and the
 * check proves it per candidate instead of assuming it.
 */
const deformations = (
  vertices: readonly Vec3[],
  difficulty: 1 | 2 | 3 | 4 | 5,
): readonly { readonly vertices: readonly Vec3[]; readonly mutation: string }[] => {
  const amount = ({ 1: 0.3, 2: 0.27, 3: 0.23, 4: 0.19, 5: 0.16 } as const)[difficulty];
  const heightAmount = axisScaleAmount(vertices, 2, amount);
  const widthAmount = axisScaleAmount(vertices, 0, amount);
  const depthAmount = axisScaleAmount(vertices, 1, amount);
  return [
    { vertices: scaleAxis(vertices, 2, 1 - heightAmount), mutation: "wrong-height" },
    { vertices: scaleAxis(vertices, 0, 1 - widthAmount), mutation: "wrong-width" },
    { vertices: taperUpper(vertices, amount), mutation: "wrong-taper" },
    { vertices: leanUpper(vertices, amount * 0.75), mutation: "wrong-slant" },
    { vertices: scaleAxis(vertices, 1, 1 - depthAmount), mutation: "wrong-depth" },
  ];
};

interface ChoiceCandidate {
  readonly kind: FormDistractorKind | "correct";
  readonly mutation?: string;
  readonly vertices: readonly Vec3[];
  readonly chirality: "original" | "mirrored";
  readonly specs: FacePatternSpecs;
  /** Faces whose marking differs from the correct choice (pattern kinds). */
  readonly affectedFaceIds: readonly string[];
  readonly minPatternedVisible: number;
}

const rotateSpecAnchor = (
  polyhedron: LogicalPolyhedron,
  faceId: string,
  spec: FacePatternSpec,
): FacePatternSpec | null => {
  const face = polyhedron.faces.find(({ id }) => id === faceId)!;
  if (spec.anchorVertexId !== undefined) {
    const index = face.vertexIds.indexOf(spec.anchorVertexId);
    if (index < 0) return null;
    return {
      ...spec,
      anchorVertexId: face.vertexIds[(index + 1) % face.vertexIds.length]!,
    };
  }
  if (spec.anchorEdgeVertexIds !== undefined) {
    const [a] = spec.anchorEdgeVertexIds;
    const index = face.vertexIds.indexOf(a);
    if (index < 0) return null;
    const next = (index + 1) % face.vertexIds.length;
    return {
      ...spec,
      anchorEdgeVertexIds: [
        face.vertexIds[next]!,
        face.vertexIds[(next + 1) % face.vertexIds.length]!,
      ],
    };
  }
  return null;
};

const distractorCandidates = (
  polyhedron: LogicalPolyhedron,
  specs: FacePatternSpecs,
  random: RandomSource,
  difficulty: 1 | 2 | 3 | 4 | 5,
): readonly ChoiceCandidate[] => {
  const candidates: ChoiceCandidate[] = [];
  const patternedFaceIds = Object.keys(specs);
  const adjacency = buildFaceAdjacency(polyhedron);
  const adjacentPairs = new Set(adjacency.map(({ faceA, faceB }) =>
    faceA < faceB ? `${faceA}|${faceB}` : `${faceB}|${faceA}`));
  const areAdjacent = (a: string, b: string): boolean =>
    adjacentPairs.has(a < b ? `${a}|${b}` : `${b}|${a}`);

  // Mirror / chirality: same solid and markings folded the other way.
  candidates.push({
    kind: "mirror",
    mutation: "mirrored-solid",
    vertices: polyhedron.vertices,
    chirality: "mirrored",
    specs,
    affectedFaceIds: patternedFaceIds,
    minPatternedVisible: 2,
  });

  // Pattern orientation: one directional marking rotated to the next
  // corner/edge of its face.
  for (const faceId of random.fork("orientation-faces").shuffle(patternedFaceIds)) {
    const rotated = rotateSpecAnchor(polyhedron, faceId, specs[faceId]!);
    if (rotated === null) continue;
    candidates.push({
      kind: "pattern-orientation",
      mutation: `pattern-rotated-${faceId}`,
      vertices: polyhedron.vertices,
      chirality: "original",
      specs: { ...specs, [faceId]: rotated },
      affectedFaceIds: [faceId],
      minPatternedVisible: 1,
    });
  }

  // Adjacency / relative-face errors: a marking moved or swapped onto a
  // different face, preferring non-adjacent targets so faces that are
  // opposite in the net appear adjacent (or a marked face becomes the
  // wrong neighbour). Anchors are re-expressed on the target face.
  const swapPairs: Array<readonly [string, string]> = [];
  for (const faceId of patternedFaceIds) {
    for (const other of polyhedron.faces) {
      if (other.id === faceId) continue;
      swapPairs.push([faceId, other.id] as const);
    }
  }
  const orderedPairs = random.fork("swap-pairs").shuffle(swapPairs)
    .sort(([a1, b1], [a2, b2]) =>
      Number(areAdjacent(a1, b1)) - Number(areAdjacent(a2, b2)));
  for (const [faceId, otherId] of orderedPairs.slice(0, 4)) {
    const source = specs[faceId]!;
    const target = specs[otherId];
    const otherFace = polyhedron.faces.find(({ id }) => id === otherId)!;
    const sourceFace = polyhedron.faces.find(({ id }) => id === faceId)!;
    const moveSpec = (
      spec: FacePatternSpec,
      from: typeof sourceFace,
      to: typeof otherFace,
    ): FacePatternSpec | null => {
      if (spec.anchorVertexId !== undefined) {
        const index = from.vertexIds.indexOf(spec.anchorVertexId);
        if (index < 0) return null;
        return {
          ...spec,
          anchorVertexId: to.vertexIds[index % to.vertexIds.length]!,
        };
      }
      if (spec.anchorEdgeVertexIds !== undefined) {
        const index = from.vertexIds.indexOf(spec.anchorEdgeVertexIds[0]);
        if (index < 0) return null;
        const edge = index % to.vertexIds.length;
        return {
          ...spec,
          anchorEdgeVertexIds: [
            to.vertexIds[edge]!,
            to.vertexIds[(edge + 1) % to.vertexIds.length]!,
          ],
        };
      }
      return spec;
    };
    const movedSource = moveSpec(source, sourceFace, otherFace);
    if (movedSource === null) continue;
    const nextSpecs: Record<string, FacePatternSpec> = { ...specs };
    nextSpecs[otherId] = movedSource;
    if (target === undefined) {
      delete nextSpecs[faceId];
    } else {
      const movedTarget = moveSpec(target, otherFace, sourceFace);
      if (movedTarget === null) continue;
      nextSpecs[faceId] = movedTarget;
    }
    candidates.push({
      kind: "pattern-swap",
      mutation: `pattern-adjacency-${faceId}-${otherId}`,
      vertices: polyhedron.vertices,
      chirality: "original",
      specs: nextSpecs,
      affectedFaceIds: [faceId, otherId],
      minPatternedVisible: 2,
    });
  }

  // Geometry deformations with markings carried along.
  for (const deformation of deformations(polyhedron.vertices, difficulty)) {
    candidates.push({
      kind: "geometry-deformation",
      mutation: deformation.mutation,
      vertices: deformation.vertices,
      chirality: "original",
      specs,
      affectedFaceIds: [],
      minPatternedVisible: 1,
    });
  }
  return candidates;
};

const isConvexPolygon = (polygon: readonly Vec2[]): boolean => {
  let sign = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]!;
    const b = polygon[(index + 1) % polygon.length]!;
    const c = polygon[(index + 2) % polygon.length]!;
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) <= 1e-12) continue;
    const current = Math.sign(cross);
    if (sign !== 0 && current !== sign) return false;
    sign = current;
  }
  return true;
};

/**
 * Picks a view turn for one choice: no two visible faces may overlap in
 * projection (painter order cannot resolve a concave notch facing the
 * camera, so such views are not drawn), enough marked faces are visible
 * to judge the choice, and for pattern distractors at least one affected
 * face is visible so the error is detectable from the drawing.
 */
const chooseViewTurn = (
  polyhedron: LogicalPolyhedron,
  candidate: ChoiceCandidate,
  presentedFaces: readonly PresentedFace[],
  random: RandomSource,
): 0 | 1 | 2 | 3 => {
  const scored = random.fork("turns").shuffle(VIEW_TURNS).map((turn) => {
    const visible = choiceVisibleFaces(polyhedron, {
      polyhedronId: polyhedron.id,
      vertices: candidate.vertices,
      presentedFaces,
      patterns: patternsRecord(presentedFaces),
      chirality: candidate.chirality,
      fingerprint: "",
      viewQuarterTurns: turn,
    });
    let overlap = 0;
    for (let first = 0; first < visible.length; first += 1) {
      for (let second = first + 1; second < visible.length; second += 1) {
        const a = visible[first]!.polygon;
        const b = visible[second]!.polygon;
        if (isConvexPolygon(b)) overlap += polygonIntersectionArea(a, b);
        else if (isConvexPolygon(a)) overlap += polygonIntersectionArea(b, a);
        else overlap += 1;
      }
    }
    const patternedVisible = visible
      .filter(({ pattern }) => pattern !== undefined).length;
    const affectedVisible = visible
      .some(({ faceId }) => candidate.affectedFaceIds.includes(faceId));
    return { turn, overlap, patternedVisible, affectedVisible };
  });
  const clean = scored.filter(({ overlap }) => overlap <= 1e-7);
  const pool = clean.length > 0 ? clean : scored;
  const satisfying = pool.filter(({ patternedVisible, affectedVisible }) =>
    patternedVisible >= candidate.minPatternedVisible
    && (candidate.kind !== "pattern-orientation" || affectedVisible));
  const ranked = (satisfying.length > 0 ? satisfying : pool)
    .sort((a, b) => b.patternedVisible - a.patternedVisible
      || Number(b.affectedVisible) - Number(a.affectedVisible)
      || a.overlap - b.overlap);
  return ranked[0]!.turn;
};

const KIND_PREFERENCE: Readonly<Record<
  1 | 2 | 3 | 4 | 5,
  readonly FormDistractorKind[]
>> = {
  1: ["geometry-deformation", "pattern-orientation", "pattern-swap", "mirror"],
  2: ["pattern-orientation", "geometry-deformation", "pattern-swap", "mirror"],
  3: ["pattern-swap", "pattern-orientation", "mirror", "geometry-deformation"],
  4: ["mirror", "pattern-swap", "pattern-orientation", "geometry-deformation"],
  5: ["mirror", "pattern-swap", "pattern-orientation", "geometry-deformation"],
};

export const generateFormDevelopmentQuestion = (
  seed: string,
  difficulty: 1 | 2 | 3 | 4 | 5 = 3,
): FormDevelopmentQuestion => {
  const random = createRandomSource(seed);
  const { family, polyhedron } = createQuestionSolid(random.fork("solid"), difficulty);
  const specs = assignPatterns(polyhedron, random.fork("patterns"), difficulty);
  const patternedFaceIds = polyhedron.faces
    .map(({ id }) => id)
    .filter((faceId) => specs[faceId] !== undefined);

  // Net layout sampled from face-adjacency spanning trees; markings are
  // attached in net polygon order (the stored face vertex order), the
  // same face-local anchors the choices carry in presented-cycle order.
  let sampled = createSpanningTreeNet(polyhedron, random.fork("net"), 80);
  for (let retry = 0; sampled.style !== "spanning-tree" && retry < 3; retry += 1) {
    sampled = createSpanningTreeNet(polyhedron, random.fork(`net-retry-${retry}`), 80);
  }
  if (sampled.style !== "spanning-tree") {
    throw new Error(`Could not sample a spanning-tree net for ${seed}`);
  }
  const net = {
    ...sampled.net,
    faces: sampled.net.faces.map((netFace) => {
      const spec = specs[netFace.faceId];
      if (spec === undefined) return netFace;
      const face = polyhedron.faces.find(({ id }) => id === netFace.faceId)!;
      return { ...netFace, pattern: patternForVertexOrder(spec, face.vertexIds) };
    }),
  };

  const correctCandidate: ChoiceCandidate = {
    kind: "correct",
    vertices: polyhedron.vertices,
    chirality: "original",
    specs,
    affectedFaceIds: [],
    minPatternedVisible: 2,
  };

  // Generation-side rejection under the independent fold solver: the
  // intended solid must fold from the presented net including markings,
  // and every distractor candidate must be genuinely non-foldable —
  // mirror, pattern-orientation, adjacency-swap, and deformation
  // candidates alike. A candidate the solver can still fold (for example
  // a mirror whose markings happen to be symmetric) is removed from the
  // pool instead of becoming a second correct answer.
  const foldSolver = createNetFoldSolver(net);
  const solverChoice = (candidate: ChoiceCandidate) => ({
    vertices: candidate.vertices,
    presentedFaces: buildPresentedFaces(polyhedron, candidate.specs)
      .map(({ vertexIds, pattern }) => ({ vertexIds, pattern })),
    chirality: candidate.chirality,
  });
  const intended = foldSolver.analyze(solverChoice(correctCandidate));
  if (!intended.foldable) {
    throw new Error(
      `Form development net does not fold into its solid for ${seed}: ${intended.reason}`,
    );
  }
  const pool = distractorCandidates(
    polyhedron,
    specs,
    random.fork("distractors"),
    difficulty,
  ).filter((candidate) => {
    const presentedFaces = buildPresentedFaces(polyhedron, candidate.specs);
    if (!facesArePlanar(candidate.vertices, presentedFaces)) return false;
    return !foldSolver.analyze(solverChoice(candidate)).foldable;
  });

  const partialFor = (
    candidate: ChoiceCandidate,
    viewRandom: RandomSource,
  ): Omit<FormDevelopmentChoice, "svg"> & { readonly candidate: ChoiceCandidate } => {
    const presentedFaces = buildPresentedFaces(polyhedron, candidate.specs);
    const viewQuarterTurns = chooseViewTurn(
      polyhedron,
      candidate,
      presentedFaces,
      viewRandom,
    );
    return {
      candidate,
      polyhedronId: polyhedron.id,
      vertices: candidate.vertices,
      presentedFaces,
      viewQuarterTurns,
      patterns: patternsRecord(presentedFaces),
      chirality: candidate.chirality,
      fingerprint: fingerprint64(canonicalStringify({
        polyhedronId: polyhedron.id,
        vertices: candidate.vertices,
        chirality: candidate.chirality,
        presentedFaces,
      } as unknown as JsonValue)),
      ...(candidate.mutation === undefined ? {} : { mutation: candidate.mutation }),
    };
  };

  const correctPartial = partialFor(correctCandidate, random.fork("correct-view"));
  const renderedKey = (
    partial: Omit<FormDevelopmentChoice, "svg">,
  ): string => renderFoldedChoice(polyhedron, partial, "Form development choice")
    .replace(/<title>[^<]*<\/title>/gu, "<title/>")
    .replace(/aria-label="[^"]*"/gu, "aria-label=\"\"");

  // Select three distractors: one per kind in difficulty preference
  // order first (so marking/chirality errors are represented at harder
  // bands), then fill from the remaining pool. Rendered drawings must be
  // pairwise distinct and distinct from the correct drawing.
  const preference = KIND_PREFERENCE[difficulty];
  const kindJitter = new Map<FormDistractorKind, number>(
    preference.map((kind) => [
      kind,
      preference.indexOf(kind) + random.fork(`kind-jitter-${kind}`).next() * 2.4,
    ]),
  );
  const orderedPool = [...pool].sort((a, b) =>
    (kindJitter.get(a.kind as FormDistractorKind) ?? 99)
    - (kindJitter.get(b.kind as FormDistractorKind) ?? 99));
  const selected: Array<ReturnType<typeof partialFor>> = [];
  const usedKeys = new Set([renderedKey(correctPartial)]);
  const trySelect = (candidate: ChoiceCandidate, index: number): boolean => {
    const partial = partialFor(candidate, random.fork(`distractor-view-${index}`));
    const key = renderedKey(partial);
    if (usedKeys.has(key)) return false;
    usedKeys.add(key);
    selected.push(partial);
    return true;
  };
  const usedKinds = new Set<string>();
  orderedPool.forEach((candidate, index) => {
    if (selected.length >= 3 || usedKinds.has(candidate.kind)) return;
    if (trySelect(candidate, index)) usedKinds.add(candidate.kind);
  });
  orderedPool.forEach((candidate, index) => {
    if (selected.length >= 3) return;
    if (selected.some(({ candidate: chosen }) => chosen === candidate)) return;
    trySelect(candidate, index + 100);
  });
  if (selected.length < 3) {
    throw new Error(
      `Could not create three non-foldable form-development distractors for ${seed}`,
    );
  }

  const shuffled = random.fork("choice-order").shuffle([correctPartial, ...selected]);
  const partialChoices = shuffled.map((entry) => {
    const { candidate: _omitted, ...partial } = entry;
    void _omitted;
    return partial;
  });
  const correctChoiceIndex = shuffled.findIndex(
    ({ candidate }) => candidate.kind === "correct",
  );
  const targetFingerprint = correctPartial.fingerprint;
  // One shared scale for net + choices: same-size viewBoxes, translation
  // only (audit P0-4 / §2.6).
  const viewBoxes = sharedFormViewBoxes(net, polyhedron, partialChoices);
  const choices: FormDevelopmentChoice[] = partialChoices.map((partial, index) => ({
    ...partial,
    svg: renderFoldedChoice(
      polyhedron,
      partial,
      `Form development choice ${String.fromCharCode(65 + index)}`,
      viewBoxes.choices[index],
    ),
  }));
  const netPatterns = Object.fromEntries(
    net.faces.flatMap((face) =>
      face.pattern === undefined ? [] : [[face.faceId, face.pattern] as const]),
  );
  const questionFingerprint = fingerprint64(canonicalStringify({
    net,
    family,
    vertices: polyhedron.vertices,
  } as unknown as JsonValue));
  const complexModel = family === "profile-prism" || family === "concave-composite";
  const base: FormDevelopmentQuestion = {
    id: `form-development-${questionFingerprint}`,
    engineVersion: "0.1.0",
    type: "form-development",
    seed,
    templateId: `${polyhedron.id}-pattern-v4`,
    templateVersion: 4,
    prompt: {
      polyhedron,
      net,
      svg: renderNet(net, netPatterns, viewBoxes.net),
      targetFingerprint,
    },
    choices,
    correctChoiceIndex,
    explanation: {
      type: "form-development",
      adjacency: buildFaceAdjacency(polyhedron),
      markedFaces: patternedFaceIds,
      chirality: "original",
    },
    difficulty: {
      raw: difficulty * 10 + polyhedron.faces.length * 2 + patternedFaceIds.length,
      normalized: Math.min(
        1,
        (difficulty * 10 + polyhedron.faces.length * 2 + patternedFaceIds.length) / 80,
      ),
      band: difficulty,
      components: {
        faceCount: polyhedron.faces.length,
        vertexCount: polyhedron.vertices.length,
        markedFaceCount: patternedFaceIds.length,
        patternedFaceCount: patternedFaceIds.length,
        geometryChoiceModel: 4,
      },
    },
    validation: { passed: false, checks: [] },
    fingerprints: { net: questionFingerprint, target: targetFingerprint },
    metadata: {
      polyhedronId: polyhedron.id,
      solidFamily: family,
      choiceModel: "patterned-geometry-v4",
      geometryVariation: "continuous-parameters",
      modelTier: complexModel ? "complex-v4" : "foundation-v4",
      faceCount: polyhedron.faces.length,
      patternedFaceCount: patternedFaceIds.length,
      patternKinds: patternedFaceIds.map((faceId) => specs[faceId]!.kind),
      distractorKinds: shuffled
        .filter(({ candidate }) => candidate.kind !== "correct")
        .map(({ candidate }) => candidate.kind),
      netLayoutStyle: sampled.style,
      netLayoutSignature: sampled.signature,
      variedChoiceOrientations:
        new Set(choices.map(({ viewQuarterTurns }) => viewQuarterTurns)).size > 1,
      // Shared display-scale contract: same-size viewBoxes on net and
      // choices, 1 SVG unit = 1 model unit (see render.ts).
      displayScale: FORM_DISPLAY_SCALE,
      sharedViewBoxSize: viewBoxes.size,
    },
  };
  const validation = validateFormDevelopmentQuestion(base);
  if (!validation.passed) throw new Error(`Form development validation failed for ${seed}: ${validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).join(", ")}`);
  return { ...base, validation: { passed: true, checks: validation.checks } };
};
