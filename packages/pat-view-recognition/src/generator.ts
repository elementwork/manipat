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
import { generateTfeDistractors } from "./distractors.js";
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
const information = (view: OrthographicView): number => view.visible.length + view.hidden.length;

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

  public constructor(kernel: GeometryKernel) {
    this.#kernel = kernel;
  }

  public generate(seed: string, difficulty: 1 | 2 | 3 | 4 | 5 = 3): TfeQuestion {
    const random = createRandomSource(seed);
    const objectTemplate = random.fork("template").pick(templatePoolFor(difficulty));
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
    const distractors = generateTfeDistractors(correct, {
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
        },
      },
      validation: { passed: false, checks: [] },
      fingerprints: { recipe: recipeFingerprint, view: correct.fingerprint },
      metadata: {
        normalization: normalizedResult.transform,
        geometryFamily: isAdvanced ? "tfe-golden-complex-v3" : "tfe-orthogonal-v2",
        modelTier: isAdvanced ? "golden-complex-v3" : "foundation-v2",
        semanticFeatureCount,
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
