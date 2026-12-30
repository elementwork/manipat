import { describe, expect, it } from "vitest";
import type { Segment2 } from "@manipat/core";
import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  canonicalizeOrthographicView,
  createManifoldKernel,
  createOrthographicView,
  type CanonicalMesh,
  type OrthographicView,
  type OrthographicViewOptions,
} from "../src/index.js";

/**
 * Batch 3 known-answer ("oracle") tests for geometry precision.
 *
 * These tests are written against the batch-3 semantics, not against
 * whatever the implementation happens to produce today:
 *
 * - Hidden-line intervals are exact: an occluder boundary cuts an edge at
 *   the true projected endpoint, independent of the sampling subdivisions
 *   (production TFE options, subdivisions: 6, are used throughout).
 * - Canonicalization builds the segment arrangement: segments split at
 *   T-junctions and crossings, collinear overlaps merge, degree-2
 *   collinear joints disappear, and solid (visible) coverage removes the
 *   covered part of hidden segments ("solid wins"), even when the solid
 *   coverage is assembled from several collinear pieces. The canonical
 *   form therefore depends only on the drawing, not on how it was
 *   segmented, and neither does the fingerprint.
 * - Tolerances are scale-relative: scaling a mesh by 0.1 or 10 changes
 *   neither the visible/hidden topology nor the fingerprint.
 * - Shallow creases below 32 degrees are suppressed unless the edge is a
 *   true view silhouette; 32-segment cylinders keep their silhouette
 *   within r(1 - cos(pi/32)) ≈ 0.48% of r (bound: 0.5% of r) with no
 *   facet clutter.
 *
 * Every expected segment set below is derived by hand from the solid
 * geometry (axes: +X right, +Y back, +Z up; FRONT looks along +Y from
 * -Y, TOP looks down -Z with +Y up-page, RIGHT_END looks along -X from
 * +X with +Y to the right). Tolerances are relative to the drawing
 * extent or to the feature radius, never bare absolutes.
 */

const VIEW_OPTIONS: OrthographicViewOptions = {
  subdivisions: 6,
  visibilityRule: "midpoint",
};

/** Relative tolerance: `fraction` of the drawing extent. */
const relTol = (extent: number, fraction = 1e-4): number => extent * fraction;

const seg = (ax: number, ay: number, bx: number, by: number): Segment2 => ({
  a: [ax, ay],
  b: [bx, by],
});

const describeSegment = ({ a, b }: Segment2): string =>
  `(${a[0]},${a[1]})-(${b[0]},${b[1]})`;

const endpointsMatch = (
  actual: Segment2,
  expected: Segment2,
  tolerance: number,
): boolean => {
  const close = (p: Segment2["a"], q: Segment2["a"]): boolean =>
    Math.abs(p[0] - q[0]) <= tolerance && Math.abs(p[1] - q[1]) <= tolerance;
  return (close(actual.a, expected.a) && close(actual.b, expected.b))
    || (close(actual.a, expected.b) && close(actual.b, expected.a));
};

/**
 * Assert the actual segment list is exactly the expected set: same count,
 * every expected segment matched by a distinct actual segment whose
 * endpoints agree within `tolerance` (either orientation).
 */
const expectSegmentSet = (
  actual: readonly Segment2[],
  expected: readonly Segment2[],
  tolerance: number,
  label: string,
): void => {
  const unmatched = [...actual];
  const problems: string[] = [];
  for (const wanted of expected) {
    const index = unmatched.findIndex((candidate) =>
      endpointsMatch(candidate, wanted, tolerance));
    if (index === -1) {
      problems.push(`${label}: missing ${describeSegment(wanted)}`);
    } else {
      unmatched.splice(index, 1);
    }
  }
  for (const extra of unmatched) {
    problems.push(`${label}: unexpected ${describeSegment(extra)}`);
  }
  expect(problems).toEqual([]);
};

const expectSegmentPresent = (
  actual: readonly Segment2[],
  expected: Segment2,
  tolerance: number,
  label: string,
): void => {
  expect(
    actual.some((candidate) => endpointsMatch(candidate, expected, tolerance)),
    `${label}: expected ${describeSegment(expected)} in [${actual.map(describeSegment).join(" ")}]`,
  ).toBe(true);
};

/** Deterministic PRNG for the segmentation-invariance property test. */
const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

