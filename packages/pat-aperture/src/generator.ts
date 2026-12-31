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
  APERTURE_DIFFICULTY_SPECS,
  type ApertureDifficultyBand,
  type ApertureDifficultyComponents,
} from "./difficulty.js";
import {
  generateApertureDistractors,
  passesSilhouetteQualityFloor,
  principalProjectionClasses,
  silhouetteCentroid,
  silhouetteComplexity,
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
  options: { readonly invertedRate?: number } = {},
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
  // Upside-down presentation rate rises with band (difficulty.ts);
  // default preserves the batch-4 one-in-three rate.
  const inverted = random.float(0, 1) < (options.invertedRate ?? 1 / 3);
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
 * Vocabulary regression (batch 4, audit §6.1) plus batch-5 feature-count
 * ladder: the default pool is base+1–3-feature objects (keyhole bank
 * first, then legacy/rich families); the advanced bank's composites are
 * a minority at every band (0% at d1–d2, ≤20% of the pool at d3–d5,
 * asserted in tests via `apertureTemplatePoolFor`) instead of the
 * previous 100% at d4–d5. Within each family, templates are repeated
 * by a feature-count multiplier for the band, so mean feature count
 * rises with band while band 5 stays dominated by base+1–3 objects
 * (its extra difficulty comes from 3-7% near-miss distractors, the
 * similarity band, inversion rate and target complexity — see
 * difficulty.ts). Band 4 and 5 pools therefore differ in family mix
 * and feature multiplier, not just in a complexity threshold.
 */
export const APERTURE_POOL_FAMILY_WEIGHTS: Readonly<
  Record<ApertureDifficultyBand, Readonly<Record<ApertureTemplateFamily, number>>>
> = {
  1: { keyhole: 7, legacy: 2, rich: 1, advanced: 0 },
  2: { keyhole: 5, legacy: 1, rich: 2, advanced: 0 },
  3: { keyhole: 5, legacy: 1, rich: 2, advanced: 1 },
  4: { keyhole: 6, legacy: 0, rich: 2, advanced: 1 },
  5: { keyhole: 6, legacy: 0, rich: 2, advanced: 1 },
};

/**
 * Feature count (provenance operations beyond the base body) per
 * template, measured from the object-generator banks. Used only for
 * pool weighting; the emitted question records the actual count from
 * its own provenance. Unknown templates default to 2.
 */
export const APERTURE_TEMPLATE_FEATURE_COUNTS: Readonly<Record<string, number>> = {
  "K01-wedge-narrow-base": 1,
  "K02-wedge-base-tab": 2,
  "K03-plinth-cylinder-tab": 2,
  "K04-l-base-notch-boss": 2,
  "K05-slanted-roof-slot": 2,
  "K06-stepped-wedge-notch": 3,
  "T01-cuboid-notch": 1,
  "T02-cuboid-wedge": 1,
  "T03-cuboid-cylinder-boss": 1,
  "T04-cuboid-through-hole": 1,
  "T05-cuboid-slot": 1,
  "T06-stepped-block": 1,
  "T07-l-prism": 1,
  "T08-t-prism": 1,
  "T09-prism-boss": 1,
  "T10-cuboid-wedge-slot": 2,
  "A11-tiered-notched-block": 3,
  "A12-asymmetric-cross": 2,
  "A13-faceted-step": 1,
  "A14-forked-tower": 3,
  "A15-double-slot-step": 3,
  "A16-hollow-faceted-tier": 2,
  "A17-nested-faceted-boss": 2,
  "A18-faceted-wing-notch": 2,
  "A19-rounded-recess-slab": 3,
  "A20-compound-cylinder-tower": 4,
  "A21-tapered-faceted-crown": 3,
  "A22-staggered-rail-tabs": 5,
  "A23-arch-bridge-recess": 4,
  "A24-dual-pocket-tier": 4,
  "A25-faceted-fork-bridge": 4,
  "A26-mixed-prism-cylinder": 3,
};

/**
 * Pool repetition multiplier by template feature count and band.
 * Band 1 excludes 3+-feature templates; band 5 excludes 1-feature
 * templates and caps 4+-feature composites at the base multiplier so
 * advanced share stays controlled.
 */
const featureCountMultiplier = (
  difficulty: ApertureDifficultyBand,
  featureCount: number,
): number => {
  switch (difficulty) {
    case 1: return featureCount <= 1 ? 3 : featureCount === 2 ? 1 : 0;
    case 2: return featureCount <= 2 ? 2 : 1;
    case 3: return featureCount === 1 ? 1 : 2;
    case 4: return featureCount === 1 ? 0 : featureCount === 2 ? 2 : 3;
    case 5: return featureCount === 1 ? 0 : featureCount === 2 ? 1
      : featureCount === 3 ? 3 : 1;
    default: return difficulty satisfies never;
  }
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
  difficulty: ApertureDifficultyBand,
): readonly ApertureTemplate[] => {
  const weights = APERTURE_POOL_FAMILY_WEIGHTS[difficulty];
  return (Object.keys(FAMILY_BANKS) as ApertureTemplateFamily[]).flatMap((family) =>
    FAMILY_BANKS[family].flatMap((template) => {
      // The through-hole cuboid's silhouettes are plain rectangles
      // (complexity 4): below the band-2+ target floor, so it would be
      // rejected on every seed. It remains a band-1 object.
      if (template.id === "T04-cuboid-through-hole" && difficulty >= 2) return [];
      const repetitions = weights[family]
        * featureCountMultiplier(
          difficulty,
          APERTURE_TEMPLATE_FEATURE_COUNTS[template.id] ?? 2,
        );
      return Array.from({ length: repetitions }, () => template);
    }));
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

// Shared with the validator; collinear-cleaned so presentation
// rotation cannot change the measured complexity (see distractors.ts).
const projectionComplexity = silhouetteComplexity;

/**
 * Difficulty score from comparable components (batch 5): feature count,
 * target-outline complexity, distractor similarity (nearer = harder),
 * perturbation magnitude (smaller = harder) and entry-direction
 * inversion — not raw vertex counts, which are not comparable across
 * outline families.
 */
const difficultyFor = (
  silhouette: CanonicalSection2D,
  requestedBand: ApertureDifficultyBand,
  semanticFeatureCount: number,
  featureCount: number,
  medianSimilarity: number,
  medianPerturbationPct: number,
  inversion: boolean,
): ApertureQuestion["difficulty"] => {
  const concavities = silhouette.polygons.reduce(
    (sum, polygon) => sum + concavityCount(polygon),
    0,
  );
  const vertexCount = silhouette.polygons.reduce(
    (sum, polygon) => sum + polygon.length,
    0,
  );
  const complexity = projectionComplexity(silhouette);
  // Score derived from measured components only; the requested band is
  // the contract label, not a score term (re-audit P2-15).
  const score = deriveDifficultyScore([
    { value: difficultyRamp(featureCount, 0, 4) },
    { value: difficultyRamp(complexity, 0, 24) },
    { value: medianSimilarity, weight: 2 },
    { value: 1 - difficultyRamp(medianPerturbationPct, 0, 30) },
    { value: inversion ? 1 : 0 },
  ]);
  return {
    ...score,
    band: requestedBand,
    components: {
      requestedBand,
      concavityCount: concavities,
      vertexCount,
      projectionComplexity: complexity,
      semanticFeatureCount,
      featureCount,
      medianSimilarityPct: medianSimilarity * 100,
      medianPerturbationPct,
      inversion: inversion ? 1 : 0,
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

/**
 * In-plane presentation rotation about the area centroid. The centroid
 * is rotation-equivariant, so the validator can un-rotate a presented
 * choice by its recorded rotation (about its presented centroid) and
 * recompute distractor similarity in the pre-presentation frame.
 */
export const rotateSilhouette = (
  silhouette: CanonicalSection2D,
  degrees: number,
): CanonicalSection2D => {
  if (degrees === 0) return silhouette;
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const [cx, cy] = silhouetteCentroid(silhouette);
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

    const spec = APERTURE_DIFFICULTY_SPECS[difficulty];
    const complexCandidates = principal.filter(({ silhouette }) =>
      projectionComplexity(silhouette) >= spec.minTargetComplexity);
    // No silent complexity fallback (batch 5): if no principal
    // projection is complex enough for the band, the seed is rejected
    // instead of emitting an easier question labelled as this band.
    if (complexCandidates.length === 0) {
      throw new Error(
        `Rejected ${objectTemplate.id}: no principal projection reaches `
        + `band-${difficulty} target complexity ${spec.minTargetComplexity}`,
      );
    }
    // Prefer targets clearing the silhouette quality floor (no slit or
    // pure-rectangle correct outline) when the object offers one; whether
    // the chosen target clears it is recorded in difficultyComponents.
    const qualityCandidates = complexCandidates.filter(({ silhouette }) =>
      passesSilhouetteQualityFloor(silhouette));
    const basePool = qualityCandidates.length > 0 ? qualityCandidates : complexCandidates;
    // Entry-direction ladder: inversion (opposite-side entry) probability
    // rises with band. If the drawn category offers no complex target,
    // the other category is used and the fallback is recorded, not silent.
    const targetRandom = rootRandom.fork("target-projection");
    const wantInversion = targetRandom.float(0, 1) < spec.inversionRate;
    const categoryPool = basePool.filter(({ inversion }) => inversion === wantInversion);
    const entryDirectionFallback = categoryPool.length === 0;
    const target = targetRandom.pick(entryDirectionFallback ? basePool : categoryPool);
    const targetQualityFloorMet = passesSilhouetteQualityFloor(target.silhouette);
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
      { invertedRate: spec.pictorialInvertedRate },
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
        difficulty,
      },
    );
    const rawChoices = [
      {
        silhouette: correctSilhouette,
        fingerprint: silhouetteFingerprint(correctSilhouette),
        isCorrect: true,
        kind: null as string | null,
        reason: undefined as ApertureChoice["distractorReason"],
        similarity: null as number | null,
        perturbationPct: null as number | null,
        fallback: false,
      },
      ...distractors.map((distractor) => ({
        silhouette: distractor.silhouette,
        fingerprint: distractor.fingerprint,
        isCorrect: false,
        kind: distractor.kind as string | null,
        reason: distractor.reason as ApertureChoice["distractorReason"],
        similarity: distractor.similarity as number | null,
        perturbationPct: distractor.perturbationPct,
        fallback: distractor.fallback,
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
    let presentationRotationFallback = false;
    for (let attempt = 0; attempt < 5 && !presentedDistractorsAreSafe(presented); attempt += 1) {
      if (attempt < 4) {
        presented = presentWith(
          shuffled.map(() => presentationRandom.pick(PRESENTATION_ROTATIONS)),
        );
      } else {
        // Final fallback: the exact admission-proven presentation.
        // Recorded in difficultyComponents, never silent.
        presentationRotationFallback = true;
        presented = presentWith(shuffled.map(() => 0));
      }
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
    const questionId = `aperture-${fingerprint64(`${seed}:${difficulty}:${recipeFingerprint}:${orientationDegrees.join(",")}`)}`; // batch 6: seed+band in id (same seed D4/D5 must not collide)
    const semanticFeatureCount = generated.provenance.length;
    // Base + N features: provenance[0] is the base body. A shaped base
    // (L/T prism with no further operations) still counts as one feature.
    const featureCount = Math.max(1, semanticFeatureCount - 1);
    const templateFamily = apertureTemplateFamily(objectTemplate.id);
    // Batch-5 difficulty components: measured distractor similarities
    // (pre-presentation IoU), drawn perturbation percentages, and every
    // fallback flag, aligned with the presented choice order.
    const distractorSimilarities = presented.map(({ similarity }) => similarity);
    const sortedSimilarities = distractorSimilarities
      .filter((value): value is number => value !== null)
      .sort((a, b) => a - b);
    const medianSimilarity = sortedSimilarities.length === 0
      ? 0
      : (sortedSimilarities[1]! + sortedSimilarities[2]!) / 2;
    const perturbationPcts = presented.map(({ perturbationPct }) => perturbationPct);
    const sortedPerturbations = perturbationPcts
      .filter((value): value is number => value !== null)
      .sort((a, b) => a - b);
    const medianPerturbationPct = sortedPerturbations.length === 0
      ? spec.perturbationPctRange[0]
      : sortedPerturbations[Math.floor(sortedPerturbations.length / 2)]!;
    const difficultyComponents: ApertureDifficultyComponents = {
      band: difficulty,
      featureCount,
      templateFamily,
      perturbationBandPct: spec.perturbationPctRange,
      perturbationPcts,
      similarityBand: spec.similarityBand,
      distractorSimilarities,
      medianSimilarity,
      similarityBandMet: medianSimilarity >= spec.similarityBand[0]
        && medianSimilarity <= spec.similarityBand[1],
      singleParameterDistractorCount: presented.filter(
        ({ kind }) => kind === "single-parameter-proportion",
      ).length,
      fallbackDistractorCount: presented.filter(({ fallback }) => fallback).length,
      entryDirection: target.direction,
      inversion: target.inversion,
      entryDirectionFallback,
      targetComplexity: projectionComplexity(correctSilhouette),
      targetQualityFloorMet,
      presentationRotationDegrees: presented.map(({ rotation }) => rotation),
      presentationRotationFallback,
      pictorialInverted: pictorial.inverted,
    };
    const baseQuestion: ApertureQuestion = {
      id: questionId,
      engineVersion: ENGINE_VERSION,
      schemaVersion: QUESTION_SCHEMA_VERSION,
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
      difficulty: difficultyFor(
        correctSilhouette,
        difficulty,
        semanticFeatureCount,
        featureCount,
        medianSimilarity,
        medianPerturbationPct,
        target.inversion,
      ),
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
        // Batch-5 difficulty contract record (see difficulty.ts); the
        // validator recomputes similarities from the presented geometry
        // and band-checks perturbation percentages against it.
        difficultyComponents,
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
