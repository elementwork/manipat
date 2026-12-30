import {
  canonicalStringify,
  createRandomSource,
  fingerprint64,
  type JsonValue,
} from "@manipat/core";
import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  createManifoldKernel,
  createOrthographicView,
  normalizeSolid,
  validateGeometryQuality,
  type GeometryKernel,
  type OrthographicView,
  type ProjectionFrame,
} from "@manipat/geometry";
import { TFE_ADVANCED_TEMPLATES, TFE_TEMPLATES } from "@manipat/object-generator";
import { generateTfeDistractorsWithStats } from "./distractors.js";
import { TFE_DISPLAY_SCALE, renderTfeView, sharedTfeViewBox } from "./render.js";
import type {
  TfeChoice,
  TfeDiagram,
  TfeQuestion,
  TfeViewName,
} from "./types.js";
import { validateTfeQuestion } from "./validator.js";

const VIEW_FRAMES: Readonly<Record<TfeViewName, ProjectionFrame>> = {
  front: FRONT_FRAME,
  top: TOP_FRAME,
  end: RIGHT_END_FRAME,
};
const VIEW_NAMES = ["front", "top", "end"] as const;
const TFE_SUBDIVISIONS = 6;

/**
 * Semantic feature vocabulary of a generated solid, exposed in question
 * metadata as `featureKinds` so template-pool composition (in particular
 * the cylinder boss / through-hole share per difficulty band) is directly
 * measurable from emitted questions. Derived from recipe operation
 * semantic types; box bosses/steps keep their own kinds and never count
 * as cylinder features.
 */
export type TfeFeatureKind =
  | "body"
  | "step"
  | "pocket"
  | "notch"
  | "rib"
  | "bridge"
  | "pillar"
  | "slot"
  | "channel"
  | "recess"
  | "envelope"
  | "boss"
  | "cylinder-boss"
  | "cylinder-through-hole"
  | "wedge"
  | "rounded-edge"
  | "other";

const FEATURE_KIND_BY_SEMANTIC_TYPE: Readonly<Record<string, TfeFeatureKind>> = {
  body: "body",
  step: "step",
  "upper-step": "step",
  "offset-step": "step",
  pocket: "pocket",
  "front-pocket": "pocket",
  "side-pocket": "pocket",
  recess: "recess",
  "front-recess": "recess",
  "hidden-recess": "recess",
  notch: "notch",
  "top-edge-notch": "notch",
  rib: "rib",
  "transverse-rib": "rib",
  "long-rib": "rib",
  bridge: "bridge",
  pillar: "pillar",
  slot: "slot",
  channel: "channel",
  "top-channel": "channel",
  "gabled-envelope": "envelope",
  "chamfered-envelope": "envelope",
  "stepped-envelope": "envelope",
  "tapered-envelope": "envelope",
  "irregular-gabled-envelope": "envelope",
  "chamfered-body": "envelope",
  boss: "boss",
  "offset-boss": "boss",
  "offset-cap": "step",
  "offset-tower": "step",
  "rear-shoulder": "step",
  "top-recess": "recess",
  "cylinder-boss": "cylinder-boss",
  "through-hole": "cylinder-through-hole",
  "through-bore": "cylinder-through-hole",
  wedge: "wedge",
  "rounded-edge": "rounded-edge",
};