describe("known-answer orthographic views (batch 3 precision)", () => {
  // L-profile prism, flush front/back: lower block x[-30,30] y[-15,15]
  // z[-20,0], upper block x[-30,0] y[-15,15] z[0,20].
  const steppedBlockMesh = async (): Promise<CanonicalMesh> => {
    const kernel = await createManifoldKernel();
    using lowerBase = kernel.cube([60, 30, 20], true);
    using lower = kernel.translate(lowerBase, [0, 0, -10]);
    using upperBase = kernel.cube([30, 30, 20], true);
    using upper = kernel.translate(upperBase, [-15, 0, 10]);
    using solid = kernel.union([lower, upper]);
    return kernel.getMesh(solid);
  };

  it("draws the stepped block front view segment for segment", async () => {
    // FRONT (x,z): the L outline only; every back edge projects onto a
    // front edge, so nothing is dashed.
    const front = createOrthographicView(
      await steppedBlockMesh(),
      FRONT_FRAME,
      VIEW_OPTIONS,
    );
    expectSegmentSet(front.visible, [
      seg(-30, -20, 30, -20),
      seg(30, -20, 30, 0),
      seg(30, 0, 0, 0),
      seg(0, 0, 0, 20),
      seg(0, 20, -30, 20),
      seg(-30, 20, -30, -20),
    ], relTol(60), "stepped front visible");
    expectSegmentSet(front.hidden, [], relTol(60), "stepped front hidden");
  });

  it("draws the stepped block top view segment for segment", async () => {
    // TOP (x,y): outer rectangle plus the riser line x=0. The concave
    // step edge also projects onto x=0 but is covered by the solid riser
    // top edge. The arrangement splits the rectangle's top/bottom sides
    // at the T-junctions (0,-15) and (0,15).
    const top = createOrthographicView(
      await steppedBlockMesh(),
      TOP_FRAME,
      VIEW_OPTIONS,
    );
    expectSegmentSet(top.visible, [
      seg(-30, -15, 0, -15),
      seg(0, -15, 30, -15),
      seg(30, -15, 30, 15),
      seg(30, 15, 0, 15),
      seg(0, 15, -30, 15),
      seg(-30, 15, -30, -15),
      seg(0, -15, 0, 15),
    ], relTol(60), "stepped top visible");
    expectSegmentSet(top.hidden, [], relTol(60), "stepped top hidden");
  });

  // Block x[-30,30] y[-15,15] z[-20,20] with a vertical through hole
  // of radius 8 (32 segments) centred at (10,0).
  const holeRadius = 8;
  const holeBlockMesh = async (): Promise<CanonicalMesh> => {
    const kernel = await createManifoldKernel();
    using body = kernel.cube([60, 30, 40], true);
    using cutterBase = kernel.cylinder(60, holeRadius, holeRadius, 32, true);
    using cutter = kernel.translate(cutterBase, [10, 0, 0]);
    using solid = kernel.difference(body, cutter);
    return kernel.getMesh(solid);
  };

  it("draws the through-hole block front view segment for segment", async () => {
    const radius = holeRadius;
    // FRONT (x,z): rectangle; the hole's silhouette generators at
    // x = 10 ± r are hidden behind the front wall (dashed). The rim
    // polygons project onto the top/bottom sides, which the arrangement
    // splits at the dashed lines' endpoints. Silhouette x may sit up to
    // r(1-cos(pi/32)) inside 10 ± r, hence the radius-relative tolerance.
    const front = createOrthographicView(
      await holeBlockMesh(),
      FRONT_FRAME,
      VIEW_OPTIONS,
    );
    const frontTol = radius * 0.006;
    expectSegmentSet(front.visible, [
      seg(-30, -20, 2, -20),
      seg(2, -20, 18, -20),
      seg(18, -20, 30, -20),
      seg(30, -20, 30, 20),
      seg(30, 20, 18, 20),
      seg(18, 20, 2, 20),
      seg(2, 20, -30, 20),
      seg(-30, 20, -30, -20),
    ], frontTol, "hole front visible");
    expectSegmentSet(front.hidden, [
      seg(2, -20, 2, 20),
      seg(18, -20, 18, 20),
    ], frontTol, "hole front hidden");
  });

  it("draws the through-hole block top view segment for segment", async () => {
    const radius = holeRadius;
    // TOP (x,y): rectangle plus the 32-gon rim; the bottom rim coincides
    // with the top rim and is removed by solid-over-hidden priority.
    const top = createOrthographicView(
      await holeBlockMesh(),
      TOP_FRAME,
      VIEW_OPTIONS,
    );
    expect(top.hidden).toHaveLength(0);
    expect(top.visible).toHaveLength(4 + 32);
    for (const side of [
      seg(-30, -15, 30, -15),
      seg(30, -15, 30, 15),
      seg(30, 15, -30, 15),
      seg(-30, 15, -30, -15),
    ]) {
      expectSegmentPresent(top.visible, side, relTol(60), "hole top rectangle");
    }
    const rim = top.visible.filter(({ a, b }) =>
      Math.abs(Math.hypot(a[0] - 10, a[1]) - radius) <= radius * 0.001
      && Math.abs(Math.hypot(b[0] - 10, b[1]) - radius) <= radius * 0.001);
    expect(rim).toHaveLength(32);
    const chord = 2 * radius * Math.sin(Math.PI / 32);
    for (const { a, b } of rim) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      expect(Math.abs(length - chord)).toBeLessThanOrEqual(chord * 0.01);
    }
  });

  // Back bar x[-40,40] y[10,20] z[-5,5]; narrow front pillar
  // x[-3,3] y[-20,-10] z[-15,15]. The pillar hides only the middle
  // 6 units of the bar's 80-unit top/bottom edges (6 < 80/6), a span
  // narrower than one production subdivision fragment: exact interval
  // clipping must still find it with endpoints at x = ±3.
  const narrowOcclusionView = async (): Promise<OrthographicView> => {
    const kernel = await createManifoldKernel();
    using barBase = kernel.cube([80, 10, 10], true);
    using bar = kernel.translate(barBase, [0, 15, 0]);
    using pillarBase = kernel.cube([6, 10, 30], true);
    using pillar = kernel.translate(pillarBase, [0, -15, 0]);
    using solid = kernel.union([bar, pillar]);
    return createOrthographicView(kernel.getMesh(solid), FRONT_FRAME, VIEW_OPTIONS);
  };

  it("keeps both sides of a narrowly occluded long edge visible", async () => {
    const view = await narrowOcclusionView();

    // Pillar verticals split where the bar's z=±5 lines cross them;
    // bar edges are visible on both sides of the pillar.
    expectSegmentSet(view.visible, [
      seg(-40, 5, -3, 5),
      seg(3, 5, 40, 5),
      seg(-40, -5, -3, -5),
      seg(3, -5, 40, -5),
      seg(-40, -5, -40, 5),
      seg(40, -5, 40, 5),
      seg(-3, -15, -3, -5),
      seg(-3, -5, -3, 5),
      seg(-3, 5, -3, 15),
      seg(3, -15, 3, -5),
      seg(3, -5, 3, 5),
      seg(3, 5, 3, 15),
      seg(-3, 15, 3, 15),
      seg(-3, -15, 3, -15),
    ], relTol(80), "narrow occlusion visible");
  });

  it("cuts an exact hidden interval where a narrow pillar occludes a long edge", async () => {
    const view = await narrowOcclusionView();
    expectSegmentSet(view.hidden, [
      seg(-3, 5, 3, 5),
      seg(-3, -5, 3, -5),
    ], relTol(80), "narrow occlusion hidden");

    // The hidden interval endpoints themselves, stated directly.
    const topHidden = view.hidden.find(({ a, b }) =>
      Math.abs(a[1] - 5) <= relTol(80) && Math.abs(b[1] - 5) <= relTol(80));
    expect(topHidden).toBeDefined();
    if (topHidden !== undefined) {
      const [left, right] = [topHidden.a[0], topHidden.b[0]].sort((x, y) => x - y);
      expect(Math.abs((left ?? 0) - -3)).toBeLessThanOrEqual(relTol(80));
      expect(Math.abs((right ?? 0) - 3)).toBeLessThanOrEqual(relTol(80));
      expect((right ?? 0) - (left ?? 0)).toBeLessThan(80 / 6);
    }
  });
});

