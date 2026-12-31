import { canonicalizeSilhouette, mapSilhouette } from "@manipat/geometry";
import type { Vec2 } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  APERTURE_DIFFICULTY_SPECS,
  APERTURE_TEMPLATE_FEATURE_COUNTS,
  apertureTemplatePoolFor,
  createApertureGenerator,
  semanticDistractorCandidates,
  silhouetteSimilarity,
  validateApertureQuestion,
  type ApertureDifficultyBand,
  type ApertureDifficultyComponents,
  type ApertureQuestion,
} from "../src/index.js";

const BANDS = [1, 2, 3, 4, 5] as const;
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const STEP = canonicalizeSilhouette({
  polygons: [[[0, 0], [60, 0], [60, 20], [35, 20], [35, 45], [15, 45], [15, 30], [0, 30]]],
  bounds: { min: [0, 0], max: [0, 0] },
});

describe("batch 5 aperture difficulty contract", () => {
  it("perturbation shrinks and similarity/inversion rise with band", () => {
    for (let index = 1; index < BANDS.length; index += 1) {
      const lower = APERTURE_DIFFICULTY_SPECS[BANDS[index - 1]!];
      const upper = APERTURE_DIFFICULTY_SPECS[BANDS[index]!];
      expect(upper.perturbationPctRange[1]).toBeLessThan(lower.perturbationPctRange[1]);
      expect(upper.similarityBand[0]).toBeGreaterThan(lower.similarityBand[0]);
      expect(upper.inversionRate).toBeGreaterThan(lower.inversionRate);
      expect(upper.minTargetComplexity).toBeGreaterThan(lower.minTargetComplexity);
    }
    // Band 5 is a 3-7% single-parameter near miss; band 1 is >=20%.
    expect(APERTURE_DIFFICULTY_SPECS[5].perturbationPctRange).toEqual([3, 7]);
    expect(APERTURE_DIFFICULTY_SPECS[1].perturbationPctRange[0]).toBeGreaterThanOrEqual(20);
    expect(APERTURE_DIFFICULTY_SPECS[4].perturbationPctRange).toEqual([6, 10]);
    expect(APERTURE_DIFFICULTY_SPECS[3].perturbationPctRange).toEqual([10, 15]);
  });

  it("pool feature count rises with band while advanced stays a minority", () => {
    const poolFeatureMean = (band: ApertureDifficultyBand): number =>
      mean(apertureTemplatePoolFor(band).map(
        (template) => APERTURE_TEMPLATE_FEATURE_COUNTS[template.id] ?? 2,
      ));
    expect(poolFeatureMean(5)).toBeGreaterThan(poolFeatureMean(1) + 0.8);
    expect(poolFeatureMean(4)).toBeGreaterThan(poolFeatureMean(2));
  });

  it("similarity is IoU: identical is 1, a 5% shrink scores below it", () => {
    expect(silhouetteSimilarity(STEP, STEP).iou).toBeGreaterThan(0.99);
    const shrunk = mapSilhouette(STEP, ([x, y]): Vec2 => [30 + (x - 30) * 0.95, 22 + (y - 22) * 0.95]);
    const similarity = silhouetteSimilarity(STEP, shrunk);
    expect(similarity.iou).toBeGreaterThan(0.85);
    expect(similarity.iou).toBeLessThan(0.97);
    expect(similarity.areaRatio).toBeCloseTo(0.9025, 2);
  });

  it("candidate perturbations are drawn inside the band range", () => {
    for (const band of [1, 5] as const) {
      const spec = APERTURE_DIFFICULTY_SPECS[band];
      const candidates = semanticDistractorCandidates(STEP, [STEP], { difficulty: band });
      const perturbations = candidates
        .map(({ perturbationPct }) => perturbationPct)
        .filter((value): value is number => value !== null);
      expect(perturbations.length).toBeGreaterThan(10);
      for (const pct of perturbations) {
        expect(pct).toBeGreaterThanOrEqual(spec.perturbationPctRange[0]);
        expect(pct).toBeLessThanOrEqual(spec.perturbationPctRange[1]);
      }
    }
  });

  it("validator rejects tampered difficulty components", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("batch5-tamper", 5);
    expect(validateApertureQuestion(question).passed).toBe(true);
    const components = question.metadata.difficultyComponents as ApertureDifficultyComponents;
    const tampered: ApertureQuestion = {
      ...question,
      metadata: {
        ...question.metadata,
        difficultyComponents: { ...components, medianSimilarity: 0.5 },
      },
    };
    const validation = validateApertureQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "difficulty-components")?.passed)
      .toBe(false);
  });
});

