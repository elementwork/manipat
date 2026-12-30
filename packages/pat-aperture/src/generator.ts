import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type Vec2,
  type Vec3,
} from "@manipat/core";
import {
  canonicalizeSilhouette,
  createOrthographicView,
  createManifoldKernel,
  createPictorialFaces,
  measureLogicalEdgeVisibility,
  normalizeSolid,
  signedPolygonArea,
  silhouetteFingerprint,
  validateGeometryQuality,
  type CanonicalMesh,
  type CanonicalSection2D,
  type GeometryKernel,
  type LogicalEdgeVisibility,
  type ProjectionFrame,
  type SolidHandle,
} from "@manipat/geometry";
import {
  APERTURE_ADVANCED_TEMPLATES,
  APERTURE_COMPLEX_TEMPLATES,
  APERTURE_FACETED_TEMPLATES,
  APERTURE_TEMPLATES,
} from "@manipat/object-generator";
import { generateApertureDistractors } from "./distractors.js";
import {
  APERTURE_DISPLAY_SCALE,
  renderApertureChoice,
  renderAperturePictorial,
  sharedApertureViewBox,
} from "./render.js";
import {
  MIN_PICTORIAL_DECISIVE_VISIBILITY,
  type ApertureChoice,
  type ApertureExplanation,
  type ApertureQuestion,
} from "./types.js";
import { solveApertureWithKernel } from "./solver.js";
import { validateApertureQuestion } from "./validator.js";

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

// Base pictorial camera (azimuth spin 0): camera in the (-X,-Y,+Z) octant,
// positive Z maps to screen-up, so tiered objects read as broad/heavy at the
// bottom and smaller on top. The azimuth is no longer fixed: the generator
// tries spins {0,90,180,270} about +Z and keeps the viewpoint from which the
// target silhouette's defining edges are most visible, so a decisive feature
// on the back side is not hidden from the student (audit P0-3). Rotating the
// frame (rather than the solid) keeps edge coordinates in model space and
// avoids depending on the kernel's rotation sign convention.
const ISOMETRIC_FRAME: ProjectionFrame = {
  viewDirection: [1 / Math.sqrt(3), 1 / Math.sqrt(3), -1 / Math.sqrt(3)],
  imageRight: [1 / Math.sqrt(2), -1 / Math.sqrt(2), 0],
  imageUp: [1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)],
};

export type PictorialSpin = 0 | 90 | 180 | 270;
const PICTORIAL_SPINS: readonly PictorialSpin[] = [0, 90, 180, 270];

export { MIN_PICTORIAL_DECISIVE_VISIBILITY } from "./types.js";

const rotateFrameAboutZ = (frame: ProjectionFrame, spin: PictorialSpin): ProjectionFrame => {
  const rotate = ([x, y, z]: Vec3): Vec3 => {
    switch (spin) {
      case 0: return [x, y, z];
      case 90: return [-y, x, z];
      case 180: return [-x, -y, z];
      case 270: return [y, -x, z];
      default: return spin satisfies never;
    }
  };
  return {
    viewDirection: rotate(frame.viewDirection),
    imageRight: rotate(frame.imageRight),
    imageUp: rotate(frame.imageUp),
  };
};

/**
 * Silhouette-plane coordinates of a model point for each principal target
 * orientation. Both sign variants are returned for the rotated orientations
 * because the kernel's rotation sign convention is not part of the contract;
 * an edge counts as decisive if it lies on the boundary under either variant
 * (slight over-inclusion is safe for a visibility proxy).
 */
const silhouettePlaneVariants = (point: Vec3, orientation: Vec3): readonly Vec2[] => {
  const [x, y, z] = point;
  if (orientation[0] === 90) return [[x, -z], [x, z]];
  if (orientation[1] === 90) return [[z, y], [-z, y]];
  return [[x, y]];
};

const distanceToSegment = (point: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const squaredLength = dx * dx + dy * dy;
  const t = squaredLength <= 0
    ? 0
    : Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / squaredLength));
  return Math.hypot(point[0] - (a[0] + t * dx), point[1] - (a[1] + t * dy));
};

