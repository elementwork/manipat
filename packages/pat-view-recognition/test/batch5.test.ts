import type { Segment2 } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  TFE_DIFFICULTY_SPECS,
  TFE_TEMPLATE_METADATA,
  createTfeGenerator,
  tfeDistractorCandidates,
  tfeTemplatePoolFor,
  tfeViewLineMetrics,
  validateTfeQuestion,
  type TfeDifficultyBand,
  type TfeDifficultyComponents,
  type TfeQuestion,
} from "../src/index.js";

const BANDS = [1, 2, 3, 4, 5] as const;
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

describe("batch 5 TFE difficulty contract", () => {
  it("perturbation shrinks and mutation weights ladder with band", () => {
    for (let index = 1; index < BANDS.length; index += 1) {
      const lower = TFE_DIFFICULTY_SPECS[BANDS[index - 1]!];
      const upper = TFE_DIFFICULTY_SPECS[BANDS[index]!];
      expect(upper.perturbationPctRange[1]).toBeLessThan(lower.perturbationPctRange[1]);
      expect(upper.mutationWeights["wrong-projection"])
        .toBeLessThan(lower.mutationWeights["wrong-projection"]);
      expect(upper.mutationWeights["move-line"])
        .toBeGreaterThan(lower.mutationWeights["move-line"]);
      expect(upper.mutationWeights["visibility-flip"])
        .toBeGreaterThan(lower.mutationWeights["visibility-flip"]);
    }
    // D4 vs D5 differ in perturbation, cylinder multiplier and pool mix.
    expect(TFE_DIFFICULTY_SPECS[5].cylinderMultiplier)
      .toBeGreaterThan(TFE_DIFFICULTY_SPECS[4].cylinderMultiplier);
    expect(TFE_DIFFICULTY_SPECS[5].perturbationPctRange[1])
      .toBeLessThan(TFE_DIFFICULTY_SPECS[4].perturbationPctRange[1]);
  });

  it("pool cylinder share and feature count rise with band", () => {
    const cylinderShare = (band: TfeDifficultyBand): number => {
      const pool = tfeTemplatePoolFor(band);
      return pool.filter((template) =>
        TFE_TEMPLATE_METADATA[template.id]?.cylinder).length / pool.length;
    };
    const featureMean = (band: TfeDifficultyBand): number =>
      mean(tfeTemplatePoolFor(band).map(
        (template) => TFE_TEMPLATE_METADATA[template.id]?.featureCount ?? 2,
      ));
    expect(cylinderShare(5)).toBeGreaterThan(cylinderShare(1));
    expect(cylinderShare(5)).toBeGreaterThan(cylinderShare(4));
    expect(featureMean(5)).toBeGreaterThan(featureMean(1));
    expect(featureMean(4)).toBeGreaterThan(featureMean(2));
  });

  it("logical lines merge collinear pieces and circle chords", () => {
    const rectangle: Segment2[] = [
      { a: [0, 0], b: [50, 0] },
      { a: [50, 0], b: [100, 0] }, // collinear continuation of the base
      { a: [100, 0], b: [100, 60] },
      { a: [100, 60], b: [0, 60] },
      { a: [0, 60], b: [0, 0] },
    ];
    const circle: Segment2[] = Array.from({ length: 32 }, (_, index) => {
      const angle = (index / 32) * Math.PI * 2;
      const next = ((index + 1) / 32) * Math.PI * 2;
      return {
        a: [50 + Math.cos(angle) * 12, 30 + Math.sin(angle) * 12] as const,
        b: [50 + Math.cos(next) * 12, 30 + Math.sin(next) * 12] as const,
      };
    });
    const metrics = tfeViewLineMetrics({ visible: [...rectangle, ...circle], hidden: [] });
    expect(metrics.atomicTotal).toBe(37);
    // 4 rectangle sides (base merged) + 1 circle, not 37 atomic chords.
    expect(metrics.logicalTotal).toBe(5);
    expect(metrics.hiddenLineRatio).toBe(0);
  });

  it("candidate pool constructs all twelve mutation kinds", async () => {
    const generator = await createTfeGenerator();
    const kinds = new Set<string>();
    for (let index = 0; index < 60 && kinds.size < 12; index += 1) {
      let question;
      try {
        question = generator.generate(`batch5-kinds-${index}`, 5);
      } catch {
        continue;
      }
      const correct = question.choices[question.correctChoiceIndex]!.view;
      const candidates = tfeDistractorCandidates(
        correct,
        { givenViews: question.prompt.givenViews, missingView: question.prompt.missingView },
        { difficulty: 5 },
      );
      for (const candidate of candidates) kinds.add(candidate.mutation);
    }
    expect(kinds).toEqual(new Set([
      "wrong-projection",
      "move-line",
      "shorten-line",
      "visibility-flip",
      "mirror-view",
      "dimension-change",
      "add-edge",
      "delete-edge",
      "feature-kind-swap",
      "feature-swap",
      "feature-duplicate",
      "feature-flip-side",
    ]));
  }, 120_000);

  it("validator rejects tampered difficulty components", async () => {
    const generator = await createTfeGenerator();
    const question = generator.generate("batch5-tamper", 5);
    expect(validateTfeQuestion(question).passed).toBe(true);
    const components = question.metadata.difficultyComponents as TfeDifficultyComponents;
    const tampered: TfeQuestion = {
      ...question,
      metadata: {
        ...question.metadata,
        difficultyComponents: { ...components, logicalLineCount: components.logicalLineCount + 3 },
      },
    };
    const validation = validateTfeQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "difficulty-components")?.passed)
      .toBe(false);
  });
});

