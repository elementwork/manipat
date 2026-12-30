import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  type RandomSource,
  type Vec2,
  type Vec3,
} from "@manipat/core";
import {
  canonicalizeSilhouette,
  createOrthographicView,
  createManifoldKernel,
  createPictorialFaces,
  mapSilhouette,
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
  APERTURE_KEYHOLE_TEMPLATES,
  APERTURE_TEMPLATES,
} from "@manipat/object-generator";
import {
  generateApertureDistractors,
  passesSilhouetteQualityFloor,
  principalProjectionClasses,
  type NonPrincipalSilhouette,
} from "./distractors.js";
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
import { apertureCanContain, solveApertureWithKernel } from "./solver.js";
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
  if (Math.abs(orientation[0]) === 90) return [[x, -z], [x, z]];
  if (orientation[0] === 180) return [[x, -y], [x, y]];
  if (Math.abs(orientation[1]) === 90) return [[z, y], [-z, y]];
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
 * Scores every pictorial azimuth spin by decisive-edge visibility.
 * Exported selection helpers below choose among these; throws when even
 * the best spin hides too much of the decisive outline.
 */
const pictorialSpinScores = (
  mesh: CanonicalMesh,
  orientation: Vec3,
  silhouette: CanonicalSection2D,
): readonly PictorialSelection[] => PICTORIAL_SPINS.map((spin) => {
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
  return {
    spin,
    frame,
    decisiveVisibility: decisiveLength > 0 ? decisiveVisible / decisiveLength : 0,
    overallVisibility: totalLength > 0 ? totalVisible / totalLength : 0,
  };
});

const spinScore = (selection: PictorialSelection): number =>
  selection.decisiveVisibility + 0.25 * selection.overallVisibility;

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
  const scores = pictorialSpinScores(mesh, orientation, silhouette);
  const best = scores.reduce((winner, entry) =>
    spinScore(entry) > spinScore(winner) ? entry : winner);
  if (best.decisiveVisibility < MIN_PICTORIAL_DECISIVE_VISIBILITY) {
    throw new Error(
      `Rejected aperture pictorial: decisive-edge visibility ${
        best.decisiveVisibility.toFixed(3)
      } at best spin is below ${MIN_PICTORIAL_DECISIVE_VISIBILITY}`,
    );
  }
  return best;
};

export interface PictorialPresentation extends PictorialSelection {
  /** Object presented upside down (image rotated 180°, same camera). */
  readonly inverted: boolean;
}

/**
 * Randomized object presentation (batch 4, audit §6.1: object orientation
 * was constant, so students could learn a fingerprint instead of the
 * entry-direction reasoning). The azimuth spin is drawn from the spins
 * whose decisive-edge visibility stays within 0.15 of the best and above
 * the floor — presentation varies, but a decisive feature is never hidden
 * on the back side — and the pictorial may be inverted (upside down),
 * which keeps the same camera and therefore the same visibility.
 */
export const selectPictorialPresentation = (
  mesh: CanonicalMesh,
  orientation: Vec3,
  silhouette: CanonicalSection2D,
  random: RandomSource,
): PictorialPresentation => {
  const scores = pictorialSpinScores(mesh, orientation, silhouette);
  const best = scores.reduce((winner, entry) =>
    spinScore(entry) > spinScore(winner) ? entry : winner);
  if (best.decisiveVisibility < MIN_PICTORIAL_DECISIVE_VISIBILITY) {
    throw new Error(
      `Rejected aperture pictorial: decisive-edge visibility ${
        best.decisiveVisibility.toFixed(3)
      } at best spin is below ${MIN_PICTORIAL_DECISIVE_VISIBILITY}`,
    );
  }
  const eligible = scores.filter((entry) =>
    entry.decisiveVisibility
    >= Math.max(MIN_PICTORIAL_DECISIVE_VISIBILITY, best.decisiveVisibility - 0.15));
  const chosen = random.pick(eligible);
  const inverted = random.pick([false, false, true] as const);
  if (!inverted) return { ...chosen, inverted };
  const negate = ([x, y, z]: Vec3): Vec3 => [-x, -y, -z];
  return {
    ...chosen,
    inverted,
    frame: {
      viewDirection: chosen.frame.viewDirection,
      imageRight: negate(chosen.frame.imageRight),
      imageUp: negate(chosen.frame.imageUp),
    },
  };
};