const nearSilhouetteBoundary = (
  point: Vec2,
  silhouette: CanonicalSection2D,
  tolerance: number,
): boolean => silhouette.polygons.some((polygon) =>
  polygon.some((vertex, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return next !== undefined && distanceToSegment(point, vertex, next) <= tolerance;
  }));

/**
 * A logical edge is "decisive" when both endpoints project onto the target
 * silhouette boundary: those edges create the outline the student must
 * reproduce as the correct aperture. Interior feature edges (pocket walls
 * etc.) do not change the silhouette and are only a secondary score term.
 *
 * Boundary of this proxy: semantic features have no triangle-level identity
 * in the current data structures (mesh groups are empty, provenance params
 * are incomplete), so true per-feature visible-area checks are not possible
 * yet. Edge-level decisive visibility is the strongest check available
 * without that mapping; it does not guarantee every interior feature is
 * visible, only that the outline-defining geometry largely is.
 */
const isDecisiveEdge = (
  edge: LogicalEdgeVisibility,
  orientation: Vec3,
  silhouette: CanonicalSection2D,
): boolean => {
  const tolerance = 0.75;
  const variantsA = silhouettePlaneVariants(edge.a, orientation);
  const variantsB = silhouettePlaneVariants(edge.b, orientation);
  return variantsA.some((pointA, variant) => {
    const pointB = variantsB[variant];
    return pointB !== undefined
      && nearSilhouetteBoundary(pointA, silhouette, tolerance)
      && nearSilhouetteBoundary(pointB, silhouette, tolerance);
  });
};

export interface PictorialSelection {
  readonly spin: PictorialSpin;
  readonly frame: ProjectionFrame;
  /** Length-weighted visible fraction of decisive (silhouette-defining) edges. */
  readonly decisiveVisibility: number;
  /** Length-weighted visible fraction of all logical edges. */
  readonly overallVisibility: number;
}

/**
 * Chooses the pictorial azimuth spin maximizing decisive-edge visibility
 * (overall edge visibility breaks near-ties). Exported for unit tests with
 * known asymmetric geometry. Throws when even the best spin hides too much
 * of the decisive outline.
 */
export const selectPictorialSpin = (
  mesh: CanonicalMesh,
  orientation: Vec3,
  silhouette: CanonicalSection2D,
): PictorialSelection => {
  let best: PictorialSelection | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const spin of PICTORIAL_SPINS) {
    const frame = rotateFrameAboutZ(ISOMETRIC_FRAME, spin);
    const edges = measureLogicalEdgeVisibility(mesh, frame);
    let decisiveLength = 0;
    let decisiveVisible = 0;
    let totalLength = 0;
    let totalVisible = 0;
    for (const edge of edges) {
      totalLength += edge.length;
      totalVisible += edge.length * edge.visibleFraction;
      if (isDecisiveEdge(edge, orientation, silhouette)) {
        decisiveLength += edge.length;
        decisiveVisible += edge.length * edge.visibleFraction;
      }
    }
    const decisiveVisibility = decisiveLength > 0 ? decisiveVisible / decisiveLength : 0;
    const overallVisibility = totalLength > 0 ? totalVisible / totalLength : 0;
    const score = decisiveVisibility + 0.25 * overallVisibility;
    if (score > bestScore) {
      bestScore = score;
      best = { spin, frame, decisiveVisibility, overallVisibility };
    }
  }
  if (best === undefined || best.decisiveVisibility < MIN_PICTORIAL_DECISIVE_VISIBILITY) {
    throw new Error(
      `Rejected aperture pictorial: decisive-edge visibility ${
        best === undefined ? "unknown" : best.decisiveVisibility.toFixed(3)
      } at best spin is below ${MIN_PICTORIAL_DECISIVE_VISIBILITY}`,
    );
  }
  return best;
};