describe("canonicalizeOrthographicView arrangement (batch 3)", () => {
  // Endpoint agreement to 1e-6 of the drawing extent: far tighter than
  // any feature spacing here, loose enough for relative-epsilon
  // snapping inside the arrangement.
  const tol = relTol(24, 1e-6);

  it("merges collinear overlaps and keeps disjoint runs separate", () => {
    const view = canonicalizeOrthographicView(FRONT_FRAME, [
      seg(0, 0, 10, 0),
      seg(14, 0, 4, 0), // reversed overlap of the first
      seg(20, 0, 24, 0),
    ], []);
    expectSegmentSet(view.visible, [
      seg(0, 0, 14, 0),
      seg(20, 0, 24, 0),
    ], tol, "collinear overlap visible");
    expectSegmentSet(view.hidden, [], tol, "collinear overlap hidden");
  });

  it("splits a segment at a T-junction", () => {
    const view = canonicalizeOrthographicView(FRONT_FRAME, [
      seg(0, 0, 10, 0),
      seg(5, 0, 5, 6),
    ], []);
    expectSegmentSet(view.visible, [
      seg(0, 0, 5, 0),
      seg(5, 0, 10, 0),
      seg(5, 0, 5, 6),
    ], tol, "T-junction visible");
    expectSegmentSet(view.hidden, [], tol, "T-junction hidden");
  });

  it("splits both segments at a crossing", () => {
    const view = canonicalizeOrthographicView(FRONT_FRAME, [
      seg(0, 0, 10, 10),
      seg(0, 10, 10, 0),
    ], []);
    expectSegmentSet(view.visible, [
      seg(0, 0, 5, 5),
      seg(5, 5, 10, 10),
      seg(0, 10, 5, 5),
      seg(5, 5, 10, 0),
    ], tol, "crossing visible");
    expectSegmentSet(view.hidden, [], tol, "crossing hidden");
  });

  it("removes the solid-covered part of a hidden segment, including multi-piece coverage", () => {
    // Hidden (0,0)-(20,0); solid covers [2,9] assembled from two pieces
    // and [14,22] extending past the hidden end. Only [0,2] and [9,14]
    // of the hidden segment survive.
    const view = canonicalizeOrthographicView(FRONT_FRAME, [
      seg(2, 0, 6, 0),
      seg(9, 0, 6, 0),
      seg(14, 0, 22, 0),
    ], [
      seg(0, 0, 20, 0),
    ]);
    expectSegmentSet(view.visible, [
      seg(2, 0, 9, 0),
      seg(14, 0, 22, 0),
    ], tol, "solid-wins visible");
    expectSegmentSet(view.hidden, [
      seg(0, 0, 2, 0),
      seg(9, 0, 14, 0),
    ], tol, "solid-wins hidden");

    // Fully covered by pieces: nothing dashed remains.
    const covered = canonicalizeOrthographicView(FRONT_FRAME, [
      seg(0, 0, 7, 0),
      seg(7, 0, 20, 0),
    ], [
      seg(3, 0, 17, 0),
    ]);
    expectSegmentSet(covered.visible, [seg(0, 0, 20, 0)], tol, "fully covered visible");
    expectSegmentSet(covered.hidden, [], tol, "fully covered hidden");
  });

  // One fixed drawing: rectangle, an interior vertical T-joining the
  // top/bottom sides, and a hidden horizontal crossing that vertical.
  const drawingVisible: readonly Segment2[] = [
    seg(0, 0, 20, 0),
    seg(20, 0, 20, 12),
    seg(20, 12, 0, 12),
    seg(0, 12, 0, 0),
    seg(8, 0, 8, 12),
  ];
  const drawingHidden: readonly Segment2[] = [seg(2, 6, 18, 6)];

  it("canonicalizes the reference drawing to its arrangement", () => {
    const view = canonicalizeOrthographicView(FRONT_FRAME, drawingVisible, drawingHidden);
    expectSegmentSet(view.visible, [
      seg(0, 0, 8, 0),
      seg(8, 0, 20, 0),
      seg(20, 0, 20, 12),
      seg(20, 12, 8, 12),
      seg(8, 12, 0, 12),
      seg(0, 12, 0, 0),
      seg(8, 0, 8, 6),
      seg(8, 6, 8, 12),
    ], tol, "reference drawing visible");
    expectSegmentSet(view.hidden, [
      seg(2, 6, 8, 6),
      seg(8, 6, 18, 6),
    ], tol, "reference drawing hidden");
  });

  /**
   * Re-segment the reference drawing: split every segment at random
   * dyadic fractions (exactly representable, so the drawing itself is
   * unchanged), flip some pieces, duplicate some, and shuffle. The
   * canonical form must not notice.
   */
  const resegmentedDrawing = (seed: number): {
    visible: Segment2[];
    hidden: Segment2[];
  } => {
    const random = mulberry32(seed);
    const split = (segment: Segment2): Segment2[] => {
      const cuts = new Set<number>([0, 16]);
      const pieces = 1 + Math.floor(random() * 4);
      for (let index = 0; index < pieces; index += 1) {
        cuts.add(1 + Math.floor(random() * 15));
      }
      const sorted = [...cuts].sort((x, y) => x - y);
      const pointAt = (sixteenths: number): Segment2["a"] => [
        segment.a[0] + (segment.b[0] - segment.a[0]) * sixteenths / 16,
        segment.a[1] + (segment.b[1] - segment.a[1]) * sixteenths / 16,
      ];
      const result: Segment2[] = [];
      for (let index = 0; index + 1 < sorted.length; index += 1) {
        const piece: Segment2 = {
          a: pointAt(sorted[index] ?? 0),
          b: pointAt(sorted[index + 1] ?? 16),
        };
        result.push(random() < 0.5 ? piece : { a: piece.b, b: piece.a });
        if (random() < 0.2) result.push(piece);
      }
      return result;
    };
    const shuffle = (segments: Segment2[]): Segment2[] => {
      for (let index = segments.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(random() * (index + 1));
        const held = segments[index];
        const other = segments[swap];
        if (held !== undefined && other !== undefined) {
          segments[index] = other;
          segments[swap] = held;
        }
      }
      return segments;
    };
    return {
      visible: shuffle(drawingVisible.flatMap(split)),
      hidden: shuffle(drawingHidden.flatMap(split)),
    };
  };

  it("is invariant under re-segmentation of the same drawing (property)", () => {
    const reference = canonicalizeOrthographicView(
      FRONT_FRAME,
      drawingVisible,
      drawingHidden,
    );
    for (let trial = 0; trial < 40; trial += 1) {
      const { visible, hidden } = resegmentedDrawing(0xba7c3 + trial);
      const view = canonicalizeOrthographicView(FRONT_FRAME, visible, hidden);
      expectSegmentSet(view.visible, reference.visible, tol, `trial ${trial} visible`);
      expectSegmentSet(view.hidden, reference.hidden, tol, `trial ${trial} hidden`);
    }
  });

  it("fingerprints re-segmentations of the same drawing identically (property)", () => {
    const reference = canonicalizeOrthographicView(
      FRONT_FRAME,
      drawingVisible,
      drawingHidden,
    );
    for (let trial = 0; trial < 40; trial += 1) {
      const { visible, hidden } = resegmentedDrawing(0xba7c3 + trial);
      const view = canonicalizeOrthographicView(FRONT_FRAME, visible, hidden);
      expect(view.fingerprint, `trial ${trial}`).toBe(reference.fingerprint);
    }
  });
});

