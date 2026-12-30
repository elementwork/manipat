import { describe, expect, it } from "vitest";
import {
  FORM_DIFFICULTY_SPECS,
  generateFormDevelopmentQuestion,
  measureDeformationPct,
  validateFormDevelopmentQuestion,
  type FormDifficultyBand,
  type FormDifficultyComponents,
} from "../src/index.js";

/**
 * Batch-5 difficulty distribution: deformation percentage bands,
 * distractor-kind ladder, random orientation sets, and rising patterned
 * face count / family complexity. Deterministic seeds, small samples.
 */
const BANDS = [1, 2, 3, 4, 5] as const;
const SAMPLE = 30;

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
  band: FormDifficultyBand,
): readonly FormDifficultyComponents[] =>
  Array.from({ length: SAMPLE }, (_, index) =>
    generateFormDevelopmentQuestion(`batch5-dist-form-d${band}-${index}`, band)
      .metadata.difficultyComponents as FormDifficultyComponents);

describe("form development difficulty bands (batch 5)", () => {
  const byBand = new Map(BANDS.map((band) => [band, componentsFor(band)]));

  it("keeps deformation percentages inside the band, shrinking with difficulty", () => {
    const medians: number[] = [];
    for (const band of BANDS) {
      const [bandMin, bandMax] = FORM_DIFFICULTY_SPECS[band].deformationBandPct;
      const pcts = byBand.get(band)!.flatMap(({ deformationPcts }) => deformationPcts);
      expect(pcts.length).toBeGreaterThan(0);
      for (const pct of pcts) {
        expect(pct).toBeGreaterThanOrEqual(bandMin - 0.01);
        expect(pct).toBeLessThanOrEqual(bandMax + 0.01);
      }
      medians.push(median(pcts));
    }
    for (let index = 1; index < BANDS.length; index += 1) {
      expect(medians[index]!).toBeLessThan(medians[index - 1]!);
    }
    // Band 5 deformation is a barely-visible 5-8% dimension change.
    expect(Math.max(...byBand.get(5)!
      .flatMap(({ deformationPcts }) => deformationPcts))).toBeLessThanOrEqual(8.01);
  });

  it("follows the distractor-kind ladder", () => {
    const kindShare = (band: FormDifficultyBand, kind: string): number => {
      const kinds = byBand.get(band)!.flatMap(({ distractorKinds }) => distractorKinds);
      return kinds.filter((candidate) => candidate === kind).length / kinds.length;
    };
    for (const band of BANDS) {
      const plans = FORM_DIFFICULTY_SPECS[band].distractorPlans
        .map(({ kinds }) => [...kinds].sort().join("+"));
      for (const components of byBand.get(band)!) {
        expect(plans).toContain([...components.distractorKinds].sort().join("+"));
        expect(components.deformationBandPct)
          .toEqual(FORM_DIFFICULTY_SPECS[band].deformationBandPct);
      }
    }
    // Band 1: size deformation dominates, no mirror error.
    expect(kindShare(1, "geometry-deformation")).toBeGreaterThan(0.4);
    expect(kindShare(1, "mirror")).toBe(0);
    // Bands 4-5: mirror in every question, with an orientation error.
    for (const band of [4, 5] as const) {
      for (const components of byBand.get(band)!) {
        expect(components.distractorKinds).toContain("mirror");
        expect(components.distractorKinds).toContain("pattern-orientation");
      }
    }
    expect(kindShare(5, "geometry-deformation"))
      .toBeLessThan(kindShare(1, "geometry-deformation"));
    expect(kindShare(3, "pattern-swap")).toBeGreaterThan(kindShare(1, "pattern-swap"));
  });

  it("uses random orientation sets, not a fixed 0/1/2/3 permutation", () => {
    const all = BANDS.flatMap((band) => byBand.get(band)!);
    const allDistinct = all.filter(({ viewQuarterTurns }) =>
      new Set(viewQuarterTurns).size === 4).length;
    expect(allDistinct / all.length).toBeLessThan(0.5);
    // Duplicated orientations really occur.
    expect(all.some(({ viewQuarterTurns }) =>
      new Set(viewQuarterTurns).size < 4)).toBe(true);
    // The correct choice's orientation is spread across turns.
    const correctTurns = new Set(all.map(({ correctViewQuarterTurn }) =>
      correctViewQuarterTurn));
    expect(correctTurns.size).toBeGreaterThanOrEqual(3);
  });

  it("raises patterned faces and family complexity with difficulty", () => {
    const patternedMeans = BANDS.map((band) =>
      mean(byBand.get(band)!.map(({ patternedFaces }) => patternedFaces)));
    for (let index = 1; index < BANDS.length; index += 1) {
      expect(patternedMeans[index]!)
        .toBeGreaterThanOrEqual(patternedMeans[index - 1]!);
    }
    const complexityMeans = BANDS.map((band) =>
      mean(byBand.get(band)!.map(({ familyComplexity }) => familyComplexity)));
    expect(complexityMeans[4]!).toBeGreaterThan(complexityMeans[0]!);
    for (const band of BANDS) {
      const spec = FORM_DIFFICULTY_SPECS[band];
      for (const components of byBand.get(band)!) {
        expect(components.patternedFaces)
          .toBeGreaterThanOrEqual(spec.patternedFaceRange[0]);
        expect(components.patternedFaces)
          .toBeLessThanOrEqual(spec.patternedFaceRange[1]);
        expect(spec.solidFamilies).toContain(components.solidFamily);
      }
    }
  });

  it("validator recomputes deformation and rejects tampered components", () => {
    // Find a band-5 question with a deformation distractor and check the
    // recorded percentage against the choice vertices directly.
    let checked = false;
    for (let index = 0; index < 20 && !checked; index += 1) {
      const question = generateFormDevelopmentQuestion(
        `batch5-dist-form-measure-${index}`,
        5,
      );
      const components = question.metadata
        .difficultyComponents as FormDifficultyComponents;
      if (components.deformationPcts.length === 0) continue;
      const measured = question.choices
        .flatMap((choice, choiceIndex) => choiceIndex === question.correctChoiceIndex
          ? []
          : [measureDeformationPct(
            question.prompt.polyhedron.vertices,
            choice.vertices!,
          )])
        .filter((pct) => pct > 0.5);
      expect(measured).toHaveLength(1);
      expect(Math.abs(measured[0]! - components.deformationPcts[0]!))
        .toBeLessThanOrEqual(0.01);
      const tampered = {
        ...question,
        metadata: {
          ...question.metadata,
          difficultyComponents: { ...components, deformationPcts: [25] },
        },
      };
      expect(validateFormDevelopmentQuestion(tampered).checks
        .find(({ id }) => id === "difficulty-components")?.passed).toBe(false);
      checked = true;
    }
    expect(checked).toBe(true);
  });
});
