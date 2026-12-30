import { readFileSync } from "node:fs";
import { canonicalizeOrthographicView, type OrthographicView } from "@manipat/geometry";
import { describe, expect, it } from "vitest";
import {
  analyzeTfeChoice,
  createTfeGenerator,
  renderTfeView,
  solveTfeQuestion,
  validateTfeQuestion,
  type TfeQuestion,
} from "../src/index.js";

/**
 * Negative tests for the independent TFE solver (batch 2). Each case
 * corrupts the correct drawing or the question bookkeeping and requires
 * the solver/validator to catch it from presented geometry alone.
 */
describe("independent TFE solver", () => {
  let cachedQuestion: Promise<TfeQuestion> | undefined;
  const loadQuestion = async (): Promise<TfeQuestion> => {
    cachedQuestion ??= searchQuestion();
    return cachedQuestion;
  };
  const searchQuestion = async (): Promise<TfeQuestion> => {
    const generator = await createTfeGenerator();
    // Asymmetric orthogonal object, missing front view, with hidden
    // lines: the tamper cases below need a drawing the exact
    // orthogonal-solid check can decide. Search seeds deterministically
    // (batch-5 pools changed which object a given seed produces).
    for (let index = 0; index < 80; index += 1) {
      let question;
      try {
        question = generator.generate(`tfe-solver-oracle-${index}`, 1);
      } catch {
        continue;
      }
      if (question.prompt.missingView !== "front") continue;
      const correct = question.choices[question.correctChoiceIndex]!.view;
      if (correct.hidden.length === 0) continue;
      const hasDiagonal = [correct, ...question.prompt.givenViews.map(({ view }) => view)]
        .some((view) => [...view.visible, ...view.hidden].some((segment) =>
          Math.abs(segment.a[0] - segment.b[0]) > 1e-9
          && Math.abs(segment.a[1] - segment.b[1]) > 1e-9));
      if (!hasDiagonal) return question;
    }
    throw new Error("no orthogonal front-missing question found");
  };

  const presented = (question: TfeQuestion) => ({
    givenViews: question.prompt.givenViews,
    missingView: question.prompt.missingView,
    choices: question.choices,
  });

  const mapView = (
    view: OrthographicView,
    mapper: (point: readonly [number, number]) => readonly [number, number],
  ): OrthographicView => canonicalizeOrthographicView(
    view.frame,
    view.visible.map((segment) => ({ a: mapper(segment.a), b: mapper(segment.b) })),
    view.hidden.map((segment) => ({ a: mapper(segment.a), b: mapper(segment.b) })),
  );

  const replaceChoice = (
    question: TfeQuestion,
    index: number,
    view: OrthographicView,
  ): TfeQuestion => {
    const viewBox = question.metadata.sharedViewBox as readonly [number, number, number, number];
    return {
      ...question,
      choices: question.choices.map((choice, choiceIndex) => choiceIndex === index
        ? {
          ...choice,
          view,
          svg: renderTfeView(view, viewBox, `Choice ${String.fromCharCode(65 + index)}`),
        }
        : choice),
    };
  };

  it("solves from presented geometry and refutes every distractor with a reason", async () => {
    const question = await loadQuestion();
    expect(solveTfeQuestion(presented(question))).toEqual([question.correctChoiceIndex]);
    const validation = validateTfeQuestion(question);
    expect(validation.passed).toBe(true);
    validation.analyses.forEach((analysis, index) => {
      if (index === question.correctChoiceIndex) {
        expect(analysis.consistent).toBe(true);
      } else {
        expect(analysis.consistent).toBe(false);
        expect(analysis.inconsistencies.length).toBeGreaterThan(0);
      }
    });
  }, 60_000);

  it("does not depend on stored answer fields", async () => {
    const question = await loadQuestion();
    const before = solveTfeQuestion(presented(question));
    const tampered: TfeQuestion = {
      ...question,
      correctChoiceIndex: (question.correctChoiceIndex + 1) % question.choices.length,
      prompt: { ...question.prompt, targetFingerprint: "tampered" },
      choices: question.choices.map((choice) => ({ ...choice, mutation: "mirror-view" as const })),
    };
    expect(solveTfeQuestion(presented(tampered))).toEqual(before);
    // The validator, which may read the stored index, must now fail.
    const validation = validateTfeQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "correct-index")?.passed).toBe(false);
  });

  it("solver source never reads stored answer fields", () => {
    for (const file of ["solver.ts", "cell-sat.ts"]) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      expect(source).not.toContain("targetFingerprint");
      expect(source).not.toContain("correctChoiceIndex");
      expect(source).not.toContain("fingerprint");
      expect(source).not.toContain("recipe");
      expect(source).not.toContain("mutation");
    }
  });

  it("catches a duplicated correct view as a second solution", async () => {
    const question = await loadQuestion();
    const correct = question.choices[question.correctChoiceIndex]!;
    const distractorIndex = question.choices.findIndex(
      (_, index) => index !== question.correctChoiceIndex,
    );
    const duplicated = replaceChoice(question, distractorIndex, correct.view);
    expect(solveTfeQuestion(presented(duplicated))).toHaveLength(2);
    const validation = validateTfeQuestion(duplicated);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "distractors-refuted")?.passed).toBe(false);
  });

  it("catches a question with no consistent choice", async () => {
    const question = await loadQuestion();
    const correct = question.choices[question.correctChoiceIndex]!;
    const centerX = (correct.view.bounds.min[0] + correct.view.bounds.max[0]) / 2;
    const scaled = mapView(correct.view, ([x, y]) => [centerX + (x - centerX) * 0.86, y]);
    const broken = replaceChoice(question, question.correctChoiceIndex, scaled);
    expect(solveTfeQuestion(presented(broken))).toEqual([]);
    const validation = validateTfeQuestion(broken);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "correct-choice-consistent")?.passed)
      .toBe(false);
  });

  it("refutes translated, mirrored, and feature-shifted correct views", async () => {
    const question = await loadQuestion();
    const correct = question.choices[question.correctChoiceIndex]!;
    const centerX = (correct.view.bounds.min[0] + correct.view.bounds.max[0]) / 2;
    const variants = {
      translated: mapView(correct.view, ([x, y]) => [x + 3, y]),
      mirrored: mapView(correct.view, ([x, y]) => [2 * centerX - x, y]),
      shiftedFeatureLine: canonicalizeOrthographicView(
        correct.view.frame,
        correct.view.visible.map((segment, index) => index === 0
          ? {
            a: [segment.a[0] + 3, segment.a[1]] as const,
            b: [segment.b[0] + 3, segment.b[1]] as const,
          }
          : segment),
        correct.view.hidden,
      ),
    };
    for (const [name, view] of Object.entries(variants)) {
      const analysis = analyzeTfeChoice(
        question.prompt.givenViews,
        question.prompt.missingView,
        { name: question.prompt.missingView, view },
      );
      expect(analysis.consistent, name).toBe(false);
      expect(analysis.inconsistencies.length, name).toBeGreaterThan(0);
    }
    const translated = analyzeTfeChoice(
      question.prompt.givenViews,
      question.prompt.missingView,
      { name: question.prompt.missingView, view: variants.translated },
    );
    expect(translated.inconsistencies[0]?.kind).toBe("extent-alignment");
  });

  it("refutes a solid/dashed flip of the correct view", async () => {
    const question = await loadQuestion();
    const correct = question.choices[question.correctChoiceIndex]!;
    expect(correct.view.hidden.length).toBeGreaterThan(0);
    const flipped = canonicalizeOrthographicView(
      correct.view.frame,
      [...correct.view.visible, correct.view.hidden[0]!],
      correct.view.hidden.slice(1),
    );
    const analysis = analyzeTfeChoice(
      question.prompt.givenViews,
      question.prompt.missingView,
      { name: question.prompt.missingView, view: flipped },
    );
    expect(analysis.consistent).toBe(false);
    expect(analysis.inconsistencies.map(({ kind }) => kind)).toContain("no-orthogonal-solid");
  });

  it("refutes a choice with the wrong view frame", async () => {
    const question = await loadQuestion();
    const correct = question.choices[question.correctChoiceIndex]!;
    const wrongFrame = {
      name: question.prompt.missingView,
      view: { ...correct.view, frame: question.prompt.givenViews[0]!.view.frame },
    };
    const analysis = analyzeTfeChoice(
      question.prompt.givenViews,
      question.prompt.missingView,
      wrongFrame,
    );
    expect(analysis.consistent).toBe(false);
    expect(analysis.inconsistencies[0]?.kind).toBe("structure");
  });
});
