import { describe, expect, it } from "vitest";
import golden from "../../../fixtures/readable-golden.json";
import { VoxelStructure, solveCubeStructure } from "../src/index.js";

/**
 * Readable golden (batch 6): hand-counted tally in
 * fixtures/readable-golden.json (derivation recorded there), including a
 * floating cube whose exposed underside IS painted (only the
 * ground-resting bottom is unpainted, Research §9.3).
 */
describe("readable golden: cube tally", () => {
  it("matches the hand-counted painted-face tally", () => {
    const structure = new VoxelStructure(golden.cubeTally.coordinates);
    const solution = solveCubeStructure(structure);
    expect(solution.counts).toEqual(golden.cubeTally.counts);
    const total = Object.values(solution.counts).reduce((sum, count) => sum + count, 0);
    expect(total).toBe(golden.cubeTally.coordinates.length);
  });
});
