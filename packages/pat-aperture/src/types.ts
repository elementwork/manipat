import type {
  PatQuestion,
  SolidRecipe,
  ValidationCheck,
  Vec3,
} from "@manipat/core";
import type { CanonicalSection2D } from "@manipat/geometry";

/**
 * Minimum length-weighted fraction of silhouette-defining ("decisive") edge
 * length that must be visible in the pictorial at the chosen spin. The
 * generator rejects seeds below this; the validator re-checks the recorded
 * measurement. See selectPictorialSpin in generator.ts for the proxy's limits.
 */
export const MIN_PICTORIAL_DECISIVE_VISIBILITY = 0.3;

/**
 * Silhouette quality floor (batch 4, audit §6.1: near-zero-width slits and
 * pure-rectangle distractors that can be eliminated at a glance). Every
 * distractor — and, by generator preference, the correct silhouette — must
 * clear these bounds; the validator asserts them for distractors.
 *
 * - Facing width: the narrowest corridor between two roughly parallel,
 *   overlapping boundary edges (slit walls, tab sides, notch walls, the gap
 *   between disjoint components), as a fraction of the silhouette diameter.
 *   Measured on 300 pre-batch-4 questions, ~5% of silhouettes fell below
 *   0.02 (fork/bridge slits); 0.03 rejects those while keeping ordinary
 *   base+1–3-feature outlines (median facing width ≈ 0.23 of diameter).
 * - Area ratio: silhouette area over bounding-box area. A thin diagonal
 *   sliver scores near 0; observed legitimate silhouettes score ≥ 0.31.
 * - Component area: no disjoint component may be a speck below this
 *   fraction of the total area.
 * - A pure rectangle (4 cleaned vertices, right angles) is never a valid
 *   distractor: it carries no feature information.
 */
export const MIN_SILHOUETTE_FACING_WIDTH_RATIO = 0.03;
export const MIN_SILHOUETTE_AREA_RATIO = 0.2;
export const MIN_SILHOUETTE_COMPONENT_AREA_RATIO = 0.01;

export type ApertureDistractorType =
  | "too-narrow"
  | "too-wide"
  | "missing-feature"
  | "extra-feature"
  | "wrong-concavity"
  | "wrong-position"
  | "wrong-projection"
  | "non-principal-silhouette";

/**
 * Semantic distractor families (batch 4). Recorded per choice in
 * `metadata.distractorKinds` (null at the correct index) and in each
 * distractor's `reason.details.kind`, so question sets can be audited for
 * family coverage. Rotation/mirror variants of the correct silhouette are
 * deliberately absent: under the 2026-12-30 equivalence decision they are
 * correct openings, never distractors.
 */
export type ApertureDistractorKind =
  /** A protrusion/tab the object does not have (on a slightly shrunk outline, see distractors.ts). */
  | "protrusion-added"
  /** A protrusion truncated away, or a concavity filled in. */
  | "protrusion-removed"
  /** A feature band shifted sideways relative to the rest of the outline. */
  | "feature-shift"
  /** Exactly one proportion parameter perturbed (base width, top width, overall width/height, protrusion length, notch depth). */
  | "single-parameter-proportion"
  /** The object's true silhouette from a non-principal axis, proven non-equivalent and non-containing. */
  | "non-principal-silhouette"
  /** Another principal projection at a wrong size. */
  | "wrong-projection"
  /** An added notch/concavity error. */
  | "concavity";

export interface ApertureDistractorReason {
  readonly type: ApertureDistractorType;
  readonly featureId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface ApertureChoice {
  readonly id: string;
  readonly silhouette: CanonicalSection2D;
  readonly fingerprint: string;
  readonly svg: string;
  readonly distractorReason?: ApertureDistractorReason;
}

export interface AperturePrompt {
  readonly recipe: SolidRecipe;
  readonly orientationDegrees: Vec3;
  readonly pictorialSvg: string;
  readonly targetSilhouetteFingerprint: string;
  readonly mesh: {
    readonly vertexCount: number;
    readonly triangleCount: number;
  };
}

export interface ApertureExplanation {
  readonly type: "aperture";
  readonly correctChoice: number;
  readonly facts: readonly {
    readonly featureId: string;
    readonly effect: string;
  }[];
  readonly wrongChoices: Readonly<Record<string, ApertureDistractorReason>>;
}

export type ApertureQuestion = PatQuestion<
  AperturePrompt,
  ApertureChoice,
  ApertureExplanation,
  "aperture"
>;

export interface ApertureValidationResult {
  readonly passed: boolean;
  readonly checks: readonly ValidationCheck[];
  readonly matchingChoiceIndices: readonly number[];
}