describe("curved-surface outlines (batch 3)", () => {
  it("keeps 32-segment cylinder silhouettes within 0.5% of r with no facet clutter", async () => {
    const radius = 15;
    // The chord bound the 32-segment choice is based on.
    expect(1 - Math.cos(Math.PI / 32)).toBeLessThanOrEqual(0.005);

    const kernel = await createManifoldKernel();
    using cylinder = kernel.cylinder(40, radius, radius, 32, true);
    const mesh = kernel.getMesh(cylinder);

    // FRONT: rectangle outline only. The two silhouette generators are
    // the sole verticals, at |x| within 0.5% of r of the true ±r, and
    // no facet edge survives crease suppression.
    const front = createOrthographicView(mesh, FRONT_FRAME, VIEW_OPTIONS);
    expect(front.hidden).toHaveLength(0);
    expect(front.visible.length).toBeLessThanOrEqual(6);
    const verticals = front.visible.filter(({ a, b }) =>
      Math.abs(b[0] - a[0]) <= relTol(40) && Math.abs(b[1] - a[1]) > relTol(40));
    expect(verticals).toHaveLength(2);
    const silhouetteXs = verticals.map(({ a }) => a[0]).sort((x, y) => x - y);
    expect(silhouetteXs[0]).toBeLessThan(0);
    expect(silhouetteXs[1]).toBeGreaterThan(0);
    for (const x of silhouetteXs) {
      expect(Math.abs(x)).toBeGreaterThanOrEqual(radius * (1 - 0.005));
      expect(Math.abs(x)).toBeLessThanOrEqual(radius * (1 + 1e-6));
    }
    for (const vertical of verticals) {
      const zs = [vertical.a[1], vertical.b[1]].sort((x, y) => x - y);
      expect(Math.abs((zs[0] ?? 0) - -20)).toBeLessThanOrEqual(relTol(40));
      expect(Math.abs((zs[1] ?? 0) - 20)).toBeLessThanOrEqual(relTol(40));
    }
    for (const segment of front.visible) {
      const isSilhouette = verticals.includes(segment);
      const isRimLine = Math.abs(Math.abs(segment.a[1]) - 20) <= relTol(40)
        && Math.abs(Math.abs(segment.b[1]) - 20) <= relTol(40);
      expect(
        isSilhouette || isRimLine,
        `facet clutter segment ${describeSegment(segment)}`,
      ).toBe(true);
    }

    // TOP: the 32-gon rim only; the coincident bottom rim is solid-covered.
    const top = createOrthographicView(mesh, TOP_FRAME, VIEW_OPTIONS);
    expect(top.hidden).toHaveLength(0);
    expect(top.visible).toHaveLength(32);
    for (const { a, b } of top.visible) {
      expect(Math.abs(Math.hypot(a[0], a[1]) - radius)).toBeLessThanOrEqual(radius * 0.001);
      expect(Math.abs(Math.hypot(b[0], b[1]) - radius)).toBeLessThanOrEqual(radius * 0.001);
    }
  });
});

