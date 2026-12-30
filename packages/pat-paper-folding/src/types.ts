import type { PatQuestion, ValidationCheck, Vec2 } from "@manipat/core";

export interface FoldLine {
  readonly point: Vec2;
  readonly unitDirection: Vec2;
}

/**
 * How a fold selects the material it moves:
 * - `"full"`: every layer on the moving side of the line folds over.
 * - `"partial"`: only part of the sheet folds — the crease does not span the
 *   whole sheet (a corner diagonal, or a crease segment restricted by
 *   `extent`), so material on the moving side outside the segment stays put.
 * - `"peel-back"`: only the topmost layer at each position folds back, and
 *   only where another layer stays underneath (the flap created by an earlier
 *   fold is peeled back while the layers below it do not move). This is the
 *   layer-stack ("off fold" / fold-back) case: a punch afterwards pierces
 *   fewer layers where the flap was peeled away.
 */
export type FoldKind = "full" | "partial" | "peel-back";

/**
 * Crease-segment restriction for partial / peel-back folds: a point moves
 * only if its projection onto the fold line, measured along `unitDirection`
 * from `line.point`, lies within `[min, max]` (inclusive). Cell centers are
 * the points tested for layer movement, so an extent of `[0, 2]` on a
 * vertical crease folds the rows whose centers project into that range.
 */
export interface FoldExtent {
  readonly min: number;
  readonly max: number;
}

export interface FoldInstruction {
  readonly id: string;
  readonly line: FoldLine;
  readonly movingSide: -1 | 1;
  /** Defaults to `"full"` when absent (pre-batch-4 questions). */
  readonly kind?: FoldKind;
  /** Crease segment restriction; absent means the crease spans the sheet. */
  readonly extent?: FoldExtent;
}

export interface FoldTransform {
  readonly foldId: string;
  readonly reflected: boolean;
}

export interface PaperLayer {
  readonly id: string;
  readonly polygon: readonly Vec2[];
  readonly currentCenter: Vec2;
  readonly sourceCenter: Vec2;
  readonly transformHistory: readonly FoldTransform[];
  readonly depthOrder: number;
  readonly sourceLayerId: string;
}

export interface Punch {
  readonly id: string;
  readonly point: Vec2;
  readonly sourceLayerIds: readonly string[];
  /**
   * True when the punch is centered exactly on a fold line / folded edge, so
   * only a half-circle is punched while folded. Unfolding mirror-completes it
   * into a complete round hole; the final pattern never contains a half-hole
   * (user decision, 2026-12-30).
   */
  readonly halfHole?: boolean;
}

export interface FoldState {
  readonly layers: readonly PaperLayer[];
  readonly punches: readonly Punch[];
  readonly folds: readonly FoldInstruction[];
}

export interface PaperFoldingPrompt {
  readonly folds: readonly FoldInstruction[];
  readonly punches: readonly Vec2[];
  /**
   * One panel per stage, `folds.length + 2` in total: index 0 is the original
   * unfolded sheet, index k (1..folds.length) is the sheet after fold k
   * (a peel-back fold's panel is labelled as such), and the last panel shows
   * the punch(es) through the fully folded stack.
   */
  readonly stepSvgs: readonly string[];
}

export interface PaperFoldingChoice {
  /** Complete hole centers only — never half-holes, never on the sheet edge. */
  readonly holes: readonly Vec2[];
  readonly fingerprint: string;
  readonly svg: string;
  readonly mutation?: string;
}

export interface PaperFoldingExplanation {
  readonly type: "paper-folding";
  /** Number of prompt panels: original + one per fold + punch (`folds + 2`). */
  readonly panelCount: number;
  readonly unfoldOrder: readonly string[];
  readonly punchLayers: Readonly<Record<string, readonly string[]>>;
  readonly finalHoles: readonly Vec2[];
}

export type PaperFoldingQuestion = PatQuestion<
  PaperFoldingPrompt,
  PaperFoldingChoice,
  PaperFoldingExplanation,
  "paper-folding"
>;

export interface PaperFoldingValidationResult {
  readonly passed: boolean;
  readonly checks: readonly ValidationCheck[];
  readonly matchingChoiceIndices: readonly number[];
}
