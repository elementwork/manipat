import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  buildPaperVisualFoldTransitions,
  generatePaperFoldingQuestion,
  paperPanelCount,
  reflectPoint,
  renderFoldStep,
  solvePaperFoldingHoles,
  solvePaperFoldingQuestion,
  validatePaperFoldingQuestion,
  type PaperFoldingQuestion,
} from "../src/index.js";

describe("paper folding", () => {
  it("reflection is its own inverse", () => {
    const lines = [
      { point: [2, 0] as const, unitDirection: [0, 1] as const },
      { point: [0, 0] as const, unitDirection: [Math.SQRT1_2, Math.SQRT1_2] as const },
    ];
    for (const line of lines) {
      for (const point of [[0.5, 0.5], [1.5, 3.5], [3.5, 2.5]] as const) {
        expect(reflectPoint(reflectPoint(point, line), line)).toEqual(point);
      }
    }
  });

  it("renders the original sheet first, then layered fold panels over the dashed square", () => {
    const quarterFold = {
      id: "quarter-right-in",
      line: { point: [3, 0] as const, unitDirection: [0, 1] as const },
      movingSide: -1 as const,
    };
    // Step 0 is the initial unfolded sheet (previously step 0 was already the
    // state after fold 1); step 1 is the sheet after the fold.
    const original = renderFoldStep([quarterFold], [], 0);
    expect(original).toContain('data-panel-kind="original"');
    expect(original).toContain('data-completed-fold-count="0"');
    expect(original).toContain('data-original-position="true"');
    expect(original).toContain("stroke-dasharray");
    expect(original.match(/data-paper-panel=/gu)).toHaveLength(1);
    expect(original).not.toContain("<circle");

    const folded = renderFoldStep([quarterFold], [], 1);
    expect(folded).toContain('data-panel-kind="fold"');
    expect(folded).toContain('data-completed-fold-count="1"');
    expect(folded).toContain('data-original-position="true"');
    expect(folded).toContain("stroke-dasharray");
    expect(folded.match(/data-paper-panel=/gu)).toHaveLength(2);
    expect(folded).not.toContain("data-folded-away");
    expect(folded).not.toContain("data-fold-id");
    expect(folded).not.toContain("<line");

    const punch = renderFoldStep([quarterFold], [[2.5, 0.5]], 2);
    expect(punch).toContain('data-panel-kind="punch"');
    expect(punch).toContain('data-completed-fold-count="1"');
    expect(punch).toContain("<circle");
    expect(paperPanelCount([quarterFold])).toBe(3);
  });

  it("exposes canonical visual panel transitions for hinge animation", () => {
    const folds = [
      {
        id: "quarter-right-in",
        line: { point: [3, 0] as const, unitDirection: [0, 1] as const },
        movingSide: -1 as const,
      },
      {
        id: "center-top-bottom",
        line: { point: [0, 2] as const, unitDirection: [1, 0] as const },
        movingSide: 1 as const,
      },
    ];
    const transitions = buildPaperVisualFoldTransitions(folds);
    expect(transitions).toHaveLength(2);
    expect(transitions[0]).toMatchObject({ foldId: "quarter-right-in" });
    expect(transitions[0]?.stationaryPolygons.length).toBeGreaterThan(0);
    expect(transitions[0]?.movingPolygons.length).toBeGreaterThan(0);
    expect(transitions[1]?.movingPolygons.length).toBeGreaterThan(0);
    expect(transitions.flatMap(({ movingPolygons }) => movingPolygons).every((polygon) => polygon.length >= 3)).toBe(true);
  });

  it("keeps the original dashed reference in every panel, starting unfolded", () => {
    const question = generatePaperFoldingQuestion("fold-render-regression", 4);
    // Original sheet + one panel per fold + punch panel.
    expect(question.prompt.stepSvgs).toHaveLength(question.prompt.folds.length + 2);
    expect(question.prompt.stepSvgs).toHaveLength(paperPanelCount(question.prompt.folds));
    expect(question.explanation.panelCount).toBe(question.prompt.folds.length + 2);
    expect(question.prompt.stepSvgs[0]).toContain('data-panel-kind="original"');
    expect(question.prompt.stepSvgs[0]).toContain('data-completed-fold-count="0"');
    expect(question.prompt.stepSvgs[0]).not.toContain("<circle");
    question.prompt.folds.forEach((_, index) => {
      expect(question.prompt.stepSvgs[index + 1]).toContain('data-panel-kind="fold"');
      expect(question.prompt.stepSvgs[index + 1])
        .toContain(`data-completed-fold-count="${index + 1}"`);
      expect(question.prompt.stepSvgs[index + 1]).not.toContain("<circle");
    });
    expect(question.prompt.stepSvgs.at(-1)).toContain('data-panel-kind="punch"');
    expect(question.choices.every(({ svg }) => svg.includes('viewBox="-0.2 -0.2 4.4 4.4"'))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => svg.includes('viewBox="-0.2 -0.2 4.4 4.4"'))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => svg.includes('data-original-position="true"'))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => svg.includes("stroke-dasharray"))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => svg.includes("data-paper-panel"))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => !svg.includes("data-folded-away"))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => !svg.includes("data-fold-id"))).toBe(true);
    expect(question.prompt.stepSvgs.every((svg) => !svg.includes("<line"))).toBe(true);

    const finalStep = question.prompt.stepSvgs.at(-1)!;
    expect(finalStep).toContain("<polygon");
    expect(finalStep).toContain("<circle");
    expect(finalStep).toContain('data-original-position="true"');
  });

  it("rejects a prompt missing the initial unfolded panel", () => {
    const question = generatePaperFoldingQuestion("fold-panel-negative", 3);
    // The pre-fix prompt: folds + 1 panels starting after fold 1.
    const truncated: PaperFoldingQuestion = {
      ...question,
      prompt: { ...question.prompt, stepSvgs: question.prompt.stepSvgs.slice(1) },
    };
    const validation = validatePaperFoldingQuestion(truncated);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "panel-count")?.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "panel-sequence")?.passed).toBe(false);

    const wrongExplanation: PaperFoldingQuestion = {
      ...question,
      explanation: { ...question.explanation, panelCount: question.prompt.folds.length + 1 },
    };
    expect(validatePaperFoldingQuestion(wrongExplanation).passed).toBe(false);
  });

  it("generates 2,000 deterministic, uniquely solvable questions", () => {
    for (let index = 0; index < 2_000; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generatePaperFoldingQuestion(`fold-${index}`, band);
      expect(question.prompt.stepSvgs).toHaveLength(question.prompt.folds.length + 2);
      expect(validatePaperFoldingQuestion(question).passed).toBe(true);
      expect(validatePaperFoldingQuestion(question).matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      if (index === 0) {
        expect(canonicalStringify(question as unknown as JsonValue)).toBe(
          canonicalStringify(generatePaperFoldingQuestion("fold-0", band) as unknown as JsonValue),
        );
      }
    }
  }, 60_000);
});

