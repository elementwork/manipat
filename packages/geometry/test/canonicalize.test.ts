import { describe, expect, it } from "vitest";
import {
  canonicalizeSilhouette,
  silhouetteFingerprint,
  signedPolygonArea,
} from "../src/index.js";

describe("canonical silhouettes", () => {
  it("normalizes winding and starting vertex", () => {
    const first = canonicalizeSilhouette({
      polygons: [[[2, 0], [0, 0], [0, 1], [2, 1]]],
      bounds: { min: [0, 0], max: [2, 1] },
    });
    const second = canonicalizeSilhouette({
      polygons: [[[0, 1], [0, 0], [2, 0], [2, 1]]],
      bounds: { min: [0, 0], max: [2, 1] },
    });
    expect(signedPolygonArea(first.polygons[0] ?? [])).toBeGreaterThan(0);
    expect(silhouetteFingerprint(first)).toBe(silhouetteFingerprint(second));
  });

  it("drops interior contours from physical-fit silhouettes", () => {
    const result = canonicalizeSilhouette({
      polygons: [
        [[0, 0], [10, 0], [10, 10], [0, 10]],
        [[2, 2], [2, 3], [3, 3], [3, 2]],
      ],
      bounds: { min: [0, 0], max: [10, 10] },
    });
    expect(result.polygons).toHaveLength(1);
  });

  // Regression (audit P0-9): a projection falling into two disjoint blocks
  // must keep both blocks. Keeping only the largest produced an opening the
  // object physically cannot pass through.
  it("preserves every disjoint outer component", () => {
    const leftBlock = [[-20, -5], [-8, -5], [-8, 5], [-20, 5]] as const;
    const rightBlock = [[8, -4], [18, -4], [18, 6], [8, 6]] as const;
    const result = canonicalizeSilhouette({
      polygons: [rightBlock, leftBlock],
      bounds: { min: [-20, -5], max: [18, 6] },
    });
    expect(result.polygons).toHaveLength(2);
    expect(result.bounds).toEqual({ min: [-20, -5], max: [18, 6] });
    // Largest component first, regardless of input order.
    expect(result.polygons[0]).toContainEqual([-20, -5]);
    expect(result.polygons[1]).toContainEqual([8, -4]);

    const reversedInput = canonicalizeSilhouette({
      polygons: [leftBlock, rightBlock],
      bounds: { min: [-20, -5], max: [18, 6] },
    });
    expect(silhouetteFingerprint(result)).toBe(silhouetteFingerprint(reversedInput));

    // The two-block silhouette must not fingerprint-collide with either
    // single block (the old largest-only behavior did exactly that).
    const singleBlock = canonicalizeSilhouette({
      polygons: [leftBlock],
      bounds: { min: [-20, -5], max: [-8, 5] },
    });
    expect(silhouetteFingerprint(result)).not.toBe(silhouetteFingerprint(singleBlock));
  });

  it("drops holes but keeps an island inside a void as its own component", () => {
    const result = canonicalizeSilhouette({
      polygons: [
        [[0, 0], [30, 0], [30, 30], [0, 30]],
        // Hole contour (odd containment depth): dropped.
        [[5, 5], [25, 5], [25, 25], [5, 25]],
        // Island of material inside the void (even depth): kept.
        [[12, 12], [18, 12], [18, 18], [12, 18]],
      ],
      bounds: { min: [0, 0], max: [30, 30] },
    });
    expect(result.polygons).toHaveLength(2);
    expect(result.polygons[1]).toContainEqual([12, 12]);
  });
});
