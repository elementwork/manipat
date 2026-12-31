import type { PatQuestion, SolidRecipe, ValidationCheck } from "@manipat/core";
import type { OrthographicView } from "@manipat/geometry";

export type TfeViewName = "front" | "top" | "end";

export interface TfeDiagram {
  readonly name: TfeViewName;
  readonly view: OrthographicView;
  readonly svg: string;
}

export type TfeDistractorMutation =
  | "wrong-projection"
  | "move-line"
  | "shorten-line"
  | "visibility-flip"
  | "mirror-view"
  | "dimension-change"
  | "add-edge"
  | "delete-edge"
  // Semantic feature mutations (re-audit leftover 2): whole feature
  // groups (hole/boss circle, wall pair, box rectangle) transformed
  // the way published DAT examples build wrong answers.
  | "feature-kind-swap"
  | "feature-swap"
  | "feature-duplicate"
  | "feature-flip-side";

export interface TfeChoice extends TfeDiagram {
  readonly mutation?: TfeDistractorMutation;
}

export interface TfePrompt {
  readonly recipe: SolidRecipe;
  readonly givenViews: readonly TfeDiagram[];
  readonly missingView: TfeViewName;
  readonly targetFingerprint: string;
}

export interface TfeExplanation {
  readonly type: "view-recognition";
  readonly missingView: TfeViewName;
  readonly correctChoice: number;
  readonly facts: readonly {
    readonly axis: "width" | "depth" | "height";
    readonly correspondence: string;
  }[];
  readonly wrongChoices: Readonly<Record<string, TfeDistractorMutation>>;
}

export type TfeQuestion = PatQuestion<TfePrompt, TfeChoice, TfeExplanation, "view-recognition">;

/**
 * The information actually presented to a test taker: the two given views,
 * which view is missing, and each choice drawing's geometry. This is the
 * solver's entire input. Internal answer bookkeeping (stored target
 * identity, correct index, recipe, mutation labels) is deliberately not
 * part of this type, so the solver cannot read it even by accident.
 */
export interface TfePresentedView {
  readonly name: TfeViewName;
  readonly view: Pick<OrthographicView, "frame" | "visible" | "hidden" | "bounds">;
}

export interface TfePresentedQuestion {
  readonly givenViews: readonly TfePresentedView[];
  readonly missingView: TfeViewName;
  readonly choices: readonly TfePresentedView[];
}

/** Why a choice drawing cannot be the missing view of the given object. */
export type TfeInconsistencyKind =
  | "structure"
  | "extent-alignment"
  | "segment-correspondence"
  | "given-completeness"
  | "feature-status"
  | "no-orthogonal-solid";

export interface TfeInconsistency {
  readonly kind: TfeInconsistencyKind;
  readonly detail: string;
}

export interface TfeChoiceAnalysis {
  readonly consistent: boolean;
  readonly inconsistencies: readonly TfeInconsistency[];
}

export interface TfeValidationResult {
  readonly passed: boolean;
  readonly checks: readonly ValidationCheck[];
  readonly matchingChoiceIndices: readonly number[];
  readonly analyses: readonly TfeChoiceAnalysis[];
}
