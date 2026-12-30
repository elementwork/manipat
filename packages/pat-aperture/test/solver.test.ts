import type { Vec2 } from "@manipat/core";
import {
  canonicalizeSilhouette,
  createManifoldKernel,
  mapSilhouette,
  silhouetteFingerprint,
  type CanonicalSection2D,
} from "@manipat/geometry";
import { describe, expect, it } from "vitest";
import {
  apertureCanContain,
  apertureContains,
  computePrincipalProjections,
  createApertureGenerator,
  generateApertureDistractors,
  silhouetteEquivalent,
  solveAperture,
  validateApertureQuestion,
  type ApertureQuestion,
} from "../src/index.js";

const silhouetteOf = (polygons: readonly (readonly Vec2[])[]): CanonicalSection2D =>
  canonicalizeSilhouette({
    polygons,
    bounds: { min: [0, 0], max: [0, 0] },
  });

// Asymmetric stepped outline: no rotational or mirror symmetry.
const STEP: readonly Vec2[] = [
  [0, 0], [60, 0], [60, 20], [35, 20], [35, 45], [15, 45], [15, 30], [0, 30],
];
const step = silhouetteOf([STEP]);

const rotate = (silhouette: CanonicalSection2D, degrees: number): CanonicalSection2D => {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return mapSilhouette(silhouette, ([x, y]): Vec2 => [x * cos - y * sin, x * sin + y * cos]);
};
const mirror = (silhouette: CanonicalSection2D): CanonicalSection2D =>
  mapSilhouette(silhouette, ([x, y]): Vec2 => [-x, y]);
const translate = (silhouette: CanonicalSection2D, dx: number, dy: number): CanonicalSection2D =>
  mapSilhouette(silhouette, ([x, y]): Vec2 => [x + dx, y + dy]);
const scale = (silhouette: CanonicalSection2D, factor: number): CanonicalSection2D => {
  const cx = (silhouette.bounds.min[0] + silhouette.bounds.max[0]) / 2;
  const cy = (silhouette.bounds.min[1] + silhouette.bounds.max[1]) / 2;
  return mapSilhouette(silhouette, ([x, y]): Vec2 => [
    cx + (x - cx) * factor,
    cy + (y - cy) * factor,
  ]);
};

describe("silhouetteEquivalent", () => {
  it("treats rotation, mirror and translation as equivalent", () => {
    expect(silhouetteEquivalent(step, rotate(step, 37))).toBe(true);
    expect(silhouetteEquivalent(step, rotate(step, 90))).toBe(true);
    expect(silhouetteEquivalent(step, mirror(step))).toBe(true);
    expect(silhouetteEquivalent(step, translate(rotate(mirror(step), 123), 40, -25))).toBe(true);
    expect(silhouetteEquivalent(step, step)).toBe(true);
  });

  it("rejects scaled, sheared and reshaped copies", () => {
    expect(silhouetteEquivalent(step, scale(step, 1.1))).toBe(false);
    expect(silhouetteEquivalent(step, scale(step, 0.9))).toBe(false);
    const sheared = mapSilhouette(step, ([x, y]): Vec2 => [x + y * 0.18, y]);
    expect(silhouetteEquivalent(step, sheared)).toBe(false);
    const stretched = mapSilhouette(step, ([x, y]): Vec2 => [x * 1.2, y]);
    expect(silhouetteEquivalent(step, stretched)).toBe(false);
  });

  it("handles multi-component silhouettes including relative placement", () => {
    const twoBlocks = silhouetteOf([
      [[0, 0], [30, 0], [30, 20], [0, 20]],
      [[45, 5], [60, 5], [60, 35], [45, 35]],
    ]);
    expect(silhouetteEquivalent(twoBlocks, rotate(twoBlocks, 90))).toBe(true);
    expect(silhouetteEquivalent(twoBlocks, mirror(twoBlocks))).toBe(true);
    // Same two blocks, different gap: not the same opening.
    const widerGap = silhouetteOf([
      [[0, 0], [30, 0], [30, 20], [0, 20]],
      [[55, 5], [70, 5], [70, 35], [55, 35]],
    ]);
    expect(silhouetteEquivalent(twoBlocks, widerGap)).toBe(false);
    // Dropping a component is a different opening.
    const oneBlock = silhouetteOf([[[0, 0], [30, 0], [30, 20], [0, 20]]]);
    expect(silhouetteEquivalent(twoBlocks, oneBlock)).toBe(false);
  });
});

