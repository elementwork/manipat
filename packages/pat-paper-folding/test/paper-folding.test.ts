import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  buildPaperVisualFoldTransitions,
  generatePaperFoldingQuestion,
  paperPanelCount,
  reflectPoint,
  renderFoldStep,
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