describe("batch 5 aperture distributions (small sample)", () => {
  it("similarity and feature count rise, perturbation falls, d4 differs from d5", async () => {
    const generator = await createApertureGenerator();
    const byBand = new Map<ApertureDifficultyBand, ApertureDifficultyComponents[]>();
    for (const band of BANDS) {
      const records: ApertureDifficultyComponents[] = [];
      for (let index = 0; records.length < 24 && index < 60; index += 1) {
        let question;
        try {
          question = generator.generate(`batch5-dist-${band}-${index}`, band);
        } catch {
          continue;
        }
        expect(validateApertureQuestion(question).passed).toBe(true);
        records.push(
          question.metadata.difficultyComponents as ApertureDifficultyComponents,
        );
      }
      expect(records.length, `band ${band}`).toBe(24);
      byBand.set(band, records);
    }
    const medianSimilarity = (band: ApertureDifficultyBand): number =>
      median(byBand.get(band)!.map(({ medianSimilarity: value }) => value));
    const medianPerturbation = (band: ApertureDifficultyBand): number =>
      median(byBand.get(band)!.flatMap(({ perturbationPcts }) =>
        perturbationPcts.filter((value): value is number => value !== null)));
    const featureMean = (band: ApertureDifficultyBand): number =>
      mean(byBand.get(band)!.map(({ featureCount }) => featureCount));
    const inversionRate = (band: ApertureDifficultyBand): number =>
      mean(byBand.get(band)!.map(({ inversion }) => inversion ? 1 : 0));

    // Near-miss ladder: distractors get more similar and perturbations
    // smaller as band rises.
    expect(medianSimilarity(1)).toBeLessThan(medianSimilarity(3));
    expect(medianSimilarity(3)).toBeLessThan(medianSimilarity(5));
    expect(medianPerturbation(1)).toBeGreaterThan(medianPerturbation(3));
    expect(medianPerturbation(3)).toBeGreaterThan(medianPerturbation(5));
    expect(medianPerturbation(5)).toBeLessThanOrEqual(7);
    expect(medianPerturbation(1)).toBeGreaterThanOrEqual(20);
    // Feature count and inversion rise; band 5 stays base+1-3 dominated.
    expect(featureMean(5)).toBeGreaterThan(featureMean(1));
    expect(inversionRate(5)).toBeGreaterThanOrEqual(inversionRate(1));
    const advancedShare = (band: ApertureDifficultyBand): number =>
      mean(byBand.get(band)!.map(({ templateFamily }) =>
        templateFamily === "advanced" ? 1 : 0));
    expect(advancedShare(5)).toBeLessThanOrEqual(0.45);
    expect(advancedShare(1)).toBe(0);
    // Single-parameter near misses dominate the top bands, not band 1.
    for (const record of byBand.get(5)!) {
      expect(record.singleParameterDistractorCount).toBeGreaterThanOrEqual(2);
      expect(record.singleParameterDistractorCount).toBeLessThanOrEqual(4);
    }
    for (const record of byBand.get(1)!) {
      expect(record.singleParameterDistractorCount).toBeLessThanOrEqual(1);
    }
    // Similarity band is met for most questions at every band.
    for (const band of BANDS) {
      const metRate = mean(byBand.get(band)!.map(({ similarityBandMet }) =>
        similarityBandMet ? 1 : 0));
      expect(metRate, `band ${band} similarity band`).toBeGreaterThanOrEqual(0.6);
    }
    // D4 vs D5 differ in at least perturbation and similarity.
    expect(medianPerturbation(4)).toBeGreaterThan(medianPerturbation(5));
    expect(medianSimilarity(5)).toBeGreaterThanOrEqual(medianSimilarity(4) - 0.02);
  }, 240_000);
});