describe("batch 5 TFE distributions (small sample)", () => {
  it("all mutations occur, no majority crack, hidden/cylinder rise", async () => {
    const generator = await createTfeGenerator();
    const byBand = new Map<TfeDifficultyBand, TfeQuestion[]>();
    for (const band of BANDS) {
      const questions: TfeQuestion[] = [];
      for (let index = 0; questions.length < 24 && index < 60; index += 1) {
        let question;
        try {
          question = generator.generate(`batch5-dist-${band}-${index}`, band);
        } catch {
          continue;
        }
        expect(validateTfeQuestion(question).passed).toBe(true);
        questions.push(question);
      }
      expect(questions.length, `band ${band}`).toBe(24);
      byBand.set(band, questions);
    }
    const componentsOf = (band: TfeDifficultyBand): TfeDifficultyComponents[] =>
      byBand.get(band)!.map((question) =>
        question.metadata.difficultyComponents as TfeDifficultyComponents);

    // Mutation kinds are really produced across the bands, including
    // the semantic feature family at the top bands.
    const allMutations = new Set<string>();
    for (const band of BANDS) {
      for (const question of byBand.get(band)!) {
        for (const choice of question.choices) {
          if (choice.mutation !== undefined) allMutations.add(choice.mutation);
        }
      }
    }
    expect(allMutations.size).toBeGreaterThanOrEqual(10);
    expect([...allMutations].some((kind) => kind.startsWith("feature-"))).toBe(true);

    for (const band of BANDS) {
      for (const question of byBand.get(band)!) {
        const components = question.metadata.difficultyComponents as TfeDifficultyComponents;
        // Line counts within ±1; dimension distractors never lone
        // (majority-size crack elimination); no size/line frequency 3.
        for (const diff of components.lineCountDiffs) {
          if (diff !== null) expect(Math.abs(diff)).toBeLessThanOrEqual(1);
        }
        expect(components.dimensionDistractorCount).not.toBe(1);
        expect(components.sizeFrequencyMax).not.toBe(3);
        expect(components.lineCountFrequencyMax).not.toBe(3);
        // Perturbations inside the band range.
        const spec = TFE_DIFFICULTY_SPECS[band];
        for (const pct of components.mutationPerturbationPcts) {
          if (pct === null) continue;
          expect(pct).toBeGreaterThanOrEqual(spec.perturbationPctRange[0] - 0.6);
          expect(pct).toBeLessThanOrEqual(spec.perturbationPctRange[1] + 0.6);
        }
      }
    }

    const medianPerturbation = (band: TfeDifficultyBand): number =>
      median(componentsOf(band).flatMap(({ mutationPerturbationPcts }) =>
        mutationPerturbationPcts.filter((value): value is number => value !== null)));
    const featureMean = (band: TfeDifficultyBand): number =>
      mean(componentsOf(band).map(({ featureCount }) => featureCount));
    const cylinderShare = (band: TfeDifficultyBand): number =>
      mean(componentsOf(band).map(({ hasCylinderFeature }) => hasCylinderFeature ? 1 : 0));
    const hiddenPresentRate = (band: TfeDifficultyBand): number =>
      mean(byBand.get(band)!.map((question) =>
        question.choices[question.correctChoiceIndex]!.view.hidden.length > 0 ? 1 : 0));
    const logicalMedian = (band: TfeDifficultyBand): number =>
      median(componentsOf(band).map(({ logicalLineCount }) => logicalLineCount));

    expect(medianPerturbation(1)).toBeGreaterThan(medianPerturbation(3));
    expect(medianPerturbation(3)).toBeGreaterThan(medianPerturbation(5));
    expect(featureMean(5)).toBeGreaterThan(featureMean(1));
    expect(cylinderShare(5)).toBeGreaterThan(cylinderShare(1));
    // Band 1 still tests hidden lines often, and the top band almost
    // always; logical line density stays controlled at band 5.
    expect(hiddenPresentRate(1)).toBeGreaterThanOrEqual(0.4);
    // Re-audit P2-11: band-1 given views demonstrate dashed lines.
    const givenHiddenRate = mean(byBand.get(1)!.map((question) =>
      question.prompt.givenViews.some(({ view }) => view.hidden.length > 0) ? 1 : 0));
    expect(givenHiddenRate).toBeGreaterThanOrEqual(0.9);
    expect(hiddenPresentRate(5)).toBeGreaterThan(hiddenPresentRate(1));
    expect(logicalMedian(5)).toBeLessThanOrEqual(15);
    expect(logicalMedian(1)).toBeLessThanOrEqual(logicalMedian(5));

    // Missing direction is balanced in aggregate (no direction starved).
    const missingCounts = { front: 0, top: 0, end: 0 };
    for (const band of BANDS) {
      for (const question of byBand.get(band)!) {
        missingCounts[question.prompt.missingView] += 1;
      }
    }
    const total = BANDS.length * 24;
    for (const name of ["front", "top", "end"] as const) {
      expect(missingCounts[name] / total, `missing ${name}`).toBeGreaterThanOrEqual(0.18);
    }
  }, 240_000);
});