describe("scale-relative tolerances (batch 3)", () => {
  const scaleMesh = (mesh: CanonicalMesh, factor: number): CanonicalMesh => ({
    positions: Float32Array.from(mesh.positions, (value) => value * factor),
    indices: new Uint32Array(mesh.indices),
    vertexCount: mesh.vertexCount,
    triangleCount: mesh.triangleCount,
    bounds: {
      min: [
        mesh.bounds.min[0] * factor,
        mesh.bounds.min[1] * factor,
        mesh.bounds.min[2] * factor,
      ],
      max: [
        mesh.bounds.max[0] * factor,
        mesh.bounds.max[1] * factor,
        mesh.bounds.max[2] * factor,
      ],
    },
  });

  const narrowOcclusionMesh = async (): Promise<CanonicalMesh> => {
    const kernel = await createManifoldKernel();
    using barBase = kernel.cube([80, 10, 10], true);
    using bar = kernel.translate(barBase, [0, 15, 0]);
    using pillarBase = kernel.cube([6, 10, 30], true);
    using pillar = kernel.translate(pillarBase, [0, -15, 0]);
    using solid = kernel.union([bar, pillar]);
    return kernel.getMesh(solid);
  };

  it("keeps visible/hidden topology and scaled coordinates at 0.1x and 10x", async () => {
    const mesh = await narrowOcclusionMesh();
    const base = createOrthographicView(mesh, FRONT_FRAME, VIEW_OPTIONS);
    for (const factor of [0.1, 10]) {
      const view: OrthographicView = createOrthographicView(
        scaleMesh(mesh, factor),
        FRONT_FRAME,
        VIEW_OPTIONS,
      );
      expect(view.visible.length, `factor ${factor} visible count`)
        .toBe(base.visible.length);
      expect(view.hidden.length, `factor ${factor} hidden count`)
        .toBe(base.hidden.length);
      const scaled = (segments: readonly Segment2[]): Segment2[] =>
        segments.map(({ a, b }) => seg(
          a[0] * factor,
          a[1] * factor,
          b[0] * factor,
          b[1] * factor,
        ));
      expectSegmentSet(
        view.visible,
        scaled(base.visible),
        relTol(80 * factor),
        `factor ${factor} visible`,
      );
      expectSegmentSet(
        view.hidden,
        scaled(base.hidden),
        relTol(80 * factor),
        `factor ${factor} hidden`,
      );
    }
  });

  it("fingerprints the same mesh identically at 0.1x and 10x", async () => {
    const mesh = await narrowOcclusionMesh();
    const base = createOrthographicView(mesh, FRONT_FRAME, VIEW_OPTIONS);
    for (const factor of [0.1, 10]) {
      const view = createOrthographicView(
        scaleMesh(mesh, factor),
        FRONT_FRAME,
        VIEW_OPTIONS,
      );
      expect(view.fingerprint, `factor ${factor}`).toBe(base.fingerprint);
    }
  });
});