describe("independent reverse-unfold solver", () => {
  const centerRightLeft = {
    id: "center-right-left",
    line: { point: [2, 0] as const, unitDirection: [0, 1] as const },
    movingSide: -1 as const,
  };
  const quarterRightIn = {
    id: "quarter-right-in",
    line: { point: [3, 0] as const, unitDirection: [0, 1] as const },
    movingSide: -1 as const,
  };
  const centerTopBottom = {
    id: "center-top-bottom",
    line: { point: [0, 2] as const, unitDirection: [1, 0] as const },
    movingSide: 1 as const,
  };
  const diagonalUpperLower = {
    id: "diagonal-upper-lower",
    line: {
      point: [0, 0] as const,
      unitDirection: [Math.SQRT1_2, Math.SQRT1_2] as const,
    },
    movingSide: 1 as const,
  };

  it("reverse-unfolds hand-computed cases from folds and punches only", () => {
    // Center fold: punch through both layers mirrors to the other half.
    expect(solvePaperFoldingHoles({ folds: [centerRightLeft], punches: [[0.5, 0.5]] }))
      .toEqual([[0.5, 0.5], [3.5, 0.5]]);
    // Quarter fold, punch in the single-layer region: no mirrored hole is
    // invented where the flap never reached.
    expect(solvePaperFoldingHoles({ folds: [quarterRightIn], punches: [[0.5, 0.5]] }))
      .toEqual([[0.5, 0.5]]);
    // Quarter fold, punch through the doubled column.
    expect(solvePaperFoldingHoles({ folds: [quarterRightIn], punches: [[2.5, 0.5]] }))
      .toEqual([[2.5, 0.5], [3.5, 0.5]]);
    // Two center folds compound to four layers.
    expect(solvePaperFoldingHoles({
      folds: [centerRightLeft, centerTopBottom],
      punches: [[0.5, 0.5]],
    })).toEqual([[0.5, 0.5], [3.5, 0.5], [0.5, 3.5], [3.5, 3.5]]);
    // Diagonal fold mirrors across y = x.
    expect(solvePaperFoldingHoles({ folds: [diagonalUpperLower], punches: [[1.5, 0.5]] }))
      .toEqual([[1.5, 0.5], [0.5, 1.5]]);
  });

  it("mirror-completes a punch centered on a fold line into one hole", () => {
    // Point-level half-hole semantics: the punch is its own mirror image,
    // so unfolding yields exactly one complete hole, not a mirrored pair.
    // (Punch placement on fold lines itself is a later batch.)
    expect(solvePaperFoldingHoles({ folds: [centerRightLeft], punches: [[2, 0.5]] }))
      .toEqual([[2, 0.5]]);
  });

  it("rejects a punch that misses the folded paper", () => {
    // x = 3.5 was folded away by the quarter fold; no paper is there.
    expect(() => solvePaperFoldingHoles({ folds: [quarterRightIn], punches: [[3.5, 0.5]] }))
      .toThrow(RangeError);
  });

  it("does not depend on any answer field", () => {
    const question = generatePaperFoldingQuestion("solver-independence", 4);
    const stripped = {
      prompt: { folds: question.prompt.folds, punches: question.prompt.punches },
      choices: question.choices.map(({ holes }) => ({ holes })),
    };
    expect(solvePaperFoldingQuestion(stripped)).toEqual([question.correctChoiceIndex]);
    expect(solvePaperFoldingHoles(stripped.prompt))
      .toEqual(question.choices[question.correctChoiceIndex]!.holes);

    // Tampering every answer-bearing field leaves the solver result intact:
    // its input type does not even carry them.
    const tampered: PaperFoldingQuestion = {
      ...question,
      correctChoiceIndex: (question.correctChoiceIndex + 1) % question.choices.length,
      fingerprints: { ...question.fingerprints, pattern: "tampered" },
      choices: question.choices.map((choice) => ({ ...choice, fingerprint: "tampered" })),
      explanation: { ...question.explanation, finalHoles: [], punchLayers: {} },
    };
    expect(solvePaperFoldingQuestion({
      prompt: { folds: tampered.prompt.folds, punches: tampered.prompt.punches },
      choices: tampered.choices.map(({ holes }) => ({ holes })),
    })).toEqual([question.correctChoiceIndex]);
  });

  it("validator fails when a second choice duplicates the correct pattern", () => {
    const question = generatePaperFoldingQuestion("solver-multi-solution", 3);
    const otherIndex = (question.correctChoiceIndex + 1) % question.choices.length;
    // Copy only the hole pattern, leaving the stale fingerprint in place:
    // a fingerprint-matching solver would miss this, the geometric one must not.
    const duplicated: PaperFoldingQuestion = {
      ...question,
      choices: question.choices.map((choice, index) => index === otherIndex
        ? { ...choice, holes: question.choices[question.correctChoiceIndex]!.holes }
        : choice),
    };
    const validation = validatePaperFoldingQuestion(duplicated);
    expect(validation.passed).toBe(false);
    expect(validation.matchingChoiceIndices).toHaveLength(2);
    expect(validation.checks.find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);
  });

  it("validator fails when no choice matches the solver hole set", () => {
    const question = generatePaperFoldingQuestion("solver-no-solution", 3);
    const correctHoles = question.choices[question.correctChoiceIndex]!.holes;
    const broken: PaperFoldingQuestion = {
      ...question,
      choices: question.choices.map((choice, index) => index === question.correctChoiceIndex
        ? { ...choice, holes: correctHoles.slice(1) }
        : choice),
    };
    const validation = validatePaperFoldingQuestion(broken);
    expect(validation.passed).toBe(false);
    expect(validation.matchingChoiceIndices).toEqual([]);
    expect(validation.checks.find(({ id }) => id === "exactly-one-answer")?.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "correct-index")?.passed).toBe(false);
  });

  it("validator fails when the annotated answer disagrees with the solver", () => {
    const question = generatePaperFoldingQuestion("solver-wrong-index", 3);
    const mislabeled: PaperFoldingQuestion = {
      ...question,
      correctChoiceIndex: (question.correctChoiceIndex + 1) % question.choices.length,
    };
    const validation = validatePaperFoldingQuestion(mislabeled);
    expect(validation.passed).toBe(false);
    expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
    expect(validation.checks.find(({ id }) => id === "exactly-one-answer")?.passed).toBe(true);
    expect(validation.checks.find(({ id }) => id === "correct-index")?.passed).toBe(false);
  });
});
