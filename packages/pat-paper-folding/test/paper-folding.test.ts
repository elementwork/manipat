import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  applyFold,
  buildPaperVisualFoldTransitions,
  classifyPunch,
  createInitialFoldState,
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
    question.prompt.folds.forEach((fold, index) => {
      expect(question.prompt.stepSvgs[index + 1]).toContain(
        fold.kind === "peel-back" ? 'data-panel-kind="peel-back"' : 'data-panel-kind="fold"',
      );
      expect(question.prompt.stepSvgs[index + 1])
        .toContain(`data-fold-kind="${fold.kind ?? "full"}"`);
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
    // Full punch: circle; half-hole punch on a folded edge: half-circle path.
    expect(finalStep).toMatch(/data-punch-kind="(full|half-hole)"/u);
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
      const validation = validatePaperFoldingQuestion(question);
      expect(validation.passed).toBe(true);
      expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      if (index === 0) {
        expect(canonicalStringify(question as unknown as JsonValue)).toBe(
          canonicalStringify(generatePaperFoldingQuestion("fold-0", band) as unknown as JsonValue),
        );
      }
    }
  }, 120_000);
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

describe("partial folds, peel-back, and half-holes (batch 4)", () => {
  const SQRT_HALF = Math.SQRT1_2;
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
    line: { point: [0, 0] as const, unitDirection: [SQRT_HALF, SQRT_HALF] as const },
    movingSide: 1 as const,
  };
  // Partial diagonal: crease x + y = 5 cuts off the top-right corner only.
  const partialCornerLarge = {
    id: "partial-corner-top-right-large",
    kind: "partial" as const,
    line: { point: [1, 4] as const, unitDirection: [SQRT_HALF, -SQRT_HALF] as const },
    movingSide: 1 as const,
  };
  // Partial strip: only the bottom half of the right strip folds in.
  const partialStripRightBottom = {
    id: "partial-strip-right-bottom",
    kind: "partial" as const,
    line: { point: [3, 0] as const, unitDirection: [0, 1] as const },
    movingSide: -1 as const,
    extent: { min: 0, max: 2 },
  };
  const peelBackCenter = {
    id: "peel-back-center-right-left",
    kind: "peel-back" as const,
    line: { point: [2, 0] as const, unitDirection: [0, 1] as const },
    movingSide: 1 as const,
  };

  it("partial diagonal folds only the corner (oracle)", () => {
    // Corner cells (2.5,3.5), (3.5,2.5), (3.5,3.5) land on (1.5,2.5),
    // (2.5,1.5), (1.5,1.5); the rest of the sheet never moves.
    expect(solvePaperFoldingHoles({ folds: [partialCornerLarge], punches: [[1.5, 2.5]] }))
      .toEqual([[1.5, 2.5], [2.5, 3.5]]);
    expect(solvePaperFoldingHoles({ folds: [partialCornerLarge], punches: [[1.5, 1.5]] }))
      .toEqual([[1.5, 1.5], [3.5, 3.5]]);
    // Untouched region: no mirrored hole is invented.
    expect(solvePaperFoldingHoles({ folds: [partialCornerLarge], punches: [[3.5, 0.5]] }))
      .toEqual([[3.5, 0.5]]);
    // Forward model agrees on which layers moved.
    const state = applyFold(createInitialFoldState(), partialCornerLarge);
    expect(state.layers.filter(({ transformHistory }) =>
      transformHistory[0]?.reflected === true)).toHaveLength(3);
  });

  it("partial strip folds only the crease segment (oracle)", () => {
    expect(solvePaperFoldingHoles({ folds: [partialStripRightBottom], punches: [[2.5, 0.5]] }))
      .toEqual([[2.5, 0.5], [3.5, 0.5]]);
    // Top half of the strip stayed put: single layer, no mirror.
    expect(solvePaperFoldingHoles({ folds: [partialStripRightBottom], punches: [[2.5, 3.5]] }))
      .toEqual([[2.5, 3.5]]);
    expect(solvePaperFoldingHoles({ folds: [partialStripRightBottom], punches: [[3.5, 3.5]] }))
      .toEqual([[3.5, 3.5]]);
  });

  it("peel-back moves only the top layer (oracle)", () => {
    // Fold right half over, then peel the flap back: each half is a single
    // layer again, so a punch yields one hole — not the mirrored pair a
    // point-only reverse unfold would invent for the departed flap.
    const folds = [centerRightLeft, peelBackCenter];
    expect(solvePaperFoldingHoles({ folds, punches: [[0.5, 0.5]] })).toEqual([[0.5, 0.5]]);
    expect(solvePaperFoldingHoles({ folds, punches: [[3.5, 0.5]] })).toEqual([[3.5, 0.5]]);
    // Forward model: after the peel every position is single-layer.
    const state = folds.reduce(applyFold, createInitialFoldState());
    expect(new Set(state.layers.map(({ currentCenter }) =>
      currentCenter.join(","))).size).toBe(16);
  });

  it("partial peel-back leaves part of the flap folded (oracle)", () => {
    const partialPeel = { ...peelBackCenter, id: "peel-back-part", extent: { min: -0.1, max: 2 } };
    const folds = [centerRightLeft, partialPeel];
    // Bottom rows peeled: single layer on both sides.
    expect(solvePaperFoldingHoles({ folds, punches: [[0.5, 0.5]] })).toEqual([[0.5, 0.5]]);
    expect(solvePaperFoldingHoles({ folds, punches: [[3.5, 1.5]] })).toEqual([[3.5, 1.5]]);
    // Top rows still folded double.
    expect(solvePaperFoldingHoles({ folds, punches: [[0.5, 3.5]] }))
      .toEqual([[0.5, 3.5], [3.5, 3.5]]);
  });

  it("peel-back after a quarter fold does not move single-layer regions", () => {
    const peelQuarter = {
      id: "peel-back-quarter-right-in",
      kind: "peel-back" as const,
      line: { point: [3, 0] as const, unitDirection: [0, 1] as const },
      movingSide: 1 as const,
    };
    const folds = [quarterRightIn, peelQuarter];
    expect(solvePaperFoldingHoles({ folds, punches: [[2.5, 0.5]] })).toEqual([[2.5, 0.5]]);
    expect(solvePaperFoldingHoles({ folds, punches: [[3.5, 0.5]] })).toEqual([[3.5, 0.5]]);
    expect(solvePaperFoldingHoles({ folds, punches: [[0.5, 0.5]] })).toEqual([[0.5, 0.5]]);
  });

  it("half-hole punches mirror-complete into one complete hole (oracle)", () => {
    // On the center crease / folded edge.
    expect(solvePaperFoldingHoles({ folds: [centerRightLeft], punches: [[2, 0.5]] }))
      .toEqual([[2, 0.5]]);
    // On a quarter-fold edge.
    expect(solvePaperFoldingHoles({ folds: [quarterRightIn], punches: [[3, 0.5]] }))
      .toEqual([[3, 0.5]]);
    // On a diagonal folded edge.
    expect(solvePaperFoldingHoles({ folds: [diagonalUpperLower], punches: [[1.5, 1.5]] }))
      .toEqual([[1.5, 1.5]]);
    // On a partial-diagonal crease (x + y = 6 corner).
    const partialCorner = {
      id: "partial-corner-top-right",
      kind: "partial" as const,
      line: { point: [2, 4] as const, unitDirection: [SQRT_HALF, -SQRT_HALF] as const },
      movingSide: 1 as const,
    };
    expect(solvePaperFoldingHoles({ folds: [partialCorner], punches: [[2.5, 3.5]] }))
      .toEqual([[2.5, 3.5]]);
    // Half-hole after two folds completes at both mirrored rows.
    expect(solvePaperFoldingHoles({
      folds: [centerRightLeft, centerTopBottom],
      punches: [[2, 0.5]],
    })).toEqual([[2, 0.5], [2, 3.5]]);
    expect(classifyPunch([centerRightLeft], [2, 0.5])).toBe("half-hole");
    expect(classifyPunch([centerRightLeft], [0.5, 0.5])).toBe("full");
    // A punch on an interior crease (paper on both sides) is not a half-hole.
    expect(classifyPunch([partialStripRightBottom], [3, 2.5])).toBe("full");
  });

  it("renders peel-back panels labelled and half-hole punches as half-circles", () => {
    const folds = [centerRightLeft, peelBackCenter];
    const peelPanel = renderFoldStep(folds, [[0.5, 0.5]], 2);
    expect(peelPanel).toContain('data-panel-kind="peel-back"');
    expect(peelPanel).toContain('data-fold-kind="peel-back"');
    expect(peelPanel).toContain('data-completed-fold-count="2"');
    const partialPanel = renderFoldStep([partialCornerLarge], [[1.5, 2.5]], 1);
    expect(partialPanel).toContain('data-fold-kind="partial"');
    // Folded footprint is the pentagon left after the corner folds over:
    // only the dashed original-position square still reaches corner (4,4).
    expect(partialPanel.match(/4,4/gu)).toHaveLength(1);
    const punchPanel = renderFoldStep([centerRightLeft], [[2, 0.5]], 2);
    expect(punchPanel).toContain('data-panel-kind="punch"');
    expect(punchPanel).toContain('data-punch-kind="half-hole"');
    expect(punchPanel).toContain('data-half-hole-count="1"');
    expect(punchPanel).toContain("<path");
  });

  it("validator rejects half-holes in choices and ambiguous punches", () => {
    // Find a generated half-hole question to mutate.
    let question: PaperFoldingQuestion | undefined;
    for (let index = 0; index < 200 && question === undefined; index += 1) {
      const candidate = generatePaperFoldingQuestion(`half-hole-negative-${index}`, 5);
      if (candidate.metadata.halfHoleCount === 1) question = candidate;
    }
    expect(question).toBeDefined();
    const q = question!;
    expect(validatePaperFoldingQuestion(q).passed).toBe(true);
    // Correct choice shows complete holes only.
    const correct = q.choices[q.correctChoiceIndex]!;
    expect(correct.svg).not.toContain("half-hole");
    expect(correct.svg.match(/data-hole="full"/gu)).toHaveLength(correct.holes.length);
    // A choice with a hole on the sheet edge is a half-hole in the pattern.
    const edgeHole: PaperFoldingQuestion = {
      ...q,
      choices: q.choices.map((choice, index) => index === q.correctChoiceIndex
        ? { ...choice, holes: [[4, 0.5] as const, ...choice.holes.slice(1)] }
        : choice),
    };
    const edgeValidation = validatePaperFoldingQuestion(edgeHole);
    expect(edgeValidation.passed).toBe(false);
    expect(edgeValidation.checks.find(({ id }) => id === "no-half-holes-in-choices")?.passed)
      .toBe(false);
    // Duplicating the correct pattern is a multi-solution even with new folds.
    const otherIndex = (q.correctChoiceIndex + 1) % q.choices.length;
    const duplicated: PaperFoldingQuestion = {
      ...q,
      choices: q.choices.map((choice, index) => index === otherIndex
        ? { ...choice, holes: correct.holes }
        : choice),
    };
    expect(validatePaperFoldingQuestion(duplicated).matchingChoiceIndices).toHaveLength(2);
    // Deleting a hole from the correct choice leaves no solution.
    const broken: PaperFoldingQuestion = {
      ...q,
      choices: q.choices.map((choice, index) => index === q.correctChoiceIndex
        ? { ...choice, holes: correct.holes.slice(1) }
        : choice),
    };
    expect(validatePaperFoldingQuestion(broken).matchingChoiceIndices).toEqual([]);
    // Metadata that disagrees with the fold program is rejected.
    const badMetadata: PaperFoldingQuestion = {
      ...q,
      metadata: { ...q.metadata, halfHoleCount: 0 },
    };
    expect(validatePaperFoldingQuestion(badMetadata).checks
      .find(({ id }) => id === "metadata-consistent")?.passed).toBe(false);
  });

  it("exposes fold kinds and half-hole counts in metadata at d3/d5 rates", () => {
    for (const [difficulty, bounds] of [
      [3, { partial: 0.08, peel: 0.04, half: 0.1 }],
      [5, { partial: 0.12, peel: 0.06, half: 0.25 }],
    ] as const) {
      const total = 240;
      let partial = 0;
      let peel = 0;
      let half = 0;
      for (let index = 0; index < total; index += 1) {
        const question = generatePaperFoldingQuestion(
          `batch4-rate-d${difficulty}-${index}`,
          difficulty,
        );
        expect(question.metadata.foldKinds).toEqual(
          question.prompt.folds.map((fold) => fold.kind ?? "full"),
        );
        expect(question.prompt.stepSvgs).toHaveLength(question.prompt.folds.length + 2);
        expect(question.choices.every(({ svg }) => !svg.includes("half-hole"))).toBe(true);
        if ((question.metadata.partialFoldCount as number) > 0) partial += 1;
        if ((question.metadata.peelBackCount as number) > 0) peel += 1;
        if ((question.metadata.halfHoleCount as number) > 0) half += 1;
      }
      expect(partial / total).toBeGreaterThan(bounds.partial);
      expect(peel / total).toBeGreaterThan(bounds.peel);
      expect(half / total).toBeGreaterThan(bounds.half);
    }
  }, 60_000);
});
