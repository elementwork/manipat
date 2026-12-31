import {
  canonicalStringify,
  ENGINE_VERSION,
  QUESTION_SCHEMA_VERSION,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
  type Vec2,
  type Vec3,
  deriveDifficultyScore,
  difficultyRamp,
} from "@manipat/core";
import { buildFaceAdjacency } from "./adjacency.js";
import {
  FORM_DIFFICULTY_SPECS,
  FORM_FAMILY_COMPLEXITY,
  measureDeformationPct,
  type FormDifficultyBand,
  type FormDifficultyComponents,
  type FormDistractorKind,
  type FormSolidFamily,
} from "./difficulty.js";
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
  FormDifficultyBand,
  readonly (readonly [FormSolidFamily, number])[]
>> = {
  1: [["cube", 0.3], ["triangular-prism", 0.25], ["square-pyramid", 0.2], ["trapezoidal-prism", 0.25]],
  2: [["cube", 0.15], ["triangular-prism", 0.15], ["square-pyramid", 0.15], ["trapezoidal-prism", 0.2], ["house-prism", 0.15], ["concave-composite", 0.2]],
  3: [["cube", 0.1], ["triangular-prism", 0.1], ["square-pyramid", 0.1], ["trapezoidal-prism", 0.1], ["house-prism", 0.15], ["profile-prism", 0.25], ["concave-composite", 0.2]],
  4: [["cube", 0.1], ["triangular-prism", 0.05], ["square-pyramid", 0.1], ["trapezoidal-prism", 0.1], ["house-prism", 0.15], ["profile-prism", 0.3], ["concave-composite", 0.2]],
  5: [["cube", 0.1], ["square-pyramid", 0.05], ["house-prism", 0.1], ["profile-prism", 0.45], ["concave-composite", 0.3]],
};