/**
 * The six principal entry directions (Research §5.1 "3 + 3"): three
 * standard directions and their inversions (object entering from the
 * opposite side). Opposite silhouettes are mirror images, hence equivalent
 * under the 2026-12-30 decision, but they present differently on the page
 * and students must handle both. Orientation mapping matches the solver's
 * principal directions.
 */
export type ApertureEntryDirection = "+Z" | "-Z" | "+Y" | "-Y" | "+X" | "-X";

const PRINCIPAL_DIRECTIONS: readonly {
  readonly direction: ApertureEntryDirection;
  readonly orientationDegrees: Vec3;
  readonly inversion: boolean;
}[] = [
  { direction: "+Z", orientationDegrees: [0, 0, 0], inversion: false },
  { direction: "-Z", orientationDegrees: [180, 0, 0], inversion: true },
  { direction: "+Y", orientationDegrees: [90, 0, 0], inversion: false },
  { direction: "-Y", orientationDegrees: [-90, 0, 0], inversion: true },
  { direction: "+X", orientationDegrees: [0, 90, 0], inversion: false },
  { direction: "-X", orientationDegrees: [0, -90, 0], inversion: true },
];

const RICH_APERTURE_TEMPLATES = [
  ...APERTURE_COMPLEX_TEMPLATES,
  ...APERTURE_FACETED_TEMPLATES,
] as const;
const PICTORIAL_SUBDIVISIONS = 12;

export type ApertureTemplateFamily = "keyhole" | "legacy" | "rich" | "advanced";

export const apertureTemplateFamily = (templateId: string): ApertureTemplateFamily => {
  if (APERTURE_KEYHOLE_TEMPLATES.some(({ id }) => id === templateId)) return "keyhole";
  if (APERTURE_ADVANCED_TEMPLATES.some(({ id }) => id === templateId)) return "advanced";
  if (RICH_APERTURE_TEMPLATES.some(({ id }) => id === templateId)) return "rich";
  return "legacy";
};

/**
 * Vocabulary regression (batch 4, audit §6.1): the default pool is
 * base+1–3-feature objects (keyhole bank first, then legacy/rich families,
 * all ≤3 features); the advanced bank's 4–6-feature composites are a
 * minority at every band (0% at d1–d2, ≈14% at d3, ≈19% at d4–d5) instead
 * of the previous 100% at d4–d5. Weights are bank repetitions; the
 * resulting shares are asserted in tests via `apertureTemplatePoolFor`.
 * Difficulty differentiation within the vocabulary (target complexity,
 * distractor closeness) is batch 5; d4/d5 share a pool for now.
 */
export const APERTURE_POOL_FAMILY_WEIGHTS: Readonly<
  Record<1 | 2 | 3 | 4 | 5, Readonly<Record<ApertureTemplateFamily, number>>>
> = {
  1: { keyhole: 4, legacy: 2, rich: 1, advanced: 0 },
  2: { keyhole: 4, legacy: 1, rich: 2, advanced: 0 },
  3: { keyhole: 4, legacy: 1, rich: 2, advanced: 1 },
  4: { keyhole: 3, legacy: 0, rich: 2, advanced: 1 },
  5: { keyhole: 3, legacy: 0, rich: 2, advanced: 1 },
};

type ApertureTemplate = typeof APERTURE_TEMPLATES[number];

const FAMILY_BANKS: Readonly<Record<ApertureTemplateFamily, readonly ApertureTemplate[]>> = {
  keyhole: APERTURE_KEYHOLE_TEMPLATES,
  legacy: APERTURE_TEMPLATES,
  rich: RICH_APERTURE_TEMPLATES,
  advanced: APERTURE_ADVANCED_TEMPLATES,
};

