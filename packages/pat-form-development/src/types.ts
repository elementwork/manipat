import type { PatQuestion, ValidationCheck, Vec2, Vec3 } from "@manipat/core";

/**
 * Face marking defined in face-local coordinates (batch 4).
 *
 * A pattern is attached to one logical face and its direction is anchored
 * to that face's own geometry, never to screen space:
 * - `shaded`: the whole face is shaded (orientation-free).
 * - `half-shaded`: the half of the face on the `anchorEdge` side of the
 *   centroid is shaded (a rectangular half on a quadrilateral face).
 * - `diagonal-shaded`: the half of the face containing `anchorVertex` is
 *   shaded (a triangular half on a quadrilateral face, split by the
 *   diagonal through the centroid toward that corner).
 * - `stripes`: graded parallel bands perpendicular to the
 *   centroid-to-`anchorVertex` axis; band widths grow toward the anchor,
 *   so the rendered image determines the direction.
 * - `dot`: one filled dot offset from the centroid toward `anchorVertex`.
 * - `label`: a number/letter glyph whose top points toward
 *   `anchorVertex`; the glyph itself is chiral, so a mirrored label is a
 *   different marking.
 *
 * `anchorVertex` / `anchorEdge` are indices into the stored vertex order
 * of the polygon/cycle that carries the pattern (net polygon order for a
 * net face, presented cycle order for a choice face; edge i runs from
 * vertex i to vertex i+1). Because the anchor names a vertex/edge of the
 * face itself, folding carries the marking rigidly with the face, and the
 * fold solver can judge identity, orientation, and chirality by comparing
 * anchor vertex identities under a folding assignment.
 */
export type FacePatternKind =
  | "shaded"
  | "half-shaded"
  | "diagonal-shaded"
  | "stripes"
  | "dot"
  | "label";

export interface FacePattern {
  readonly kind: FacePatternKind;
  /** Direction anchor: index of a face vertex in stored order. */
  readonly anchorVertex?: number;
  /** Direction anchor: index of a face edge in stored order. */
  readonly anchorEdge?: number;
  /** Glyph for `label` patterns (single number/letter character). */
  readonly label?: string;
}

/** True when the pattern's rendered image depends on its direction. */
export const isDirectionalPattern = (pattern: FacePattern): boolean =>
  pattern.kind !== "shaded";

export interface PolyFace {
  readonly id: string;
  readonly vertexIds: readonly number[];
  readonly label?: string;
  readonly pattern?: FacePattern;
}

export interface LogicalPolyhedron {
  readonly id:
    | "cube"
    | "triangular-prism"
    | "square-pyramid"
    | "trapezoidal-prism"
    | "house-prism"
    | "concave-composite"
    | `profile-${string}`;
  readonly vertices: readonly Vec3[];
  readonly faces: readonly PolyFace[];
}

export interface FaceAdjacency {
  readonly faceA: string;
  readonly faceB: string;
  readonly sharedVertexIds: readonly [number, number];
}

export interface NetFace {
  readonly faceId: string;
  readonly polygon: readonly Vec2[];
  readonly pattern?: FacePattern;
}

export interface NetConnection {
  readonly faceA: string;
  readonly faceB: string;
}

export interface PolyhedronNet {
  readonly polyhedronId: LogicalPolyhedron["id"];
  readonly faces: readonly NetFace[];
  readonly connections: readonly NetConnection[];
}

/**
 * One face of a presented choice solid, as drawn: an ordered vertex cycle
 * (counter-clockwise seen from outside the solid) plus the marking printed
 * on it. This is presentation geometry — the fold solver judges a choice
 * from its vertices and these faces, without assuming the prompt solid's
 * topology or face identities.
 */
export interface PresentedFace {
  readonly faceId: string;
  readonly vertexIds: readonly number[];
  readonly pattern?: FacePattern;
}

export interface FormDevelopmentPrompt {
  readonly polyhedron: LogicalPolyhedron;
  readonly net: PolyhedronNet;
  readonly svg: string;
  readonly targetFingerprint: string;
}

export interface FormDevelopmentChoice {
  readonly polyhedronId: LogicalPolyhedron["id"];
  /** Present on v2+ dimensional-geometry choices; v1 marking questions omit it. */
  readonly vertices?: readonly Vec3[];
  /**
   * Drawn faces with their markings (v4+). Pattern anchors index into each
   * presented cycle's stored order.
   */
  readonly presentedFaces?: readonly PresentedFace[];
  /** Presentation-only rotation around the vertical axis; solver truth ignores it. */
  readonly viewQuarterTurns?: 0 | 1 | 2 | 3;
  /**
   * Markings keyed by logical face id, mirroring `presentedFaces`
   * (anchors index into the presented cycle order). Retained for
   * consumers of the v1-v3 shape; the solver reads `presentedFaces`.
   */
  readonly patterns: Readonly<Record<string, FacePattern>>;
  readonly chirality: "original" | "mirrored";
  readonly fingerprint: string;
  readonly svg: string;
  readonly mutation?: string;
}

export interface FormDevelopmentExplanation {
  readonly type: "form-development";
  readonly adjacency: readonly FaceAdjacency[];
  readonly markedFaces: readonly string[];
  readonly chirality: "original";
}

export type FormDevelopmentQuestion = PatQuestion<
  FormDevelopmentPrompt,
  FormDevelopmentChoice,
  FormDevelopmentExplanation,
  "form-development"
>;

export interface FormDevelopmentValidationResult {
  readonly passed: boolean;
  readonly checks: readonly ValidationCheck[];
  readonly matchingChoiceIndices: readonly number[];
}
