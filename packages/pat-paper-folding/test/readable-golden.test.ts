import { describe, expect, it } from "vitest";
import golden from "../../../fixtures/readable-golden.json";
import { solvePaperFoldingHoles } from "../src/index.js";

/**
 * Readable golden (batch 6): hand-derived hole set in
 * fixtures/readable-golden.json — a crease-centered half-hole punch
 * mirror-completes to one whole hole; an interior punch mirrors to a pair.
 */
describe("readable golden: half-hole paper folding", () => {
  it("matches the hand-derived hole set", () => {
    const holes = solvePaperFoldingHoles({
      folds: [{
        id: "center-right-left",
        line: { point: [2, 0] as const, unitDirection: [0, 1] as const },
        movingSide: -1 as const,
      }],
      punches: [[2, 0.5], [0.5, 3.5]],
    });
    const sorted = [...holes].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    expect(sorted).toEqual(golden.paperHalfHole.holes);
  });
});