/** Weighted template pool for a difficulty band (repetitions = weight). */
export const apertureTemplatePoolFor = (
  difficulty: 1 | 2 | 3 | 4 | 5,
): readonly ApertureTemplate[] => {
  const weights = APERTURE_POOL_FAMILY_WEIGHTS[difficulty];
  return (Object.keys(FAMILY_BANKS) as ApertureTemplateFamily[]).flatMap((family) =>
    Array.from({ length: weights[family] }, () => FAMILY_BANKS[family]).flat());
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
  featureCount: number,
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
      featureCount,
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

/**
 * Off-axis rotations whose true silhouettes are offered as
 * non-principal-silhouette distractor candidates. Admission in
 * distractors.ts rejects any that is equivalent to, or can contain, a
 * principal projection (diagonal extents often can), so only a minority
 * survive — that is expected, not a failure.
 */
const NON_PRINCIPAL_ROTATIONS: readonly Vec3[] = [
  [28, 0, 0],
  [-34, 12, 0],
  [0, 30, 0],
  [18, -38, 0],
  [42, 24, 0],
  [-24, -30, 15],
  [55, 0, 20],
  [12, 48, -18],
];

/** In-plane presentation rotation about the silhouette centre. */
const rotateSilhouette = (
  silhouette: CanonicalSection2D,
  degrees: number,
): CanonicalSection2D => {
  if (degrees === 0) return silhouette;
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = (silhouette.bounds.min[0] + silhouette.bounds.max[0]) / 2;
  const cy = (silhouette.bounds.min[1] + silhouette.bounds.max[1]) / 2;
  return mapSilhouette(silhouette, ([x, y]): Vec2 => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ]);
};

/**
 * Presentation rotations for choices. The correct aperture may be
 * presented rotated (Research §3.1 decision); distractors are rotated
 * independently so rotation itself is not a cue to the correct choice.
 */