describe("apertureContains (true containment at presented placement)", () => {
  it("accepts an exact fit and a strictly larger opening", () => {
    expect(apertureContains(step, step)).toBe(true);
    const roomy = silhouetteOf([[[-5, -5], [65, -5], [65, 50], [-5, 50]]]);
    expect(apertureContains(roomy, step)).toBe(true);
    expect(apertureContains(scale(step, 0.9), step)).toBe(false);
  });

  it("rejects an edge cutting across a concavity even with all vertices inside", () => {
    // C-shaped opening; the inner rectangle's vertices sit in the two arms
    // but its right edge crosses the notch. A vertex-only test passes this.
    const cShape = silhouetteOf([[
      [0, 0], [50, 0], [50, 15], [20, 15], [20, 35], [50, 35], [50, 50], [0, 50],
    ]]);
    const bar = silhouetteOf([[[5, 5], [45, 5], [45, 45], [5, 45]]]);
    expect(apertureContains(cShape, bar)).toBe(false);
  });

  it("rejects an object component straddling the gap between components", () => {
    const twoBlocks = silhouetteOf([
      [[0, 0], [30, 0], [30, 40], [0, 40]],
      [[45, 0], [75, 0], [75, 40], [45, 40]],
    ]);
    // Vertices land in the two blocks, but the body crosses the gap.
    const straddling = silhouetteOf([[[10, 10], [65, 10], [65, 30], [10, 30]]]);
    expect(apertureContains(twoBlocks, straddling)).toBe(false);
    const fitting = silhouetteOf([
      [[5, 5], [25, 5], [25, 35], [5, 35]],
      [[50, 5], [70, 5], [70, 35], [50, 35]],
    ]);
    expect(apertureContains(twoBlocks, fitting)).toBe(true);
  });
});

describe("apertureCanContain (rotation/mirror/translation search)", () => {
  it("finds rotated, mirrored and offset larger openings", () => {
    expect(apertureCanContain(rotate(scale(step, 1.15), 30), step)).toBe(true);
    expect(apertureCanContain(mirror(scale(step, 1.15)), step)).toBe(true);
    expect(apertureCanContain(translate(scale(step, 1.3), 80, -40), step)).toBe(true);
    expect(apertureCanContain(step, step)).toBe(true);
    expect(apertureCanContain(rotate(step, 37), step)).toBe(true);
  });

  it("rejects smaller and equal-area non-congruent openings", () => {
    expect(apertureCanContain(scale(step, 0.95), step)).toBe(false);
    const sheared = mapSilhouette(step, ([x, y]): Vec2 => [x + y * 0.18, y]);
    expect(apertureCanContain(sheared, step)).toBe(false);
    // Same area, different shape (long thin bar vs stepped outline).
    const bar = silhouetteOf([[[0, 0], [90, 0], [90, 16.7], [0, 16.7]]]);
    expect(apertureCanContain(bar, step)).toBe(false);
  });
});