describe("shallow crease suppression (batch 3)", () => {
  // Gabled prism: profile (x,z) (-20,-15) (20,-15) (20,5) (0,5+h)
  // (-20,5) extruded over y[-15,15], with roof slope 15.5 degrees so
  // the angle between the two roof normals (the ridge crease) is
  // 31 degrees: below the 32-degree display threshold, above 30.
  const slopeDegrees = 15.5;
  const ridgeHeight = 5 + 20 * Math.tan(slopeDegrees * Math.PI / 180);
  const profile: readonly (readonly [number, number])[] = [
    [-20, -15],
    [20, -15],
    [20, 5],
    [0, ridgeHeight],
    [-20, 5],
  ];

  const gabledMesh = (): CanonicalMesh => {
    const positions: number[] = [];
    for (const y of [-15, 15]) {
      for (const [x, z] of profile) positions.push(x, y, z);
    }
    const indices: number[] = [];
    // Front cap (y=-15, outward -Y) and back cap (y=15, outward +Y),
    // fan-triangulated; profile order is CCW in the x/z plane.
    indices.push(0, 1, 2, 0, 2, 3, 0, 3, 4);
    indices.push(5, 9, 8, 5, 8, 7, 5, 7, 6);
    // Side quads, outward winding.
    for (let edge = 0; edge < profile.length; edge += 1) {
      const next = (edge + 1) % profile.length;
      const frontA = edge;
      const frontB = next;
      const backA = edge + 5;
      const backB = next + 5;
      indices.push(frontA, backA, backB, frontA, backB, frontB);
    }
    return {
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
      vertexCount: 10,
      triangleCount: indices.length / 3,
      bounds: { min: [-20, -15, -15], max: [20, 15, ridgeHeight] },
    };
  };

  it("has a 31-degree ridge crease, between the 30 and 32 degree thresholds", () => {
    const creaseDegrees = 2 * slopeDegrees;
    expect(creaseDegrees).toBeGreaterThan(30);
    expect(creaseDegrees).toBeLessThan(32);
  });

  it("suppresses the ridge from the top, where it is not a silhouette", () => {
    // Both roof faces face the top camera, so the ridge is a plain
    // shallow crease: suppressed at the 32-degree midpoint default.
    // Everything else projects onto the outer rectangle.
    const view = createOrthographicView(gabledMesh(), TOP_FRAME, VIEW_OPTIONS);
    expectSegmentSet(view.visible, [
      seg(-20, -15, 20, -15),
      seg(20, -15, 20, 15),
      seg(20, 15, -20, 15),
      seg(-20, 15, -20, -15),
    ], relTol(40), "gabled top visible");
    expectSegmentSet(view.hidden, [], relTol(40), "gabled top hidden");
  });

  it("shows the ridge from the top when the threshold drops below the crease angle", () => {
    const view = createOrthographicView(gabledMesh(), TOP_FRAME, {
      ...VIEW_OPTIONS,
      displayCreaseAngleDegrees: 30,
    });
    expectSegmentSet(view.visible, [
      seg(-20, -15, 0, -15),
      seg(0, -15, 20, -15),
      seg(20, -15, 20, 15),
      seg(20, 15, 0, 15),
      seg(0, 15, -20, 15),
      seg(-20, 15, -20, -15),
      seg(0, -15, 0, 15),
    ], relTol(40), "gabled top 30-degree visible");
    expectSegmentSet(view.hidden, [], relTol(40), "gabled top 30-degree hidden");
  });

  it("shows the ridge from the right end, where it is a true silhouette", () => {
    // From +X the right roof faces the camera and the left roof faces
    // away, so the ridge is the top silhouette line despite its
    // 31-degree crease. Image axes are (y,z); the eave line z=5 is the
    // only interior line, splitting both side outlines at T-junctions.
    const view = createOrthographicView(gabledMesh(), RIGHT_END_FRAME, VIEW_OPTIONS);
    expectSegmentPresent(
      view.visible,
      seg(-15, ridgeHeight, 15, ridgeHeight),
      relTol(40),
      "gabled right-end ridge",
    );
    expectSegmentSet(view.visible, [
      seg(-15, -15, 15, -15),
      seg(15, -15, 15, 5),
      seg(15, 5, 15, ridgeHeight),
      seg(15, ridgeHeight, -15, ridgeHeight),
      seg(-15, ridgeHeight, -15, 5),
      seg(-15, 5, -15, -15),
      seg(-15, 5, 15, 5),
    ], relTol(40), "gabled right-end visible");
    expectSegmentSet(view.hidden, [], relTol(40), "gabled right-end hidden");
  });
});