const PRINCIPAL_ORIENTATIONS: readonly Vec3[] = [
  [0, 0, 0],
  [90, 0, 0],
  [0, 90, 0],
];
const RICH_APERTURE_TEMPLATES = [
  ...APERTURE_COMPLEX_TEMPLATES,
  ...APERTURE_FACETED_TEMPLATES,
] as const;
const PICTORIAL_SUBDIVISIONS = 12;

const templatePoolFor = (difficulty: 1 | 2 | 3 | 4 | 5): readonly (typeof APERTURE_TEMPLATES[number])[] => {
  switch (difficulty) {
    case 1:
      return [...APERTURE_TEMPLATES, ...RICH_APERTURE_TEMPLATES];
    case 2:
      return [...RICH_APERTURE_TEMPLATES, ...APERTURE_ADVANCED_TEMPLATES];
    case 3:
      // Weight the advanced bank twice while retaining some established rich families.
      return [...APERTURE_ADVANCED_TEMPLATES, ...APERTURE_ADVANCED_TEMPLATES, ...RICH_APERTURE_TEMPLATES];
    case 4:
    case 5:
      return APERTURE_ADVANCED_TEMPLATES;
    default:
      return difficulty satisfies never;
  }
};

const concavityCount = (polygon: readonly Vec2[]): number => polygon.reduce(
  (count, point, index) => {
    const previous = polygon[(index - 1 + polygon.length) % polygon.length];
    const next = polygon[(index + 1) % polygon.length];
    if (previous === undefined || next === undefined) return count;
    const cross = (point[0] - previous[0]) * (next[1] - point[1])
      - (point[1] - previous[1]) * (next[0] - point[0]);
    return count + (cross < 0 ? 1 : 0);
  },
  0,
);

// Complexity sums over every disjoint component: a two-block silhouette is
// genuinely more complex than its largest block alone (audit P0-9).
const projectionComplexity = (silhouette: CanonicalSection2D): number =>
  silhouette.polygons.reduce(
    (sum, polygon) => sum + polygon.length + concavityCount(polygon) * 2,
    Math.max(0, silhouette.polygons.length - 1) * 4,
  );

const difficultyFor = (
  silhouette: CanonicalSection2D,
  requestedBand: 1 | 2 | 3 | 4 | 5,
  semanticFeatureCount: number,
): ApertureQuestion["difficulty"] => {
  const concavities = silhouette.polygons.reduce(
    (sum, polygon) => sum + concavityCount(polygon),
    0,
  );
  const vertexCount = silhouette.polygons.reduce(
    (sum, polygon) => sum + polygon.length,
    0,
  );
  const raw = requestedBand * 10
    + concavities * 2
    + Math.min(vertexCount, 30) / 10
    + Math.min(semanticFeatureCount, 8) * 0.75;
  return {
    raw,
    normalized: clamp(raw / 65, 0, 1),
    band: requestedBand,
    components: {
      requestedBand,
      concavityCount: concavities,
      vertexCount,
      projectionComplexity: projectionComplexity(silhouette),
      semanticFeatureCount,
    },
  };
};

const projectionAt = (
  kernel: GeometryKernel,
  solid: SolidHandle,
  orientation: Vec3,
): CanonicalSection2D => {
  const isIdentity = orientation[0] === 0 && orientation[1] === 0 && orientation[2] === 0;
  if (isIdentity) {
    using section = kernel.projectXY(solid);
    return canonicalizeSilhouette(kernel.getSection(section));
  }
  using rotated = kernel.rotate(solid, orientation);
  using section = kernel.projectXY(rotated);
  return canonicalizeSilhouette(kernel.getSection(section));
};

export class ApertureGenerator {
  readonly #kernel: GeometryKernel;

  public constructor(kernel: GeometryKernel) {
    this.#kernel = kernel;
  }