describe("independent solver on generated questions", () => {
  const solverInput = (question: ApertureQuestion) => ({
    templateId: question.templateId,
    seed: question.seed,
    choices: question.choices.map(({ silhouette }) => silhouette),
  });

  /** Replaces one choice's silhouette, keeping stored fingerprints honest. */
  const withChoiceSilhouette = (
    question: ApertureQuestion,
    index: number,
    silhouette: CanonicalSection2D,
  ): ApertureQuestion => ({
    ...question,
    choices: question.choices.map((choice, choiceIndex) =>
      choiceIndex === index
        ? { ...choice, silhouette, fingerprint: silhouetteFingerprint(silhouette) }
        : choice),
  });

  it("computes six principal projections; opposite directions are mirror-equivalent", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("solver-six-directions", 3);
    const kernel = await createManifoldKernel();
    const projections = computePrincipalProjections(kernel, question.templateId, question.seed);
    expect(projections.map(({ direction }) => direction)).toEqual(
      ["+Z", "-Z", "+Y", "-Y", "+X", "-X"],
    );
    const byDirection = new Map(projections.map((p) => [p.direction, p.silhouette]));
    for (const [a, b] of [["+Z", "-Z"], ["+Y", "-Y"], ["+X", "-X"]] as const) {
      expect(silhouetteEquivalent(byDirection.get(a)!, byDirection.get(b)!)).toBe(true);
    }
    const solution = await solveAperture(solverInput(question));
    expect(solution.exactMatchIndices).toEqual([question.correctChoiceIndex]);
    expect(solution.containingIndices).toEqual([question.correctChoiceIndex]);
    expect(validateApertureQuestion(question, solution).passed).toBe(true);
  });

  it("rejects a rotated copy of the correct silhouette as a distractor", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("solver-rotated-distractor", 3);
    const correct = question.choices[question.correctChoiceIndex]!.silhouette;
    const distractorIndex = (question.correctChoiceIndex + 1) % question.choices.length;
    const tampered = withChoiceSilhouette(question, distractorIndex, rotate(correct, 37));
    const solution = await solveAperture(solverInput(tampered));
    expect(solution.exactMatchIndices).toHaveLength(2);
    expect(solution.exactMatchIndices).toContain(distractorIndex);
    const withSolution = validateApertureQuestion(tampered, solution);
    expect(withSolution.passed).toBe(false);
    expect(withSolution.checks.find(({ id }) => id === "solver-exactly-one")?.passed).toBe(false);
    // The synchronous validator (no solver) must also catch it.
    const syncOnly = validateApertureQuestion(tampered);
    expect(syncOnly.passed).toBe(false);
    expect(syncOnly.checks.find(({ id }) => id === "no-equivalent-choices")?.passed).toBe(false);
  });

  it("rejects a mirrored copy of the correct silhouette as a distractor", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("solver-mirrored-distractor", 3);
    const correct = question.choices[question.correctChoiceIndex]!.silhouette;
    const distractorIndex = (question.correctChoiceIndex + 2) % question.choices.length;
    const tampered = withChoiceSilhouette(question, distractorIndex, mirror(correct));
    const solution = await solveAperture(solverInput(tampered));
    expect(solution.exactMatchIndices).toHaveLength(2);
    expect(solution.exactMatchIndices).toContain(distractorIndex);
    expect(validateApertureQuestion(tampered, solution).passed).toBe(false);
    expect(validateApertureQuestion(tampered).passed).toBe(false);
  });

  it("rejects a second, larger opening that can contain the object", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("solver-containing-distractor", 3);
    const correct = question.choices[question.correctChoiceIndex]!.silhouette;
    const distractorIndex = (question.correctChoiceIndex + 1) % question.choices.length;
    // Larger and rotated: not congruent, but the object passes through it.
    const tampered = withChoiceSilhouette(
      question,
      distractorIndex,
      rotate(scale(correct, 1.25), 20),
    );
    const solution = await solveAperture(solverInput(tampered));
    expect(solution.exactMatchIndices).toEqual([question.correctChoiceIndex]);
    expect(solution.containingIndices).toContain(distractorIndex);
    const withSolution = validateApertureQuestion(tampered, solution);
    expect(withSolution.passed).toBe(false);
    expect(withSolution.checks.find(({ id }) => id === "solver-no-second-containing")?.passed)
      .toBe(false);
    const syncOnly = validateApertureQuestion(tampered);
    expect(syncOnly.passed).toBe(false);
    expect(syncOnly.checks.find(({ id }) => id === "no-containing-distractor")?.passed)
      .toBe(false);
  });

  it("rejects a zero-solution question (correct choice replaced)", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("solver-zero-solution", 3);
    const correct = question.choices[question.correctChoiceIndex]!.silhouette;
    const tampered = withChoiceSilhouette(
      question,
      question.correctChoiceIndex,
      scale(correct, 0.8),
    );
    const solution = await solveAperture(solverInput(tampered));
    expect(solution.exactMatchIndices).toEqual([]);
    const validation = validateApertureQuestion(tampered, solution);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "solver-exactly-one")?.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "correct-index")?.passed).toBe(false);
  });

  it("does not depend on stored answer fields", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("solver-independence", 3);
    const baseline = await solveAperture(solverInput(question));
    // Tamper every answer-bearing field; the solver input (templateId, seed,
    // choice silhouettes) is unchanged, so the solution must be identical.
    const tampered: ApertureQuestion = {
      ...question,
      correctChoiceIndex: (question.correctChoiceIndex + 1) % question.choices.length,
      prompt: { ...question.prompt, targetSilhouetteFingerprint: "tampered" },
      explanation: {
        ...question.explanation,
        correctChoice: (question.correctChoiceIndex + 1) % question.choices.length,
      },
      fingerprints: { ...question.fingerprints, silhouette: "tampered" },
    };
    const afterTamper = await solveAperture(solverInput(tampered));
    expect(afterTamper).toEqual(baseline);
    expect(baseline.exactMatchIndices).toEqual([question.correctChoiceIndex]);
    // And the validator must now disagree with the tampered stored index.
    expect(validateApertureQuestion(tampered, afterTamper).passed).toBe(false);
  });

  it("generated distractors never contain a principal projection", async () => {
    const generator = await createApertureGenerator();
    // Batch-5 hard difficulty floors reject a few percent of seeds;
    // retry with the next seed, as batch generation does.
    for (let index = 0, accepted = 0; accepted < 40 && index < 80; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      let question;
      try {
        question = generator.generate(`solver-clean-${index}`, band);
      } catch {
        continue;
      }
      accepted += 1;
      const solution = await solveAperture(solverInput(question));
      expect(solution.exactMatchIndices, `seed solver-clean-${index}`)
        .toEqual([question.correctChoiceIndex]);
      expect(solution.containingIndices, `seed solver-clean-${index}`)
        .toEqual([question.correctChoiceIndex]);
    }
  }, 120_000);
});

describe("generateApertureDistractors admission", () => {
  it("never admits a candidate that can contain a principal projection", () => {
    // A huge second projection: its scaled-down wrong-projection candidates
    // would still swallow the correct silhouette, so they must be filtered
    // and the returned set must come from safe mutations.
    const huge = scale(step, 2.2);
    const distractors = generateApertureDistractors(step, [step, huge]);
    expect(distractors).toHaveLength(4);
    for (const { silhouette } of distractors) {
      expect(apertureCanContain(silhouette, step)).toBe(false);
      expect(apertureCanContain(silhouette, huge)).toBe(false);
      expect(silhouetteEquivalent(silhouette, step)).toBe(false);
    }
  });
});