/** Feature kinds present in a recipe's operations, in operation order. */
export const tfeFeatureKinds = (
  operations: readonly { readonly semanticType?: string }[],
): readonly TfeFeatureKind[] => {
  const kinds: TfeFeatureKind[] = [];
  for (const { semanticType } of operations) {
    const kind = semanticType === undefined
      ? "other"
      : FEATURE_KIND_BY_SEMANTIC_TYPE[semanticType] ?? "other";
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return kinds;
};

export const hasCylinderFeature = (
  featureKinds: readonly TfeFeatureKind[],
): boolean => featureKinds.some(
  (kind) => kind === "cylinder-boss" || kind === "cylinder-through-hole",
);

/**
 * Generation accounting for one generator instance: attempts, accepted
 * and rejected seeds (rejection = the seed threw instead of emitting an
 * unproven question), broken down by template. Makes the rejection rate
 * measurable without re-running a sampling harness.
 */
export interface TfeGenerationStats {
  readonly attempts: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly rejectionRate: number;
  readonly acceptedByTemplate: Readonly<Record<string, number>>;
  readonly rejectedByTemplate: Readonly<Record<string, number>>;
}
const information = (view: OrthographicView): number => view.visible.length + view.hidden.length;

/**
 * Template pools by band (batch 4 vocabulary distribution). The
 * foundation pool has 10 templates, 4 of them curved/slanted
 * (cylinder boss, through-hole, wedge, rounded edge); the advanced pool
 * has 14, of which 7 carry a cylinder boss or through-hole and the rest
 * include wedge/rounded-edge composites. Expected cylinder-feature
 * share of emitted questions is therefore about 20% at d1 (40%
 * curved/slanted including wedge and rounded edge), 38% at d2, 42% at
 * d3 and 50% at d4/d5 (before rejection sampling), so the
 * curved vocabulary is present at every band and dominant at the top.
 */
const templatePoolFor = (difficulty: 1 | 2 | 3 | 4 | 5) => {
  switch (difficulty) {
    case 1:
      return TFE_TEMPLATES;
    case 2:
      return [...TFE_TEMPLATES, ...TFE_ADVANCED_TEMPLATES];
    case 3:
      return [...TFE_ADVANCED_TEMPLATES, ...TFE_ADVANCED_TEMPLATES, ...TFE_TEMPLATES];
    case 4:
    case 5:
      return TFE_ADVANCED_TEMPLATES;
    default:
      return difficulty satisfies never;
  }
};

const minimumInformationFor = (difficulty: 1 | 2 | 3 | 4 | 5): number => ({
  1: 4,
  2: 6,
  3: 7,
  4: 8,
  5: 9,
})[difficulty];

export class TfeGenerator {
  readonly #kernel: GeometryKernel;
  #attempts = 0;
  #accepted = 0;
  #rejected = 0;
  readonly #acceptedByTemplate = new Map<string, number>();
  readonly #rejectedByTemplate = new Map<string, number>();

  public constructor(kernel: GeometryKernel) {
    this.#kernel = kernel;
  }

  /** Snapshot of generation attempts/accepts/rejects for this instance. */
  public generationStats(): TfeGenerationStats {
    return {
      attempts: this.#attempts,
      accepted: this.#accepted,
      rejected: this.#rejected,
      rejectionRate: this.#attempts === 0 ? 0 : this.#rejected / this.#attempts,
      acceptedByTemplate: Object.fromEntries(this.#acceptedByTemplate),
      rejectedByTemplate: Object.fromEntries(this.#rejectedByTemplate),
    };
  }

  public generate(seed: string, difficulty: 1 | 2 | 3 | 4 | 5 = 3): TfeQuestion {
    this.#attempts += 1;
    let templateId: string | undefined;
    try {
      const question = this.#generateOnce(seed, difficulty, (id) => {
        templateId = id;
      });
      this.#accepted += 1;
      this.#acceptedByTemplate.set(
        question.templateId,
        (this.#acceptedByTemplate.get(question.templateId) ?? 0) + 1,
      );
      return question;
    } catch (error) {
      this.#rejected += 1;
      if (templateId !== undefined) {
        this.#rejectedByTemplate.set(
          templateId,
          (this.#rejectedByTemplate.get(templateId) ?? 0) + 1,
        );
      }
      throw error;
    }
  }

  #generateOnce(
    seed: string,
    difficulty: 1 | 2 | 3 | 4 | 5,
    onTemplatePicked: (templateId: string) => void,
  ): TfeQuestion {
    const random = createRandomSource(seed);
    const objectTemplate = random.fork("template").pick(templatePoolFor(difficulty));
    onTemplatePicked(objectTemplate.id);
    const generated = objectTemplate.instantiate({
      kernel: this.#kernel,
      seed,
      random: random.fork("parameters"),
    });
    using source = generated.solid;
    const quality = validateGeometryQuality(this.#kernel, source);
    if (!quality.passed) throw new Error(`Rejected TFE geometry: ${quality.errors.join(", ")}`);
    const normalizedResult = normalizeSolid(this.#kernel, source);
    using normalized = normalizedResult.solid;
    const mesh = this.#kernel.getMesh(normalized);
    const views = Object.fromEntries(VIEW_NAMES.map((name) => [
      name,
      createOrthographicView(mesh, VIEW_FRAMES[name], {
        subdivisions: TFE_SUBDIVISIONS,
        visibilityRule: "midpoint",
      }),
    ])) as Record<TfeViewName, OrthographicView>;
    const minimumSegments = minimumInformationFor(difficulty);
    const eligibleMissingViews = VIEW_NAMES.filter((name) => information(views[name]) >= minimumSegments);
    const rankedViews = [...VIEW_NAMES].sort((a, b) => information(views[b]) - information(views[a]));
    const missingPool = eligibleMissingViews.length > 0 ? eligibleMissingViews : rankedViews.slice(0, 1);
    const missingView = random.fork("missing-view").pick(missingPool);
    const correct = views[missingView];
    const givenNames = VIEW_NAMES.filter((name) => name !== missingView);
    // Distractor admission (batch 2): only candidates the independent
    // solver proves inconsistent with these given views are emitted.
    const { distractors, admission: distractorAdmission } =
      generateTfeDistractorsWithStats(correct, {
        givenViews: givenNames.map((name) => ({ name, view: views[name] })),
        missingView,
      });
    const rawChoices = random.fork("choice-order").shuffle([
      { view: correct },
      ...distractors,
    ]);
    // One shared viewBox for given views and choices together: a single
    // model-unit-to-display scale for the whole question, so dimensional
    // correspondence (and dimension-change distractors) can be judged
    // against the given views (audit P0-4).
    const viewBox = sharedTfeViewBox([
      ...givenNames.map((name) => views[name]),
      ...rawChoices.map(({ view }) => view),
    ]);
    const choices: TfeChoice[] = rawChoices.map((choice, index) => {
      const common = {
        name: missingView,
        view: choice.view,
        svg: renderTfeView(choice.view, viewBox, `Choice ${String.fromCharCode(65 + index)}`),
      };
      return "mutation" in choice ? { ...common, mutation: choice.mutation } : common;
    });
    const givenViews: TfeDiagram[] = givenNames.map((name) => ({
      name,
      view: views[name],
      svg: renderTfeView(views[name], viewBox, `${name} view`),
    }));
    const correctChoiceIndex = choices.findIndex(({ view }) => view.fingerprint === correct.fingerprint);
    const recipeFingerprint = fingerprint64(
      canonicalStringify(generated.recipe as unknown as JsonValue),
    );
    const totalInformation = VIEW_NAMES.reduce((sum, name) => sum + information(views[name]), 0);
    const semanticFeatureCount = generated.provenance.length;
    const featureKinds = tfeFeatureKinds(generated.recipe.operations);
    const isAdvanced = TFE_ADVANCED_TEMPLATES.some(({ id }) => id === objectTemplate.id);
    const base: TfeQuestion = {
      id: `tfe-${fingerprint64(`${recipeFingerprint}:${missingView}`)}`,
      engineVersion: "0.1.0",
      type: "view-recognition",
      seed,
      templateId: objectTemplate.id,
      templateVersion: objectTemplate.version,
      prompt: {
        recipe: generated.recipe,
        givenViews,
        missingView,
        targetFingerprint: correct.fingerprint,
      },
      choices,
      correctChoiceIndex,
      explanation: {
        type: "view-recognition",
        missingView,
        correctChoice: correctChoiceIndex,
        facts: [
          { axis: "width", correspondence: "front ↔ top" },
          { axis: "depth", correspondence: "top ↔ end" },
          { axis: "height", correspondence: "front ↔ end" },
        ],
        wrongChoices: Object.fromEntries(choices.flatMap((choice, index) =>
          choice.mutation === undefined ? [] : [[String(index), choice.mutation]])),
      },
      difficulty: {
        raw: difficulty * 10
          + correct.visible.length
          + correct.hidden.length * 1.5
          + semanticFeatureCount * 0.75,
        normalized: Math.min(1, (
          difficulty * 10
          + correct.visible.length
          + correct.hidden.length * 1.5
          + semanticFeatureCount * 0.75
        ) / 75),
        band: difficulty,
        components: {
          visibleLines: correct.visible.length,
          hiddenLines: correct.hidden.length,
          requestedBand: difficulty,
          semanticFeatureCount,
          totalProjectionInformation: totalInformation,
          curvedFeatureCount: featureKinds.filter((kind) =>
            kind === "cylinder-boss"
            || kind === "cylinder-through-hole"
            || kind === "wedge"
            || kind === "rounded-edge").length,
        },
      },
      validation: { passed: false, checks: [] },
      fingerprints: { recipe: recipeFingerprint, view: correct.fingerprint },
      metadata: {
        normalization: normalizedResult.transform,
        geometryFamily: isAdvanced
          ? "tfe-golden-complex-v3"
          : hasCylinderFeature(featureKinds)
            || featureKinds.includes("wedge")
            || featureKinds.includes("rounded-edge")
            ? "tfe-curved-vocabulary-v1"
            : "tfe-orthogonal-v2",
        modelTier: isAdvanced ? "golden-complex-v3" : "foundation-v2",
        semanticFeatureCount,
        featureKinds,
        hasCylinderFeature: hasCylinderFeature(featureKinds),
        distractorAdmission,
        targetInformation: information(correct),
        totalProjectionInformation: totalInformation,
        projectionSubdivisions: TFE_SUBDIVISIONS,
        distractorModel: "missing-view-semantic-v4-solver-admission",
        // Shared display-scale contract: identical viewBox on given views
        // and choices, 1 SVG unit = 1 model unit (see render.ts).
        displayScale: TFE_DISPLAY_SCALE,
        sharedViewBox: viewBox,
      },
    };
    const validation = validateTfeQuestion(base);
    if (!validation.passed) {
      throw new Error(`Rejected TFE question: ${validation.checks.filter(({ passed }) => !passed).map(({ id }) => id).join(", ")}`);
    }
    return { ...base, validation: { passed: true, checks: validation.checks } };
  }
}

export const createTfeGenerator = async (): Promise<TfeGenerator> =>
  new TfeGenerator(await createManifoldKernel());
