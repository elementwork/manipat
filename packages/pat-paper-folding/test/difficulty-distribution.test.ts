import { describe, expect, it } from "vitest";
import {
  PAPER_DIFFICULTY_SPECS,
  generatePaperFoldingQuestion,
  paperDistanceBandSatisfied,
  validatePaperFoldingQuestion,
  type PaperDifficultyBand,
  type PaperDifficultyComponents,
} from "../src/index.js";

/**
 * Batch-5 difficulty distribution: distractor distance bands, hole-count
 * ranges, semantic-error mutations, and a real D4/D5 distinction.
 * Deterministic seeds, small samples.
 */
const BANDS = [1, 2, 3, 4, 5] as const;
const SAMPLE = 50;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const componentsFor = (
  band: PaperDifficultyBand,
): readonly PaperDifficultyComponents[] =>
  Array.from({ length: SAMPLE }, (_, index) =>
    generatePaperFoldingQuestion(`batch5-dist-paper-d${band}-${index}`, band)
      .metadata.difficultyComponents as PaperDifficultyComponents);

describe("paper folding difficulty bands (batch 5)", () => {
  const byBand = new Map(BANDS.map((band) => [band, componentsFor(band)]));

  it("keeps every question inside its band contract", () => {
    for (const band of BANDS) {
      const spec = PAPER_DIFFICULTY_SPECS[band];
      for (const components of byBand.get(band)!) {
        expect(components.holeCount).toBeGreaterThanOrEqual(spec.targetHoleRange[0]);
        expect(components.holeCount).toBeLessThanOrEqual(spec.targetHoleRange[1]);
        expect(components.targetHoleRange).toEqual(spec.targetHoleRange);
        expect(components.distractorDistanceBand).toEqual(spec.distractorDistanceBand);
        expect(paperDistanceBandSatisfied(band, components.actualDistances)).toBe(true);
        expect(spec.foldCountWeights.some(([count]) =>
          count === components.foldCount)).toBe(true);
        expect(spec.punchCountWeights.some(([count]) =>
          count === components.punchCount)).toBe(true);
        // Semantic folding errors only — none of the old arbitrary
        // hole-edit mutation labels.
        for (const mutation of components.distractorMutations) {
          expect(mutation).not.toMatch(
            /^(missing-reflection|missing-two-reflections|extra-reflection|wrong-(horizontal|vertical|diagonal|anti-diagonal))$/u,
          );
        }
      }
    }
    // Band 5 hole count is controlled, never a full sheet.
    expect(Math.max(...byBand.get(5)!.map(({ holeCount }) => holeCount)))
      .toBeLessThanOrEqual(10);
  });

  it("moves distractor distances closer as difficulty rises", () => {
    const medians = BANDS.map((band) =>
      median(byBand.get(band)!.flatMap(({ actualDistances }) => actualDistances)));
    const means = BANDS.map((band) =>
      mean(byBand.get(band)!.flatMap(({ actualDistances }) => actualDistances)));
    for (let index = 1; index < BANDS.length; index += 1) {
      expect(medians[index]!).toBeLessThanOrEqual(medians[index - 1]!);
      expect(means[index]!).toBeLessThan(means[index - 1]!);
    }
    expect(medians[0]!).toBeGreaterThan(medians[4]!);
    // Band 1: mostly distance >= 4. Band 2: never closer than 3.
    const band1 = byBand.get(1)!.flatMap(({ actualDistances }) => actualDistances);
    expect(band1.filter((distance) => distance >= 4).length / band1.length)
      .toBeGreaterThanOrEqual(0.75);
    expect(Math.min(...byBand.get(2)!
      .flatMap(({ actualDistances }) => actualDistances))).toBeGreaterThanOrEqual(3);
  });

  it("produces real distance-1 near misses at band 5 only", () => {
    const band5 = byBand.get(5)!.flatMap(({ actualDistances }) => actualDistances);
    const distanceOneShare = band5.filter((distance) => distance === 1).length
      / band5.length;
    expect(distanceOneShare).toBeGreaterThan(0.05);
    expect(distanceOneShare).toBeLessThan(0.35);
    // Mostly exactly distance 2.
    expect(band5.filter((distance) => distance === 2).length / band5.length)
      .toBeGreaterThan(0.5);
    for (const band of [1, 2, 3, 4] as const) {
      expect(byBand.get(band)!
        .flatMap(({ actualDistances }) => actualDistances)
        .filter((distance) => distance === 1)).toHaveLength(0);
    }
  });

  it("distinguishes D4 from D5 on at least two axes", () => {
    const d4 = byBand.get(4)!;
    const d5 = byBand.get(5)!;
    const medianDistance = (rows: readonly PaperDifficultyComponents[]): number =>
      median(rows.flatMap(({ actualDistances }) => actualDistances));
    const specialRate = (rows: readonly PaperDifficultyComponents[]): number =>
      rows.filter(({ partialFoldCount, peelBackCount, halfHoleCount }) =>
        partialFoldCount + peelBackCount + halfHoleCount > 0).length / rows.length;
    const axes = [
      medianDistance(d5) < medianDistance(d4),
      specialRate(d5) > specialRate(d4),
      mean(d5.map(({ foldCount }) => foldCount))
        > mean(d4.map(({ foldCount }) => foldCount)),
    ];
    expect(axes.filter(Boolean).length).toBeGreaterThanOrEqual(2);
  });

  it("validator rejects tampered difficulty components", () => {
    const question = generatePaperFoldingQuestion("batch5-dist-paper-tamper", 5);
    const components = question.metadata
      .difficultyComponents as PaperDifficultyComponents;
    const tamperedDistances = {
      ...question,
      metadata: {
        ...question.metadata,
        difficultyComponents: { ...components, actualDistances: [2, 2, 2, 2] },
      },
    };
    expect(validatePaperFoldingQuestion(tamperedDistances).checks
      .find(({ id }) => id === "difficulty-components")?.passed).toBe(false);
    const tamperedHoles = {
      ...question,
      metadata: {
        ...question.metadata,
        difficultyComponents: { ...components, holeCount: 16 },
      },
    };
    expect(validatePaperFoldingQuestion(tamperedHoles).checks
      .find(({ id }) => id === "difficulty-components")?.passed).toBe(false);
  });
});
