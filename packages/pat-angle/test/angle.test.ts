import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  ANGLE_DIFFICULTY_SPECS,
  angleLayoutIsIsolated,
  generateAngleQuestion,
  isAngleChoiceSetIdentifiable,
  kendallDistance,
  pearsonCorrelation,
  renderAnglePrompt,
  renderedAngleItems,
  segmentsIntersect,
  validateAngleQuestion,
  type AngleQuestion,
} from "../src/index.js";

const adjacentSwap = (order: readonly number[], index: number): readonly number[] => {
  const result = [...order];
  [result[index], result[index + 1]] = [result[index + 1]!, result[index]!];
  return result;
};

describe("angle discrimination", () => {
  it("is deterministic and independently solvable", () => {
    const first = generateAngleQuestion("angle-replay", 4);
    const second = generateAngleQuestion("angle-replay", 4);
    expect(canonicalStringify(first as unknown as JsonValue)).toBe(
      canonicalStringify(second as unknown as JsonValue),
    );
    expect(validateAngleQuestion(first).matchingChoiceIndices).toEqual([first.correctChoiceIndex]);
  });

  it("rejects the old star-centre choice set that leaked the answer", () => {
    const question = generateAngleQuestion("angle-star-negative", 3);
    const correctOrder = question.choices[question.correctChoiceIndex]!.order;
    // The pre-fix construction: correct order plus all three adjacent swaps.
    const starChoices = [
      { order: adjacentSwap(correctOrder, 0) },
      { order: correctOrder },
      { order: adjacentSwap(correctOrder, 1) },
      { order: adjacentSwap(correctOrder, 2) },
    ];
    expect(isAngleChoiceSetIdentifiable(starChoices.map(({ order }) => order))).toBe(true);
    const leaked: AngleQuestion = {
      ...question,
      choices: starChoices,
      correctChoiceIndex: 1,
    };
    const validation = validateAngleQuestion(leaked);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "choice-set-not-identifiable")?.passed)
      .toBe(false);
    // The leak is the only defect: distractors are still legal near misses.
    expect(validation.checks.find(({ id }) => id === "distractor-distance")?.passed).toBe(true);
    expect(validation.matchingChoiceIndices).toEqual([1]);
  });

  it("never produces an identifiable choice set or crossing layout across seeds", () => {
    let identifiable = 0;
    let crossing = 0;
    for (let index = 0; index < 2_000; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generateAngleQuestion(`angle-distribution-${index}`, band);
      const orders = question.choices.map(({ order }) => order);
      if (isAngleChoiceSetIdentifiable(orders)) identifiable += 1;

      // Independent restatement of the leak: a unique option one adjacent
      // swap from all others, or a unique option within Kendall distance 2
      // of all others, would determine the answer from the set alone.
      const starCentres = orders.filter((order) =>
        orders.every((other) => other === order || kendallDistance(order, other) === 1));
      const plausibleCentres = orders.filter((order) =>
        orders.every((other) => other === order || kendallDistance(order, other) <= 2));
      expect(starCentres.length, `seed ${index}`).not.toBe(1);
      expect(plausibleCentres.length, `seed ${index}`).toBeGreaterThanOrEqual(2);

      const correctOrder = orders[question.correctChoiceIndex]!;
      const distractorDistances = orders
        .filter((_, choiceIndex) => choiceIndex !== question.correctChoiceIndex)
        .map((order) => kendallDistance(correctOrder, order));
      expect(distractorDistances.every((distance) => distance === 1 || distance === 2)).toBe(true);
      expect(distractorDistances).toContain(1);
      expect(distractorDistances).toContain(2);
      expect(orders.every((order) =>
        [...order].sort((a, b) => a - b).join(",") === "1,2,3,4")).toBe(true);

      if (!angleLayoutIsIsolated(question.prompt.items)) crossing += 1;
      // Segment-level restatement: no ray of one angle meets a ray of another,
      // and rendered bounding boxes are pairwise disjoint.
      const rendered = renderedAngleItems(question.prompt.items);
      for (let first = 0; first < rendered.length; first += 1) {
        for (let second = first + 1; second < rendered.length; second += 1) {
          const a = rendered[first]!;
          const b = rendered[second]!;
          const boxesOverlap = a.bounds.minX < b.bounds.maxX && b.bounds.minX < a.bounds.maxX
            && a.bounds.minY < b.bounds.maxY && b.bounds.minY < a.bounds.maxY;
          expect(boxesOverlap, `seed ${index}`).toBe(false);
          for (const aEnd of [a.rayA, a.rayB]) {
            for (const bEnd of [b.rayA, b.rayB]) {
              expect(
                segmentsIntersect(a.vertex, aEnd, b.vertex, bEnd),
                `seed ${index}`,
              ).toBe(false);
            }
          }
        }
      }
    }
    expect(identifiable).toBe(0);
    expect(crossing).toBe(0);
  }, 60_000);

  it("rejects a layout whose angles overlap", () => {
    const question = generateAngleQuestion("angle-layout-negative", 3);
    const [first, second, ...rest] = question.prompt.items;
    // Move the second angle on top of the first, keeping its shape.
    const dx = first!.vertex[0] - second!.vertex[0];
    const dy = first!.vertex[1] - second!.vertex[1];
    const shifted = {
      ...second!,
      vertex: first!.vertex,
      rayA: [second!.rayA[0] + dx, second!.rayA[1] + dy] as const,
      rayB: [second!.rayB[0] + dx, second!.rayB[1] + dy] as const,
    };
    const items = [first!, shifted, ...rest];
    const overlapping: AngleQuestion = {
      ...question,
      prompt: { items, svg: renderAnglePrompt(items) },
    };
    const validation = validateAngleQuestion(overlapping);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "layout-isolated")?.passed).toBe(false);
  });

  it("validates 10,000 seeds across all difficulty bands", () => {
    for (let index = 0; index < 10_000; index += 1) {
      const question = generateAngleQuestion(`angle-${index}`, ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5);
      expect(validateAngleQuestion(question).passed, `angle-${index}`).toBe(true);
    }
  }, 60_000);

  it("meets the band difficulty contract across distributions", () => {
    // Distribution assertions (100 questions per band): every
    // adjacent gap inside its band range (never compressed below
    // the floor), arm lengths independent of measure at every band
    // (pooled correlation near zero — a systematic anti-correlation
    // is a learnable signal, see difficulty.ts), full-circle
    // rotation, and stratum mix shifting toward extreme and obtuse
    // clusters. Band 4 vs 5 must differ measurably in gap median
    // and obtuse share.
    const perBand = new Map<number, {
      gapMedian: number;
      pooledCorrelation: number;
      obtuseStratumShare: number;
    }>();
    for (const band of [1, 2, 3, 4, 5] as const) {
      const spec = ANGLE_DIFFICULTY_SPECS[band];
      const gaps: number[] = [];
      const angles: number[] = [];
      const arms: number[] = [];
      const rotations: number[] = [];
      const strata = new Map<string, number>();
      for (let index = 0; index < 100; index += 1) {
        const question = generateAngleQuestion(`angle-band-${band}-${index}`, band);
        const measures = question.prompt.items
          .map(({ angleDegrees }) => angleDegrees)
          .sort((a, b) => a - b);
        for (let gap = 0; gap < 3; gap += 1) {
          const value = measures[gap + 1]! - measures[gap]!;
          expect(value).toBeGreaterThanOrEqual(spec.gapBandDeg[0] - 1e-9);
          expect(value).toBeLessThanOrEqual(spec.gapBandDeg[1] + 1e-9);
          gaps.push(value);
        }
        for (const item of question.prompt.items) {
          angles.push(item.angleDegrees);
          arms.push((item.rayLengths[0] + item.rayLengths[1]) / 2);
          rotations.push(item.rotationDegrees);
        }
        const components = question.metadata.difficultyComponents as {
          angleStratum: string;
          armLengthCorrelationTarget: number;
          armLengthCorrelationActual: number;
          downgradedFrom: unknown;
        };
        expect(components.armLengthCorrelationTarget)
          .toBe(spec.armLengthCorrelationTarget);
        expect(components.armLengthCorrelationActual)
          .toBeLessThanOrEqual(spec.armCorrelationCap + 1e-9);
        expect(components.downgradedFrom).toBeNull();
        strata.set(components.angleStratum, (strata.get(components.angleStratum) ?? 0) + 1);
      }
      const sortedGaps = [...gaps].sort((a, b) => a - b);
      const pooledCorrelation = pearsonCorrelation(angles, arms);
      perBand.set(band, {
        gapMedian: sortedGaps[Math.floor(sortedGaps.length / 2)]!,
        pooledCorrelation,
        obtuseStratumShare: ((strata.get("obtuse") ?? 0)
          + (strata.get("large-obtuse") ?? 0)) / 100,
      });
      // Full-circle rotation coverage in every band.
      expect(Math.min(...rotations)).toBeLessThan(30);
      expect(Math.max(...rotations)).toBeGreaterThan(330);
      // Arms independent of measure at every band (400 items;
      // |r| < 0.15 is ~3 sd under independence).
      expect(Math.abs(pooledCorrelation)).toBeLessThan(0.15);
      if (band === 1) {
        expect(strata.get("extreme-acute") ?? 0).toBe(0);
        expect(strata.get("large-obtuse") ?? 0).toBe(0);
      }
      if (band >= 4) {
        // Extreme strata are present at bands 4 and 5.
        expect(strata.get("extreme-acute") ?? 0).toBeGreaterThan(0);
        expect(strata.get("large-obtuse") ?? 0).toBeGreaterThan(0);
      }
    }
    const band4 = perBand.get(4)!;
    const band5 = perBand.get(5)!;
    expect(band4.gapMedian).toBeGreaterThan(band5.gapMedian + 0.3);
    expect(band5.obtuseStratumShare).toBeGreaterThan(band4.obtuseStratumShare);
    // Gap medians fall monotonically across bands.
    const medians = [1, 2, 3, 4, 5].map((band) => perBand.get(band)!.gapMedian);
    for (let index = 1; index < medians.length; index += 1) {
      expect(medians[index]!).toBeLessThan(medians[index - 1]!);
    }
  }, 60_000);

  it("arm length carries no rank signal at bands 3 and 5", () => {
    // Regression for the arm anti-correlation leak: with systematic
    // anti-correlation the longest arm marked the smallest angle in
    // 61% of band-5 questions (25% by chance) and arm-descending
    // order equalled the correct order in 17% (1/24 by chance).
    // Arms are now independent of measure, so both rates must sit
    // near chance. Thresholds at n=400: longest=smallest sd ~2.2pp
    // under p=0.25, so 35% is >4 sd above chance; descending-order
    // sd ~1pp under p=1/24, so 8% is ~3.8 sd above chance — loose
    // enough never to flake, tight enough to catch the old signal.
    for (const band of [3, 5] as const) {
      let longestIsSmallest = 0;
      let descendingIsCorrect = 0;
      const correlations: number[] = [];
      const count = 400;
      for (let index = 0; index < count; index += 1) {
        const question = generateAngleQuestion(`angle-arm-signal-${band}-${index}`, band);
        const items = question.prompt.items;
        const meanArm = items.map(({ rayLengths }) => (rayLengths[0] + rayLengths[1]) / 2);
        const smallest = items.reduce((best, item, itemIndex) =>
          item.angleDegrees < items[best]!.angleDegrees ? itemIndex : best, 0);
        const longest = meanArm.reduce((best, arm, itemIndex) =>
          arm > meanArm[best]! ? itemIndex : best, 0);
        if (longest === smallest) longestIsSmallest += 1;
        const descending = items
          .map((item, itemIndex) => ({ id: item.id, arm: meanArm[itemIndex]! }))
          .sort((a, b) => b.arm - a.arm)
          .map(({ id }) => id);
        const correctOrder = question.choices[question.correctChoiceIndex]!.order;
        if (descending.every((id, position) => id === correctOrder[position])) {
          descendingIsCorrect += 1;
        }
        correlations.push(pearsonCorrelation(
          items.map(({ angleDegrees }) => angleDegrees),
          meanArm,
        ));
      }
      expect(longestIsSmallest / count, `band ${band} longest=smallest`)
        .toBeLessThanOrEqual(0.35);
      expect(descendingIsCorrect / count, `band ${band} descending=correct`)
        .toBeLessThanOrEqual(0.08);
      const sorted = [...correlations].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)]!;
      expect(median, `band ${band} correlation median`).toBeGreaterThanOrEqual(-0.35);
      expect(median, `band ${band} correlation median`).toBeLessThanOrEqual(0.1);
    }
  }, 60_000);

  it("rejects a question relabelled to a band its geometry does not meet", () => {
    const question = generateAngleQuestion("angle-band-negative", 5);
    const relabelled: AngleQuestion = {
      ...question,
      difficulty: { ...question.difficulty, band: 1 },
    };
    const validation = validateAngleQuestion(relabelled);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "gap-band")?.passed).toBe(false);
    expect(validation.checks.find(
      ({ id }) => id === "difficulty-components-consistent",
    )?.passed).toBe(false);

    const components = question.metadata.difficultyComponents as Record<string, unknown>;
    const downgraded: AngleQuestion = {
      ...question,
      metadata: {
        ...question.metadata,
        difficultyComponents: { ...components, downgradedFrom: 5 },
      },
    };
    expect(validateAngleQuestion(downgraded).checks.find(
      ({ id }) => id === "difficulty-components-consistent",
    )?.passed).toBe(false);
  });
});