const createQuestionSolid = (
  random: RandomSource,
  difficulty: FormDifficultyBand,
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
  difficulty: FormDifficultyBand,
): FacePatternSpecs => {
  const eligible = eligiblePatternFaces(polyhedron);
  const [patternedMin, patternedMax] =
    FORM_DIFFICULTY_SPECS[difficulty].patternedFaceRange;
  const targetCount = Math.min(
    eligible.length,
    patternedMin
      + (patternedMax > patternedMin && random.fork("extra").chance(0.5) ? 1 : 0),
  );
  let best: { specs: FacePatternSpecs; visible: number } | null = null;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    // Attempt 0 uses the base stream (the pre-batch-5 seed layout, so
    // net-layout diversity is preserved); retries fork fresh streams.
    const attemptRandom = attempt === 0
      ? random
      : random.fork(`attempt-${attempt}`);
    const faceIds = attemptRandom.fork("faces").shuffle(eligible).slice(0, targetCount);
    // Hard bands favour subtle directional markings (dot/stripes/label
    // orientation is a finer discrimination than a half-shaded face);
    // easy bands favour gross half/diagonal shading.
    const directionalWeights: Readonly<Record<FacePatternKind, number>> =
      difficulty >= 4
        ? { shaded: 0, "half-shaded": 1, "diagonal-shaded": 2, stripes: 3, dot: 3, label: 3 }
        : difficulty <= 2
          ? { shaded: 0, "half-shaded": 3, "diagonal-shaded": 3, stripes: 1, dot: 1, label: 1 }
          : { shaded: 0, "half-shaded": 2, "diagonal-shaded": 2, stripes: 2, dot: 2, label: 2 };
    const directional = [...DIRECTIONAL_KINDS].sort((a, b) =>
      (attemptRandom.fork(`kind-weight-${b}`).next() ** (1 / directionalWeights[b]))
      - (attemptRandom.fork(`kind-weight-${a}`).next() ** (1 / directionalWeights[a])));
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

/**
 * Geometry deformations, calibrated to the band's deformation percentage
 * (batch 5). Each candidate samples a target percentage inside the band
 * and scales its amount so the measured deformation
 * (`measureDeformationPct`: largest vertex displacement as a percentage
 * of half the largest span) hits that target — deformation transforms
 * are linear in their amount, so one rescale is exact. A candidate whose
 * amount would have to exceed its cap to reach the band (scaling a very
 * short axis) is dropped rather than presented off-band. Every candidate
 * is planarity-checked before use (facesArePlanar in the caller): a
 * deformation that would twist a face into a non-planar quad is
 * constrained out rather than drawn as an impossible solid.
 */
const deformations = (
  vertices: readonly Vec3[],
  difficulty: FormDifficultyBand,
  random: RandomSource,
): readonly {
  readonly vertices: readonly Vec3[];
  readonly mutation: string;
  readonly deformationPct: number;
}[] => {
  const [bandMin, bandMax] = FORM_DIFFICULTY_SPECS[difficulty].deformationBandPct;
  const transforms: readonly {
    readonly mutation: string;
    readonly cap: number;
    readonly apply: (amount: number) => readonly Vec3[];
  }[] = [
    { mutation: "wrong-height", cap: 0.55, apply: (amount) => scaleAxis(vertices, 2, 1 - amount) },
    { mutation: "wrong-width", cap: 0.55, apply: (amount) => scaleAxis(vertices, 0, 1 - amount) },
    { mutation: "wrong-taper", cap: 0.6, apply: (amount) => taperUpper(vertices, amount) },
    { mutation: "wrong-slant", cap: 0.45, apply: (amount) => leanUpper(vertices, amount) },
    { mutation: "wrong-depth", cap: 0.55, apply: (amount) => scaleAxis(vertices, 1, 1 - amount) },
  ];
  return transforms.flatMap(({ mutation, cap, apply }) => {
    const targetPct = random.fork(mutation).float(bandMin, bandMax);
    const probeAmount = targetPct / 100;
    const probePct = measureDeformationPct(vertices, apply(probeAmount));
    if (probePct <= 0) return [];
    const amount = probeAmount * targetPct / probePct;
    if (amount > cap) return [];
    const deformed = apply(amount);
    const deformationPct = measureDeformationPct(vertices, deformed);
    if (deformationPct < bandMin - 1e-6 || deformationPct > bandMax + 1e-6) return [];
    return [{ vertices: deformed, mutation, deformationPct }];
  });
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
  /** Measured deformation % (geometry-deformation candidates only). */
  readonly deformationPct?: number;
  /**
   * How subtle the error is (lower = subtler): pattern-kind fineness for
   * orientation errors, same-kind/adjacent-face swaps over gross moves.
   * Hard bands prefer low subtlety scores, easy bands high ones.
   */
  readonly subtlety: number;
}

const rotateSpecAnchor = (
  polyhedron: LogicalPolyhedron,
  faceId: string,
  spec: FacePatternSpec,
  steps: number,
): FacePatternSpec | null => {
  const face = polyhedron.faces.find(({ id }) => id === faceId)!;
  if (spec.anchorVertexId !== undefined) {
    const index = face.vertexIds.indexOf(spec.anchorVertexId);
    if (index < 0) return null;
    return {
      ...spec,
      anchorVertexId:
        face.vertexIds[(index + steps) % face.vertexIds.length]!,
    };
  }
  if (spec.anchorEdgeVertexIds !== undefined) {
    const [a] = spec.anchorEdgeVertexIds;
    const index = face.vertexIds.indexOf(a);
    if (index < 0) return null;
    const next = (index + steps) % face.vertexIds.length;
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
  difficulty: FormDifficultyBand,
): readonly ChoiceCandidate[] => {
  const candidates: ChoiceCandidate[] = [];
  const patternedFaceIds = Object.keys(specs);
  const adjacency = buildFaceAdjacency(polyhedron);
  const adjacentPairs = new Set(adjacency.map(({ faceA, faceB }) =>
    faceA < faceB ? `${faceA}|${faceB}` : `${faceB}|${faceA}`));
  const areAdjacent = (a: string, b: string): boolean =>
    adjacentPairs.has(a < b ? `${a}|${b}` : `${b}|${a}`);

  // Pattern-kind fineness: a rotated dot/stripes/label is a subtler
  // error than a rotated half-shaded face.
  const kindSubtlety: Readonly<Record<FacePatternKind, number>> = {
    shaded: 3,
    "half-shaded": 2,
    "diagonal-shaded": 1.5,
    stripes: 1,
    dot: 0.5,
    label: 0.5,
  };

  // Mirror / chirality: same solid and markings folded the other way.
  candidates.push({
    kind: "mirror",
    mutation: "mirrored-solid",
    vertices: polyhedron.vertices,
    chirality: "mirrored",
    specs,
    affectedFaceIds: patternedFaceIds,
    minPatternedVisible: 2,
    subtlety: 1,
  });

  // Pattern orientation: one directional marking rotated on its face.
  // Easy bands rotate by two corners (a gross direction error); hard
  // bands rotate by a single corner/edge (a subtle direction error).
  for (const faceId of random.fork("orientation-faces").shuffle(patternedFaceIds)) {
    const face = polyhedron.faces.find(({ id }) => id === faceId)!;
    // Easy bands rotate by two corners (gross); hard bands primarily by
    // one corner (subtle), with the two-corner variant also in the pool
    // so orientation-heavy plans can be filled without rejecting the
    // whole solid.
    const stepOptions = difficulty <= 2
      ? [face.vertexIds.length >= 4 ? 2 : 1]
      : face.vertexIds.length >= 4 ? [1, 2] : [1];
    for (const steps of stepOptions) {
      const rotated = rotateSpecAnchor(polyhedron, faceId, specs[faceId]!, steps);
      if (rotated === null) continue;
      candidates.push({
        kind: "pattern-orientation",
        mutation: `pattern-rotated-${faceId}-${steps}`,
        vertices: polyhedron.vertices,
        chirality: "original",
        specs: { ...specs, [faceId]: rotated },
        affectedFaceIds: [faceId],
        minPatternedVisible: 1,
        subtlety: kindSubtlety[specs[faceId]!.kind] + (steps - 1),
      });
    }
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
  // Swap subtlety: exchanging two similar markings between adjacent
  // faces is subtle; moving a marking onto an unmarked non-adjacent face
  // (opposite faces appearing adjacent) is gross. Hard bands prefer the
  // subtle end, easy bands the gross end.
  const swapSubtlety = ([faceId, otherId]: readonly [string, string]): number => {
    const source = specs[faceId]!;
    const target = specs[otherId];
    let score = areAdjacent(faceId, otherId) ? 0 : 1.5;
    if (target === undefined) score += 1.5;
    else if (target.kind === source.kind) score -= 1;
    return score + kindSubtlety[source.kind] / 4;
  };
  const orderedPairs = random.fork("swap-pairs").shuffle(swapPairs)
    .sort((a, b) => difficulty >= 4
      ? swapSubtlety(a) - swapSubtlety(b)
      : swapSubtlety(b) - swapSubtlety(a));
  for (const [faceId, otherId] of orderedPairs.slice(0, 8)) {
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
      subtlety: swapSubtlety([faceId, otherId]),
    });
  }

  // Geometry deformations with markings carried along, each calibrated
  // to a sampled percentage inside the band.
  for (const deformation of deformations(
    polyhedron.vertices,
    difficulty,
    random.fork("deformations"),
  )) {
    candidates.push({
      kind: "geometry-deformation",
      mutation: deformation.mutation,
      vertices: deformation.vertices,
      chirality: "original",
      specs,
      affectedFaceIds: [],
      // The geometry error itself is the tell; no marked face needs to
      // be visible for this choice to be judgeable.
      minPatternedVisible: 0,
      deformationPct: deformation.deformationPct,
      subtlety: deformation.deformationPct / 10,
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
 * View turns at which a choice can be drawn judgeably: no two visible
 * faces overlap in projection (painter order cannot resolve a concave
 * notch facing the camera, so such views are not drawn), enough marked
 * faces are visible to judge the choice, and for pattern-orientation
 * distractors the affected face is visible so the error is detectable
 * from the drawing. The generator samples each choice's turn uniformly
 * from its feasible set (batch 5): orientations form a random set with
 * duplicates allowed — never a fixed 0/1/2/3 permutation — and the
 * correct choice's orientation is uniformly random among its feasible
 * turns, so orientation carries no answer signal.
 */
const feasibleViewTurns = (
  polyhedron: LogicalPolyhedron,
  candidate: ChoiceCandidate,
  presentedFaces: readonly PresentedFace[],
): readonly (0 | 1 | 2 | 3)[] => VIEW_TURNS.filter((turn) => {
  const visible = choiceVisibleFaces(polyhedron, {
    polyhedronId: polyhedron.id,
    vertices: candidate.vertices,
    presentedFaces,
    patterns: patternsRecord(presentedFaces),
    chirality: candidate.chirality,
    fingerprint: "",
    viewQuarterTurns: turn,
  });
  for (let first = 0; first < visible.length; first += 1) {
    for (let second = first + 1; second < visible.length; second += 1) {
      const a = visible[first]!.polygon;
      const b = visible[second]!.polygon;
      const overlap = isConvexPolygon(b)
        ? polygonIntersectionArea(a, b)
        : isConvexPolygon(a)
          ? polygonIntersectionArea(b, a)
          : 1;
      if (overlap > 1e-7) return false;
    }
  }
  const patternedVisible = visible
    .filter(({ pattern }) => pattern !== undefined).length;
  if (patternedVisible < candidate.minPatternedVisible) return false;
  if (candidate.kind === "pattern-orientation"
    && !visible.some(({ faceId }) => candidate.affectedFaceIds.includes(faceId))) {
    return false;
  }
  return true;
});

interface SelectedChoice {
  readonly candidate: ChoiceCandidate;
  readonly partial: Omit<FormDevelopmentChoice, "svg">;
  readonly renderedKey: string;
}

const MAX_GENERATION_ATTEMPTS = 16;

export const generateFormDevelopmentQuestion = (
  seed: string,
  difficulty: FormDifficultyBand = 3,
): FormDevelopmentQuestion => {
  const spec = FORM_DIFFICULTY_SPECS[difficulty];
  const random = createRandomSource(seed);
  // The distractor-kind plan is sampled once per question from the
  // band's ladder; rejection attempts below keep the same plan, so a
  // hard-to-realize plan is retried with fresh solids instead of being
  // silently replaced by an easier one.
  const planRoll = random.fork("distractor-plan").next();
  let cumulative = 0;
  let plan = spec.distractorPlans[spec.distractorPlans.length - 1]!.kinds;
  for (const candidatePlan of spec.distractorPlans) {
    cumulative += candidatePlan.weight;
    if (planRoll < cumulative) {
      plan = candidatePlan.kinds;
      break;
    }
  }
  let lastFailure = "no attempt ran";
  for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
    // Attempt 0 uses the base stream (the pre-batch-5 seed layout, so
    // net-layout diversity is preserved); retries fork fresh streams.
    const attemptRandom = attempt === 0
      ? random
      : random.fork(`attempt-${attempt}`);
    const { family, polyhedron } = createQuestionSolid(
      attemptRandom.fork("solid"),
      difficulty,
    );
    const specs = assignPatterns(
      polyhedron,
      attemptRandom.fork("patterns"),
      difficulty,
    );
    const patternedFaceIds = polyhedron.faces
      .map(({ id }) => id)
      .filter((faceId) => specs[faceId] !== undefined);
    if (patternedFaceIds.length < spec.patternedFaceRange[0]
      || patternedFaceIds.length > spec.patternedFaceRange[1]) {
      lastFailure = `patterned face count ${patternedFaceIds.length} outside `
        + `${spec.patternedFaceRange.join("-")}`;
      continue;
    }

    // Net layout sampled from face-adjacency spanning trees; markings are
    // attached in net polygon order (the stored face vertex order), the
    // same face-local anchors the choices carry in presented-cycle order.
    let sampled = createSpanningTreeNet(polyhedron, attemptRandom.fork("net"), 80);
    for (let retry = 0; sampled.style !== "spanning-tree" && retry < 3; retry += 1) {
      sampled = createSpanningTreeNet(
        polyhedron,
        attemptRandom.fork(`net-retry-${retry}`),
        80,
      );
    }
    if (sampled.style !== "spanning-tree") {
      lastFailure = "could not sample a spanning-tree net";
      continue;
    }
    const net = {
      ...sampled.net,
      faces: sampled.net.faces.map((netFace) => {
        const faceSpec = specs[netFace.faceId];
        if (faceSpec === undefined) return netFace;
        const face = polyhedron.faces.find(({ id }) => id === netFace.faceId)!;
        return { ...netFace, pattern: patternForVertexOrder(faceSpec, face.vertexIds) };
      }),
    };

    const correctCandidate: ChoiceCandidate = {
      kind: "correct",
      vertices: polyhedron.vertices,
      chirality: "original",
      specs,
      affectedFaceIds: [],
      minPatternedVisible: 2,
      subtlety: 0,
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
      lastFailure = `net does not fold into its solid: ${intended.reason}`;
      continue;
    }
    const pool = distractorCandidates(
      polyhedron,
      specs,
      attemptRandom.fork("distractors"),
      difficulty,
    ).filter((candidate) => {
      const presentedFaces = buildPresentedFaces(polyhedron, candidate.specs);
      if (!facesArePlanar(candidate.vertices, presentedFaces)) return false;
      return !foldSolver.analyze(solverChoice(candidate)).foldable;
    });

    const partialFor = (
      candidate: ChoiceCandidate,
      viewQuarterTurns: 0 | 1 | 2 | 3,
    ): Omit<FormDevelopmentChoice, "svg"> => {
      const presentedFaces = buildPresentedFaces(polyhedron, candidate.specs);
      return {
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
    const renderedKeyCache = new Map<string, string>();
    const renderedKey = (
      candidate: ChoiceCandidate,
      partial: Omit<FormDevelopmentChoice, "svg">,
    ): string => {
      const cacheKey = `${candidate.mutation ?? candidate.kind}`
        + `|${partial.viewQuarterTurns ?? 0}`;
      const cached = renderedKeyCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const key = renderFoldedChoice(polyhedron, partial, "Form development choice")
        .replace(/<title>[^<]*<\/title>/gu, "<title/>")
        .replace(/aria-label="[^"]*"/gu, "aria-label=\"\"");
      renderedKeyCache.set(cacheKey, key);
      return key;
    };
    // Two choices are meaningfully different when their geometry differs
    // by at least the band's smallest deformation (as a separation
    // ratio) or their presented markings/chirality differ.
    const minSeparation = spec.deformationBandPct[0] / 200 * 0.85;
    const presentedKeyCache = new Map<ChoiceCandidate, string>();
    const presentedKey = (candidate: ChoiceCandidate): string => {
      const cached = presentedKeyCache.get(candidate);
      if (cached !== undefined) return cached;
      const key = canonicalStringify({
        chirality: candidate.chirality,
        presentedFaces: buildPresentedFaces(polyhedron, candidate.specs),
      } as unknown as JsonValue);
      presentedKeyCache.set(candidate, key);
      return key;
    };
    const feasibleTurnsCache = new Map<
      ChoiceCandidate,
      readonly (0 | 1 | 2 | 3)[]
    >();
    const feasibleTurnsFor = (
      candidate: ChoiceCandidate,
    ): readonly (0 | 1 | 2 | 3)[] => {
      const cached = feasibleTurnsCache.get(candidate);
      if (cached !== undefined) return cached;
      const turns = feasibleViewTurns(
        polyhedron,
        candidate,
        buildPresentedFaces(polyhedron, candidate.specs),
      );
      feasibleTurnsCache.set(candidate, turns);
      return turns;
    };
    const span = Math.max(...[0, 1, 2].map((axis) => {
      const values = polyhedron.vertices.map((vertex) => vertex[axis] ?? 0);
      return Math.max(...values) - Math.min(...values);
    }), 1e-9);
    const meaningfullyDifferent = (
      first: ChoiceCandidate,
      second: ChoiceCandidate,
    ): boolean => {
      const separation = Math.max(...first.vertices.map((vertex, index) => {
        const other = second.vertices[index]!;
        return Math.hypot(
          vertex[0] - other[0],
          vertex[1] - other[1],
          vertex[2] - other[2],
        ) / span;
      }));
      return separation >= minSeparation
        || presentedKey(first) !== presentedKey(second);
    };

    // Correct choice: orientation sampled uniformly from its feasible
    // turns. No feasible turn means this solid/marking assignment cannot
    // be drawn judgeably — rejection-sample a fresh one.
    const correctPresented = buildPresentedFaces(polyhedron, specs);
    const correctTurns = feasibleViewTurns(
      polyhedron,
      correctCandidate,
      correctPresented,
    );
    if (correctTurns.length === 0) {
      lastFailure = "correct choice has no judgeable view turn";
      continue;
    }
    const correctPartial = partialFor(
      correctCandidate,
      attemptRandom.fork("correct-view").pick(correctTurns),
    );
    const correctSelected: SelectedChoice = {
      candidate: correctCandidate,
      partial: correctPartial,
      renderedKey: renderedKey(correctCandidate, correctPartial),
    };

    // Fill the plan's three kind slots by backtracking. Within a kind,
    // hard bands prefer subtle candidates, easy bands gross ones;
    // candidates must be pairwise meaningfully different, draw
    // distinctly from every other choice, and have a feasible view turn
    // (sampled uniformly, duplicates across choices allowed).
    const optionsFor = (kind: FormDistractorKind): ChoiceCandidate[] =>
      attemptRandom.fork(`options-${kind}`).shuffle(
        pool.filter((candidate) => candidate.kind === kind),
      )
        // Subtlety preference with jitter, so e.g. deformation
        // percentages spread across the band instead of always taking
        // the single most extreme candidate.
        .map((candidate, index) => ({
          candidate,
          score: (difficulty >= 4 ? candidate.subtlety : -candidate.subtlety)
            + (attemptRandom.fork(`jitter-${kind}-${index}`).next() - 0.5) * 0.8,
        }))
        .sort((a, b) => a.score - b.score)
        .map(({ candidate }) => candidate);
    const slotOptions = plan.map(optionsFor);
    const selected: SelectedChoice[] = [];
    let nodes = 0;
    const visit = (slot: number): boolean => {
      if (slot === plan.length) return true;
      if (nodes > 600) return false;
      for (const candidate of slotOptions[slot]!) {
        nodes += 1;
        if (selected.some(({ candidate: chosen }) => chosen === candidate)) continue;
        if (!meaningfullyDifferent(candidate, correctCandidate)) continue;
        if (selected.some(({ candidate: chosen }) =>
          !meaningfullyDifferent(candidate, chosen))) continue;
        const turns = attemptRandom
          .fork(`view-${slot}-${candidate.mutation ?? candidate.kind}`)
          .shuffle(feasibleTurnsFor(candidate));
        for (const turn of turns) {
          const partial = partialFor(candidate, turn);
          const key = renderedKey(candidate, partial);
          if (key === correctSelected.renderedKey) continue;
          if (selected.some(({ renderedKey: used }) => used === key)) continue;
          selected.push({ candidate, partial, renderedKey: key });
          if (visit(slot + 1)) return true;
          selected.pop();
        }
        if (nodes > 600) return false;
      }
      return false;
    };
    if (!visit(0)) {
      lastFailure = `could not fill distractor plan ${plan.join("+")}`;
      continue;
    }

    const shuffled = attemptRandom.fork("choice-order")
      .shuffle([correctSelected, ...selected]);
    const partialChoices = shuffled.map(({ partial }) => partial);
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
    const difficultyComponents: FormDifficultyComponents = {
      deformationBandPct: spec.deformationBandPct,
      deformationPcts: shuffled
        .flatMap(({ candidate }) => candidate.deformationPct === undefined
          ? []
          : [Math.round(candidate.deformationPct * 100) / 100])
        .sort((a, b) => a - b),
      distractorKinds: shuffled.flatMap(({ candidate }) =>
        candidate.kind === "correct"
          ? []
          : [candidate.kind as FormDistractorKind]),
      patternedFaces: patternedFaceIds.length,
      solidFamily: family,
      familyComplexity: FORM_FAMILY_COMPLEXITY[family],
      viewQuarterTurns: choices.map(({ viewQuarterTurns }) => viewQuarterTurns ?? 0),
      correctViewQuarterTurn: correctPartial.viewQuarterTurns ?? 0,
    };
    const base: FormDevelopmentQuestion = {
      id: `form-development-${fingerprint64(`${seed}:${difficulty}:${questionFingerprint}`)}`, // batch 6: seed+band in id (same seed D4/D5 must not collide)
      engineVersion: ENGINE_VERSION,
    schemaVersion: QUESTION_SCHEMA_VERSION,
      type: "form-development",
      seed,
      templateId: `${polyhedron.id}-pattern-v4`,
      templateVersion: 5,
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
        // Score derived from measured components; smaller deformation
        // band = harder. Not the band label (re-audit P2-15).
        ...deriveDifficultyScore([
          { value: difficultyRamp(polyhedron.faces.length, 4, 12) },
          { value: difficultyRamp(patternedFaceIds.length, 0, 5), weight: 2 },
          { value: 1 - difficultyRamp(spec.deformationBandPct[1], 5, 30) },
          { value: difficultyRamp(FORM_FAMILY_COMPLEXITY[family], 1, 5) },
        ]),
        band: difficulty,
        components: {
          faceCount: polyhedron.faces.length,
          vertexCount: polyhedron.vertices.length,
          markedFaceCount: patternedFaceIds.length,
          patternedFaceCount: patternedFaceIds.length,
          geometryChoiceModel: 4,
          deformationBandMinPct: spec.deformationBandPct[0],
          deformationBandMaxPct: spec.deformationBandPct[1],
          familyComplexity: FORM_FAMILY_COMPLEXITY[family],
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
        distractorKinds: difficultyComponents.distractorKinds,
        netLayoutStyle: sampled.style,
        netLayoutSignature: sampled.signature,
        variedChoiceOrientations:
          new Set(choices.map(({ viewQuarterTurns }) => viewQuarterTurns)).size > 1,
        difficultyComponents,
        // Shared display-scale contract: same-size viewBoxes on net and
        // choices, 1 SVG unit = 1 model unit (see render.ts).
        displayScale: FORM_DISPLAY_SCALE,
        sharedViewBoxSize: viewBoxes.size,
      },
    };
    const validation = validateFormDevelopmentQuestion(base);
    if (!validation.passed) {
      throw new Error(`Form development validation failed for ${seed}: ${validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).join(", ")}`);
    }
    return { ...base, validation: { passed: true, checks: validation.checks } };
  }
  throw new Error(
    `Could not generate an in-band form-development question for seed ${seed} `
    + `at difficulty ${difficulty} after ${MAX_GENERATION_ATTEMPTS} attempts `
    + `(last failure: ${lastFailure})`,
  );
};