  public generate(
    seed: string,
    difficulty: 1 | 2 | 3 | 4 | 5 = 3,
  ): ApertureQuestion {
    const rootRandom = createRandomSource(seed);
    const objectTemplate = rootRandom.fork("template").pick(templatePoolFor(difficulty));
    const generated = objectTemplate.instantiate({
      kernel: this.#kernel,
      seed,
      random: rootRandom.fork("parameters"),
    });
    using sourceSolid = generated.solid;
    const sourceQuality = validateGeometryQuality(this.#kernel, sourceSolid);
    if (!sourceQuality.passed) {
      throw new Error(`Rejected ${objectTemplate.id}: ${sourceQuality.errors.join(", ")}`);
    }

    const normalizedResult = normalizeSolid(this.#kernel, sourceSolid);
    using normalized = normalizedResult.solid;

    const principal = PRINCIPAL_ORIENTATIONS.map((orientation) => ({
      orientation,
      silhouette: projectionAt(this.#kernel, normalized, orientation),
    }));
    const uniquePrincipal = [...new Map(principal.map((candidate) => [
      silhouetteFingerprint(candidate.silhouette),
      candidate,
    ])).values()];
    if (uniquePrincipal.length === 0) throw new Error("Aperture object produced no principal projection");

    const minimumComplexity = ({ 1: 4, 2: 5, 3: 6, 4: 7, 5: 8 } as const)[difficulty];
    const complexCandidates = uniquePrincipal.filter(({ silhouette }) =>
      projectionComplexity(silhouette) >= minimumComplexity);
    const rankedCandidates = [...uniquePrincipal].sort((a, b) =>
      projectionComplexity(b.silhouette) - projectionComplexity(a.silhouette));
    const targetPool = complexCandidates.length > 0
      ? complexCandidates
      : rankedCandidates.slice(0, 1);
    const target = rootRandom.fork("target-projection").pick(targetPool);
    const orientationDegrees = target.orientation;
    const correctSilhouette = target.silhouette;
    const targetFingerprint = silhouetteFingerprint(correctSilhouette);

    const mesh = this.#kernel.getMesh(normalized);

    // Choose the pictorial azimuth that best shows the silhouette-defining
    // edges; throws (rejecting this seed) when every spin hides too much of
    // the decisive outline on the back side.
    const pictorial = selectPictorialSpin(mesh, orientationDegrees, correctSilhouette);
    const pictorialSpin = pictorial.spin;
    const pictorialView = createOrthographicView(mesh, pictorial.frame, {
      subdivisions: PICTORIAL_SUBDIVISIONS,
      visibilityRule: "midpoint",
    });
    const pictorialFaces = createPictorialFaces(mesh, pictorial.frame);

    const validPrincipalProjections = uniquePrincipal.map(({ silhouette }) => silhouette);
    const distractors = generateApertureDistractors(correctSilhouette, validPrincipalProjections);
    const rawChoices = [
      { silhouette: correctSilhouette, fingerprint: targetFingerprint },
      ...distractors,
    ];
    const shuffled = rootRandom.fork("choice-order").shuffle(rawChoices);
    const sections = shuffled.map(({ silhouette }) => silhouette);
    // One shared viewBox for prompt + choices: a single model-unit-to-display
    // scale for the whole question (audit P0-4).
    const viewBox = sharedApertureViewBox(sections, [pictorialView.bounds, pictorialFaces.bounds]);
    const pictorialSvg = renderAperturePictorial(pictorialView, {
      faces: pictorialFaces,
      viewBox,
    });
    const choices: ApertureChoice[] = shuffled.map((choice, index) => {
      const distractor = "reason" in choice ? choice : undefined;
      const common = {
        id: `choice-${index}`,
        silhouette: choice.silhouette,
        fingerprint: choice.fingerprint,
        svg: renderApertureChoice(choice.silhouette, viewBox, String.fromCharCode(65 + index)),
      };
      return distractor === undefined
        ? common
        : { ...common, distractorReason: distractor.reason };
    });
    const correctChoiceIndex = choices.findIndex(
      ({ fingerprint }) => fingerprint === targetFingerprint,
    );
    const wrongChoices = Object.fromEntries(
      choices.flatMap((choice, index) => choice.distractorReason === undefined
        ? []
        : [[String(index), choice.distractorReason]]),
    );
    const explanation: ApertureExplanation = {
      type: "aperture",
      correctChoice: correctChoiceIndex,
      facts: generated.provenance.slice(1).map(({ id, semanticType }) => ({
        featureId: id,
        effect: `changes-silhouette:${semanticType ?? "feature"}`,
      })),
      wrongChoices,
    };
    const recipeFingerprint = fingerprint64(
      canonicalStringify(generated.recipe as unknown as JsonValue),
    );
    const questionId = `aperture-${fingerprint64(`${recipeFingerprint}:${orientationDegrees.join(",")}`)}`;
    const semanticFeatureCount = generated.provenance.length;
    const isAdvanced = APERTURE_ADVANCED_TEMPLATES.some(({ id }) => id === objectTemplate.id);
    const baseQuestion: ApertureQuestion = {
      id: questionId,
      engineVersion: "0.1.0",
      type: "aperture",
      seed,
      templateId: objectTemplate.id,
      templateVersion: objectTemplate.version,
      prompt: {
        recipe: generated.recipe,
        orientationDegrees,
        pictorialSvg,
        targetSilhouetteFingerprint: targetFingerprint,
        mesh: { vertexCount: mesh.vertexCount, triangleCount: mesh.triangleCount },
      },
      choices,
      correctChoiceIndex,
      explanation,
      difficulty: difficultyFor(correctSilhouette, difficulty, semanticFeatureCount),
      validation: { passed: false, checks: [] },
      fingerprints: {
        recipe: recipeFingerprint,
        silhouette: targetFingerprint,
      },
      metadata: {
        normalization: normalizedResult.transform,
        // Total area over all disjoint components.
        projectionArea: correctSilhouette.polygons.reduce(
          (sum, polygon) => sum + Math.abs(signedPolygonArea(polygon)),
          0,
        ),
        projectionComponentCount: correctSilhouette.polygons.length,
        projectionComplexity: projectionComplexity(correctSilhouette),
        semanticFeatureCount,
        modelTier: isAdvanced ? "golden-complex-v3" : objectTemplate.id.startsWith("A1") ? "rich-v2" : "legacy-v1",
        mode: "principal-projection-exact-fit-v2",
        principalProjectionCount: uniquePrincipal.length,
        // Azimuth spin (degrees about +Z) applied to the pictorial frame,
        // chosen for decisive-edge visibility; see selectPictorialSpin.
        pictorialSpin,
        pictorialDecisiveVisibility: pictorial.decisiveVisibility,
        pictorialOverallVisibility: pictorial.overallVisibility,
        pictorialCamera: "isometric-spin-selected-v4",
        pictorialSubdivisions: PICTORIAL_SUBDIVISIONS,
        // Shared display-scale contract: identical viewBox on prompt and
        // choices, 1 SVG unit = 1 model unit (see render.ts).
        displayScale: APERTURE_DISPLAY_SCALE,
        sharedViewBox: viewBox,
        objectFamily: isAdvanced ? "advanced" : objectTemplate.id.startsWith("A1") ? "rich" : "legacy",
      },
    };
    // Independent solver check: rebuild the object from its model parameters
    // (templateId + seed) and judge every choice against all six principal
    // projections under rotation/mirror equivalence and containment. The
    // solver sees neither the correct index nor the target fingerprint, so
    // a generator-side target/distractor mistake rejects the seed here.
    const solution = solveApertureWithKernel(this.#kernel, {
      templateId: objectTemplate.id,
      seed,
      choices: choices.map(({ silhouette }) => silhouette),
    });
    const validation = validateApertureQuestion(baseQuestion, solution);
    if (!validation.passed) {
      const failures = validation.checks.filter(({ passed }) => !passed).map(({ id }) => id);
      throw new Error(`Rejected aperture question: ${failures.join(", ")}`);
    }
    return {
      ...baseQuestion,
      validation: { passed: true, checks: validation.checks },
    };
  }
}

export const createApertureGenerator = async (): Promise<ApertureGenerator> =>
  new ApertureGenerator(await createManifoldKernel());
