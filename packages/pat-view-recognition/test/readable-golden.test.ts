import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  createManifoldKernel,
  createOrthographicView,
} from "@manipat/geometry";
import type { Segment2 } from "@manipat/core";
import { describe, expect, it } from "vitest";
import golden from "../../../fixtures/readable-golden.json";

/**
 * Readable golden (batch 6): hand-derived segment tables in
 * fixtures/readable-golden.json lock the actual drawing (which lines are
 * solid/dashed and where), not just a fingerprint. Atomic arrangement
 * splits at T junctions are allowed: each expected segment must be fully
 * covered by actual segments of the same visibility, and total drawn
 * length per visibility must match exactly, so no extra/missing line can
 * hide behind a split.
 */
type ExpectedSegment = readonly [readonly [number, number], readonly [number, number]];

const length = (segment: Segment2): number =>
  Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]);

const totalLength = (segments: readonly Segment2[]): number =>
  segments.reduce((sum, segment) => sum + length(segment), 0);

/** True when actual collinear segments jointly cover the expected segment. */
const covers = (actual: readonly Segment2[], expected: ExpectedSegment): boolean => {
  const [a, b] = expected;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const expectedLength = Math.hypot(dx, dy);
  const ux = dx / expectedLength;
  const uy = dy / expectedLength;
  const intervals: Array<readonly [number, number]> = [];
  for (const segment of actual) {
    // Collinearity: both endpoints on the expected line (cross product ~ 0).
    const crossA = (segment.a[0] - a[0]) * uy - (segment.a[1] - a[1]) * ux;
    const crossB = (segment.b[0] - a[0]) * uy - (segment.b[1] - a[1]) * ux;
    if (Math.abs(crossA) > 1e-6 || Math.abs(crossB) > 1e-6) continue;
    const tA = (segment.a[0] - a[0]) * ux + (segment.a[1] - a[1]) * uy;
    const tB = (segment.b[0] - a[0]) * ux + (segment.b[1] - a[1]) * uy;
    intervals.push([Math.min(tA, tB), Math.max(tA, tB)]);
  }
  intervals.sort((left, right) => left[0] - right[0]);
  let coveredTo = 0;
  for (const [start, end] of intervals) {
    if (start > coveredTo + 1e-6) return false;
    coveredTo = Math.max(coveredTo, end);
  }
  return coveredTo >= expectedLength - 1e-6;
};

const expectView = (
  actual: { readonly visible: readonly Segment2[]; readonly hidden: readonly Segment2[] },
  expected: { readonly visible: readonly ExpectedSegment[]; readonly hidden: readonly ExpectedSegment[] },
): void => {
  for (const segment of expected.visible) expect(covers(actual.visible, segment)).toBe(true);
  for (const segment of expected.hidden) expect(covers(actual.hidden, segment)).toBe(true);
  const expectedVisibleLength = expected.visible.reduce(
    (sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]),
    0,
  );
  const expectedHiddenLength = expected.hidden.reduce(
    (sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]),
    0,
  );
  expect(totalLength(actual.visible)).toBeCloseTo(expectedVisibleLength, 6);
  expect(totalLength(actual.hidden)).toBeCloseTo(expectedHiddenLength, 6);
};

describe("readable golden: through-hole block segment tables", () => {
  it("matches the hand-derived front/top/end drawings", async () => {
    const kernel = await createManifoldKernel();
    using body = kernel.cube([60, 50, 40], true);
    using holeBase = kernel.cube([20, 60, 16], true);
    using hole = kernel.translate(holeBase, [10, 0, 0]);
    using solid = kernel.difference(body, hole);
    const mesh = kernel.getMesh(solid);
    const options = { subdivisions: 6, visibilityRule: "midpoint" } as const;
    expectView(createOrthographicView(mesh, FRONT_FRAME, options), golden.tfeThroughHoleBlock.front);
    expectView(createOrthographicView(mesh, TOP_FRAME, options), golden.tfeThroughHoleBlock.top);
    expectView(createOrthographicView(mesh, RIGHT_END_FRAME, options), golden.tfeThroughHoleBlock.end);
  });
});
