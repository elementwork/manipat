import {
  canonicalStringify,
  ENGINE_VERSION,
  QUESTION_SCHEMA_VERSION,
  createRandomSource,
  fingerprint64,
  type JsonValue,
  deriveDifficultyScore,
  difficultyRamp,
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
import {
  TFE_DIFFICULTY_SPECS,
  tfeViewLineMetrics,
  type TfeDifficultyBand,
  type TfeDifficultyComponents,
} from "./difficulty.js";
import { generateTfeDistractorsWithStats } from "./distractors.js";
import { TFE_DISPLAY_SCALE, renderTfeView, sharedTfeViewBox } from "./render.js";
import type {
  TfeChoice,
  TfeDistractorMutation,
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
 * Template metadata for pool weighting (batch 5): feature count
 * (provenance operations beyond the base) and cylinder vocabulary per
 * template, measured from the object-generator banks. The emitted
 * question records its actual feature count/kinds from provenance;
 * this table only shapes the sampling distribution. Unknown templates
 * default to 2 features, no cylinder.
 */
export const TFE_TEMPLATE_METADATA: Readonly<
  Record<string, { readonly featureCount: number; readonly cylinder: boolean }>
> = {
  "TFE01-stepped-corner": { featureCount: 2, cylinder: false },
  "TFE02-top-front-pocket": { featureCount: 1, cylinder: false },
  "TFE03-bridge": { featureCount: 2, cylinder: false },
  "TFE04-terrace": { featureCount: 2, cylinder: false },
  "TFE05-corner-notch": { featureCount: 1, cylinder: false },
  "TFE06-crossing-ribs": { featureCount: 2, cylinder: false },
  "TFE15-cylinder-boss-block": { featureCount: 2, cylinder: true },
  "TFE16-through-hole-block": { featureCount: 2, cylinder: true },
  "TFE17-wedge-block": { featureCount: 2, cylinder: false },
  "TFE18-rounded-edge-block": { featureCount: 2, cylinder: false },
  "TFE07-gabled-pocket-rib": { featureCount: 3, cylinder: false },
  "TFE08-chamfered-dual-recess": { featureCount: 3, cylinder: false },
  "TFE09-stepped-undercut-bridge": { featureCount: 4, cylinder: false },
  "TFE10-asymmetric-saddle": { featureCount: 3, cylinder: false },
  "TFE11-tapered-tower-slot": { featureCount: 3, cylinder: false },
  "TFE12-crossed-ribs-dual-pocket": { featureCount: 4, cylinder: false },
  "TFE13-bore-and-step": { featureCount: 3, cylinder: true },
  "TFE14-roof-channel-tower": { featureCount: 3, cylinder: false },
  "TFE19-diagonal-plate-hole-boss": { featureCount: 3, cylinder: true },
  "TFE20-wedge-hole-boss-plate": { featureCount: 3, cylinder: true },
  "TFE21-rounded-edge-boss-pocket": { featureCount: 3, cylinder: true },
  "TFE22-horizontal-boss-hole-block": { featureCount: 3, cylinder: true },
  "TFE23-axial-hole-wedge-block": { featureCount: 3, cylinder: true },
  "TFE24-rounded-wedge-hole-block": { featureCount: 3, cylinder: true },
};

/** Foundation templates with curved/slanted vocabulary (batch 4). */
const CURVED_FOUNDATION_IDS = new Set([
  "TFE15-cylinder-boss-block",
  "TFE16-through-hole-block",
  "TFE17-wedge-block",
  "TFE18-rounded-edge-block",
]);

type TfeTemplate = typeof TFE_TEMPLATES[number];

/**
 * Weighted template pool for a band (repetitions = weight): family
 * weight (foundation / curved foundation / advanced) × cylinder
 * multiplier × feature-count weight, all from difficulty.ts. Feature
 * count and cylinder share therefore rise with band, band 5 keeps a
 * curved-foundation minority so logical line density stays controlled,
 * and band 4 vs 5 differ in cylinder multiplier and family mix as well
 * as in perturbation/mutation targets.
 */
export const tfeTemplatePoolFor = (
  difficulty: TfeDifficultyBand,
): readonly TfeTemplate[] => {
  const spec = TFE_DIFFICULTY_SPECS[difficulty];
  const weighted = (
    templates: readonly TfeTemplate[],
    familyWeight: number,
  ): TfeTemplate[] => templates.flatMap((template) => {
    const metadata = TFE_TEMPLATE_METADATA[template.id]
      ?? { featureCount: 2, cylinder: false };
    const featureWeight = spec.featureCountWeights[
      Math.min(metadata.featureCount, 4) - 1
    ] ?? 0;
    const repetitions = familyWeight
      * (metadata.cylinder ? spec.cylinderMultiplier : 1)
      * featureWeight;
    return Array.from({ length: repetitions }, () => template);
  });
  return [
    ...weighted(
      TFE_TEMPLATES.filter(({ id }) => !CURVED_FOUNDATION_IDS.has(id)),
      spec.foundationWeight,
    ),
    ...weighted(
      TFE_TEMPLATES.filter(({ id }) => CURVED_FOUNDATION_IDS.has(id)),
      spec.curvedFoundationWeight,
    ),
    ...weighted(TFE_ADVANCED_TEMPLATES, spec.advancedWeight),
  ];
};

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
    const spec = TFE_DIFFICULTY_SPECS[difficulty];
    // One object draw: template + parameters + views + missing-view
    // selection. Band 1 redraws (deterministically, from derived seeds)
    // when neither given view would show a dashed line, instead of
    // rejecting the seed: a hard rejection would fail ~17% of band-1
    // seeds whose objects have no hidden line in any view, while a
    // bounded redraw keeps the external rejection rate unchanged and
    // brings given-view dashed presence to near 100% (re-audit P2-11).
    // The final draw is accepted even if still dashed-free, and the
    // retry count is recorded in difficultyComponents.
    const drawObject = (attemptSeed: string) => {
      const random = createRandomSource(attemptSeed);
      const objectTemplate = random.fork("template").pick(tfeTemplatePoolFor(difficulty));
      onTemplatePicked(objectTemplate.id);
      const generated = objectTemplate.instantiate({
        kernel: this.#kernel,
        seed: attemptSeed,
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
      // Missing-view selection (batch 5): score each view against the
      // band's logical-line and hidden-ratio targets, with a strong
      // hidden-line bonus at band 1 (a band-1 question must still test
      // dashed lines) and enough jitter to keep the missing direction
      // balanced across front/top/end. Whether the chosen view actually
      // lands in both target ranges is recorded in difficultyComponents
      // (`missingViewTargetMet`) — never a silent fallback to an
      // off-target view. Atomic segment count is not used: it is not
      // comparable across drawings (difficulty.ts).
      const viewMetrics = Object.fromEntries(VIEW_NAMES.map((name) => [
        name,
        tfeViewLineMetrics(views[name]),
      ])) as Record<TfeViewName, ReturnType<typeof tfeViewLineMetrics>>;
      const missingRandom = random.fork("missing-view");
      const rangeDistance = (value: number, range: readonly [number, number]): number =>
        value < range[0] ? range[0] - value : value > range[1] ? value - range[1] : 0;
      const hiddenBonus = difficulty === 1 ? 2.6 : difficulty === 2 ? 1.4 : 0.8;
      // Given-view hidden lines (re-audit P2-11): at band 1 the two given
      // views were both solid-only in ~30% of questions, so the dashed-line
      // convention was never demonstrated before the choices. Prefer a
      // missing view that leaves at least one dashed line among the given
      // views, on top of preferring a missing view that itself has one.
      const givenHiddenBonus = difficulty === 1 ? 4.5 : difficulty === 2 ? 2 : 1;
      // Direction prior offsetting measured view-statistic bias (the end
      // view carries hidden lines far more often at band 1, the top view
      // scores lowest at band 4), so the missing direction stays roughly
      // balanced across front/top/end instead of collapsing to one view.
      const directionBias: Record<TfeViewName, number> = {
        1: { front: -0.2, top: 1.0, end: 0 },
        2: { front: 0, top: 0.1, end: 0 },
        3: { front: 0, top: 0.1, end: 0 },
        4: { front: 0, top: 0.5, end: 0 },
        5: { front: 0, top: 0.5, end: 0 },
      }[difficulty];
      const scoredViews = VIEW_NAMES.map((name) => {
        const metrics = viewMetrics[name];
        const aboveRange = Math.max(0, metrics.logicalTotal - spec.logicalLineRange[1]);
        const givenHidden = VIEW_NAMES
          .filter((other) => other !== name)
          .reduce((sum, other) => sum + viewMetrics[other].atomicHidden, 0);
        const score = -rangeDistance(metrics.logicalTotal, spec.logicalLineRange) * 0.7
          - aboveRange * 1.3
          - rangeDistance(metrics.hiddenLineRatio, spec.hiddenLineRatioRange) * 4
          + (metrics.atomicHidden >= 1 ? hiddenBonus : 0)
          + (givenHidden >= 1 ? givenHiddenBonus : 0)
          + directionBias[name]
          + missingRandom.float(0, difficulty === 1 ? 1.6 : 3.2);
        return { name, score, givenHidden };
      }).sort((a, b) => b.score - a.score);
      const missingView = scoredViews[0]!.name;
      const correct = views[missingView];
      const correctMetrics = viewMetrics[missingView];
      const missingViewTargetMet =
        rangeDistance(correctMetrics.logicalTotal, spec.logicalLineRange) === 0
        && rangeDistance(correctMetrics.hiddenLineRatio, spec.hiddenLineRatioRange) === 0
        && correctMetrics.atomicHidden >= 1;
      const givenNames = VIEW_NAMES.filter((name) => name !== missingView);
      const givenHiddenLineCount = scoredViews[0]!.givenHidden;
      return {
        random,
        objectTemplate,
        generated,
        normalizedResult,
        views,
        viewMetrics,
        missingView,
        correct,
        correctMetrics,
        missingViewTargetMet,
        givenNames,
        givenHiddenLineCount,
      };
    };
    const maxDraws = difficulty === 1 ? 8 : 1;
    let drawn = drawObject(seed);
    let givenHiddenRetryCount = 0;
    while (drawn.givenHiddenLineCount === 0 && givenHiddenRetryCount + 1 < maxDraws) {
      givenHiddenRetryCount += 1;
      drawn = drawObject(`${seed}#given-hidden-retry-${givenHiddenRetryCount}`);
    }
    const {
      random,
      objectTemplate,
      generated,
      normalizedResult,
      views,
      missingView,
      correct,
      correctMetrics,
      missingViewTargetMet,
      givenNames,
      givenHiddenLineCount,
    } = drawn;
    // Distractor admission (batch 2): only candidates the independent
    // solver proves inconsistent with these given views are emitted.
    const { distractors, admission: distractorAdmission } =
      generateTfeDistractorsWithStats(correct, {
        givenViews: givenNames.map((name) => ({ name, view: views[name] })),
        missingView,
      }, {
        difficulty,
        random: random.fork("distractors"),
      });
    const rawChoices = random.fork("choice-order").shuffle([
      {
        view: correct,
        mutation: null as TfeDistractorMutation | null,
        perturbationPct: null as number | null,
        lineCountDiff: null as number | null,
      },
      ...distractors.map((distractor) => ({
        view: distractor.view,
        mutation: distractor.mutation as TfeDistractorMutation | null,
        perturbationPct: distractor.perturbationPct,
        lineCountDiff: distractor.lineCountDiff as number | null,
      })),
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
      return choice.mutation === null || choice.mutation === undefined
        ? common
        : { ...common, mutation: choice.mutation };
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
    const featureCount = Math.max(1, semanticFeatureCount - 1);
    const featureKinds = tfeFeatureKinds(generated.recipe.operations);
    const isAdvanced = TFE_ADVANCED_TEMPLATES.some(({ id }) => id === objectTemplate.id);
    const cylinder = hasCylinderFeature(featureKinds);
    const frequencyMax = (values: readonly number[]): number => {
      const counts = new Map<string, number>();
      for (const value of values) {
        const key = value.toFixed(2);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return Math.max(...counts.values());
    };
    const difficultyComponents: TfeDifficultyComponents = {
      band: difficulty,
      featureCount,
      hasCylinderFeature: cylinder,
      perturbationBandPct: spec.perturbationPctRange,
      mutationKinds: rawChoices.map(({ mutation }) => mutation),
      mutationPerturbationPcts: rawChoices.map(({ perturbationPct }) => perturbationPct),
      logicalLineCount: correctMetrics.logicalTotal,
      logicalVisibleLines: correctMetrics.logicalVisible,
      logicalHiddenLines: correctMetrics.logicalHidden,
      atomicLineCount: correctMetrics.atomicTotal,
      hiddenLineRatio: correctMetrics.hiddenLineRatio,
      logicalLineRange: spec.logicalLineRange,
      hiddenLineRatioRange: spec.hiddenLineRatioRange,
      lineCountDiffs: rawChoices.map(({ lineCountDiff }) => lineCountDiff),
      missingView,
      missingViewTargetMet,
      givenHiddenLineCount,
      givenHiddenRetryCount,
      dimensionDistractorCount: rawChoices.filter(
        ({ mutation }) => mutation === "dimension-change",
      ).length,
      sizeFrequencyMax: Math.max(
        frequencyMax(rawChoices.map(({ view }) =>
          view.bounds.max[0] - view.bounds.min[0])),
        frequencyMax(rawChoices.map(({ view }) =>
          view.bounds.max[1] - view.bounds.min[1])),
      ),
      lineCountFrequencyMax: frequencyMax(
        rawChoices.map(({ lineCountDiff }) =>
          correctMetrics.logicalTotal + (lineCountDiff ?? 0)),
      ),
    };
    const perturbationValues = rawChoices
      .map(({ perturbationPct }) => perturbationPct)
      .filter((value): value is number => value !== null)
      .sort((a, b) => a - b);
    const medianPerturbationPct = perturbationValues.length === 0
      ? spec.perturbationPctRange[0]
      : perturbationValues[Math.floor(perturbationValues.length / 2)]!;
    // Difficulty from comparable components (batch 5): feature count,
    // logical lines, hidden share, cylinder vocabulary and mutation
    // subtlety — not atomic segment counts.
    // Score derived from measured components; smaller perturbation =
    // harder. Not the band label (re-audit P2-15).
    const difficultyScore = deriveDifficultyScore([
      { value: difficultyRamp(featureCount, 1, 6) },
      { value: difficultyRamp(correctMetrics.logicalTotal, 6, 40), weight: 2 },
      { value: correctMetrics.hiddenLineRatio },
      { value: cylinder ? 1 : 0 },
      { value: 1 - difficultyRamp(medianPerturbationPct, 0, 20) },
    ]);
    const base: TfeQuestion = {
      id: `tfe-${fingerprint64(`${seed}:${difficulty}:${recipeFingerprint}:${missingView}`)}`, // batch 6: seed+band in id (same seed D4/D5 must not collide)
      engineVersion: ENGINE_VERSION,
    schemaVersion: QUESTION_SCHEMA_VERSION,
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
        ...difficultyScore,
        band: difficulty,
        components: {
          visibleLines: correct.visible.length,
          hiddenLines: correct.hidden.length,
          requestedBand: difficulty,
          semanticFeatureCount,
          featureCount,
          logicalLineCount: correctMetrics.logicalTotal,
          logicalHiddenLines: correctMetrics.logicalHidden,
          hiddenLineRatioPct: correctMetrics.hiddenLineRatio * 100,
          medianPerturbationPct,
          hasCylinderFeature: cylinder ? 1 : 0,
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
        featureCount,
        featureKinds,
        hasCylinderFeature: cylinder,
        distractorAdmission,
        targetInformation: information(correct),
        totalProjectionInformation: totalInformation,
        projectionSubdivisions: TFE_SUBDIVISIONS,
        distractorModel: "missing-view-semantic-v6-feature-mutations",
        // Batch-5 difficulty contract record (see difficulty.ts).
        difficultyComponents,
        // Shared display-scale contract: identical viewBox on given views
        // and choices, 1 SVG unit = 1 model unit (see render.ts).
        displayScale: TFE_DISPLAY_SCALE,
        sharedViewBox: viewBox,
      },
    };
    const validation = validateTfeQuestion(base);
    if (!validation.passed) {
      const failures = validation.checks.filter(({ passed }) => !passed);
      throw new Error(
        `Rejected TFE question: ${failures.map(({ id }) => id).join(", ")} `
        + failures.map(({ id, details }) => `${id}=${JSON.stringify(details)}`).join(" "),
      );
    }
    return { ...base, validation: { passed: true, checks: validation.checks } };
  }
}

export const createTfeGenerator = async (): Promise<TfeGenerator> =>
  new TfeGenerator(await createManifoldKernel());