const PRESENTATION_ROTATIONS: readonly number[] = [
  0, 0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 240, 270, 315,
];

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
    const objectTemplate = rootRandom.fork("template").pick(apertureTemplatePoolFor(difficulty));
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

    // All six principal entry directions, inversions included. Opposite
    // directions present as mirror images; both are legitimate targets.
    const principal = PRINCIPAL_DIRECTIONS.map((entry) => ({
      ...entry,
      silhouette: projectionAt(this.#kernel, normalized, entry.orientationDegrees),
    }));
    const uniquePrincipal = [...new Map(principal.map((candidate) => [
      silhouetteFingerprint(candidate.silhouette),
      candidate,
    ])).values()];
    if (uniquePrincipal.length === 0) throw new Error("Aperture object produced no principal projection");

    const minimumComplexity = ({ 1: 4, 2: 5, 3: 6, 4: 7, 5: 8 } as const)[difficulty];
    const complexCandidates = principal.filter(({ silhouette }) =>
      projectionComplexity(silhouette) >= minimumComplexity);
    // Prefer targets clearing the silhouette quality floor (no slit or
    // pure-rectangle correct outline) when the object offers one.
    const qualityCandidates = complexCandidates.filter(({ silhouette }) =>
      passesSilhouetteQualityFloor(silhouette));
    const rankedCandidates = [...principal].sort((a, b) =>
      projectionComplexity(b.silhouette) - projectionComplexity(a.silhouette));
    const targetPool = qualityCandidates.length > 0
      ? qualityCandidates
      : complexCandidates.length > 0
        ? complexCandidates
        : rankedCandidates.slice(0, 1);
    const target = rootRandom.fork("target-projection").pick(targetPool);
    const orientationDegrees = target.orientationDegrees;
    const correctSilhouette = target.silhouette;

    const mesh = this.#kernel.getMesh(normalized);

    // Randomized pictorial presentation (azimuth spin among the
    // decisive-visible ones, possibly inverted); throws (rejecting this
    // seed) when every spin hides too much of the decisive outline.
    const pictorial = selectPictorialPresentation(
      mesh,
      orientationDegrees,
      correctSilhouette,
      rootRandom.fork("pictorial-presentation"),
    );
    const pictorialSpin = pictorial.spin;
    const pictorialView = createOrthographicView(mesh, pictorial.frame, {
      subdivisions: PICTORIAL_SUBDIVISIONS,
      visibilityRule: "midpoint",
    });
    const pictorialFaces = createPictorialFaces(mesh, pictorial.frame);

    const validPrincipalProjections = uniquePrincipal.map(({ silhouette }) => silhouette);
    // True off-axis silhouettes as distractor candidates; admission proves
    // non-equivalence and non-containment before any is used.
    const nonPrincipalSilhouettes: NonPrincipalSilhouette[] = rootRandom
      .fork("non-principal-axes")
      .shuffle(NON_PRINCIPAL_ROTATIONS)
      .slice(0, 3)
      .map((axisDegrees) => ({
        axisDegrees,
        silhouette: projectionAt(this.#kernel, normalized, axisDegrees),
      }));
    const distractors = generateApertureDistractors(
      correctSilhouette,
      validPrincipalProjections,
      4,
      {
        nonPrincipalSilhouettes,
        random: rootRandom.fork("distractors"),
      },
    );
    const rawChoices = [
      {
        silhouette: correctSilhouette,
        fingerprint: silhouetteFingerprint(correctSilhouette),
        isCorrect: true,
        kind: null as string | null,
        reason: undefined as ApertureChoice["distractorReason"],
      },
      ...distractors.map((distractor) => ({
        silhouette: distractor.silhouette,
        fingerprint: distractor.fingerprint,
        isCorrect: false,
        kind: distractor.kind as string | null,
        reason: distractor.reason as ApertureChoice["distractorReason"],
      })),
    ];
    const shuffled = rootRandom.fork("choice-order").shuffle(rawChoices);
    // Present every choice at an independently drawn in-plane rotation:
    // the correct aperture may be rotated, and rotation must not cue it.
    // Admission proved each distractor non-containing at rotation 0, but
    // the containment search is bounded (batch 2), and a rotated
    // presentation can expose a placement the unrotated search missed —
    // observed mainly for non-principal silhouettes. Verify the presented
    // set with the same check the solver will run, redraw rotations on
    // failure, and fall back to unrotated distractors (admission-proven)
    // rather than rejecting the seed.
    const presentationRandom = rootRandom.fork("choice-presentation");
    const presentWith = (rotations: readonly number[]) => shuffled.map((choice, index) => {
      const rotation = rotations[index] ?? 0;
      const silhouette = rotateSilhouette(choice.silhouette, rotation);
      return {
        ...choice,
        rotation,
        silhouette,
        fingerprint: silhouetteFingerprint(silhouette),
      };
    });
    const presentedDistractorsAreSafe = (
      presentedSet: ReturnType<typeof presentWith>,
    ): boolean => {
      // The synchronous validator checks containment against the presented
      // correct silhouette; the solver against every principal projection.
      // Verify both, at the presented rotations.
      const presentedCorrect = presentedSet.find(({ isCorrect }) => isCorrect);
      const classProjections = principalProjectionClasses(validPrincipalProjections);
      const projections = presentedCorrect === undefined
        ? classProjections
        : [...classProjections, presentedCorrect.silhouette];
      return presentedSet.every((choice) => choice.isCorrect
        || (passesSilhouetteQualityFloor(choice.silhouette)
          && !projections.some((projection) =>
            apertureCanContain(choice.silhouette, projection))));
    };
    let presented = presentWith(
      shuffled.map(() => presentationRandom.pick(PRESENTATION_ROTATIONS)),
    );
    for (let attempt = 0; attempt < 5 && !presentedDistractorsAreSafe(presented); attempt += 1) {
      presented = attempt < 4
        ? presentWith(shuffled.map(() => presentationRandom.pick(PRESENTATION_ROTATIONS)))
        // Final fallback: the exact admission-proven presentation.
        : presentWith(shuffled.map(() => 0));
    }
    const correctPresented = presented.find(({ isCorrect }) => isCorrect)!;
    const targetFingerprint = correctPresented.fingerprint;
    const sections = presented.map(({ silhouette }) => silhouette);
    // One shared viewBox for prompt + choices: a single model-unit-to-display
    // scale for the whole question (audit P0-4).
    const viewBox = sharedApertureViewBox(sections, [pictorialView.bounds, pictorialFaces.bounds]);
    const pictorialSvg = renderAperturePictorial(pictorialView, {
      faces: pictorialFaces,
      viewBox,
    });
    const choices: ApertureChoice[] = presented.map((choice, index) => {
      const common = {
        id: `choice-${index}`,
        silhouette: choice.silhouette,
        fingerprint: choice.fingerprint,
        svg: renderApertureChoice(choice.silhouette, viewBox, String.fromCharCode(65 + index)),
      };
      return choice.reason === undefined
        ? common
        : { ...common, distractorReason: choice.reason };
    });
    const correctChoiceIndex = presented.findIndex(({ isCorrect }) => isCorrect);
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
    // Base + N features: provenance[0] is the base body. A shaped base
    // (L/T prism with no further operations) still counts as one feature.
    const featureCount = Math.max(1, semanticFeatureCount - 1);
    const templateFamily = apertureTemplateFamily(objectTemplate.id);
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
      difficulty: difficultyFor(correctSilhouette, difficulty, semanticFeatureCount, featureCount),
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
        // Vocabulary statistics (batch 4): base+featureCount object from
        // this template family; distractorKinds aligns with choices
        // (null at the correct index).
        featureCount,
        templateFamily,
        distractorKinds: presented.map(({ kind }) => kind),
        // Entry direction of the correct aperture, inversion included,
        // and its in-plane presentation rotation.
        entryDirection: target.direction,
        inversion: target.inversion,
        correctPresentationRotationDegrees: correctPresented.rotation,
        modelTier: templateFamily === "advanced"
          ? "golden-complex-v3"
          : templateFamily === "keyhole"
            ? "keyhole-v4"
            : templateFamily === "rich"
              ? "rich-v2"
              : "legacy-v1",
        mode: "principal-projection-exact-fit-v3",
        principalProjectionCount: uniquePrincipal.length,
        // Azimuth spin (degrees about +Z) applied to the pictorial frame,
        // drawn from the decisive-visible spins; pictorialInverted marks
        // an upside-down presentation. See selectPictorialPresentation.
        pictorialSpin,
        pictorialInverted: pictorial.inverted,
        pictorialDecisiveVisibility: pictorial.decisiveVisibility,
        pictorialOverallVisibility: pictorial.overallVisibility,
        pictorialCamera: "isometric-spin-selected-v4",
        pictorialSubdivisions: PICTORIAL_SUBDIVISIONS,
        // Shared display-scale contract: identical viewBox on prompt and
        // choices, 1 SVG unit = 1 model unit (see render.ts).
        displayScale: APERTURE_DISPLAY_SCALE,
        sharedViewBox: viewBox,
        objectFamily: templateFamily,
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
      const details = validation.checks
        .filter(({ passed }) => !passed)
        .map(({ id, details: checkDetails }) => `${id}=${JSON.stringify(checkDetails)}`)
        .join(" ");
      throw new Error(
        `Rejected aperture question: ${failures.join(", ")} `
        + `(template=${objectTemplate.id}, kinds=${JSON.stringify(baseQuestion.metadata.distractorKinds)}, ${details})`,
      );
    }
    return {
      ...baseQuestion,
      validation: { passed: true, checks: validation.checks },
    };
  }
}

export const createApertureGenerator = async (): Promise<ApertureGenerator> =>
  new ApertureGenerator(await createManifoldKernel());
