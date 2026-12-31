import { createRandomSource, type Segment2, type Vec2 } from "@manipat/core";
import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  canonicalizeOrthographicView,
  createManifoldKernel,
  createOrthographicView,
  type GeometryKernel,
  type OrthographicView,
  type SolidHandle,
} from "@manipat/geometry";
import { TFE_ADVANCED_TEMPLATES, TFE_TEMPLATES } from "@manipat/object-generator";
import { describe, expect, it } from "vitest";
import {
  analyzeTfeChoice,
  createTfeGenerator,
  generateTfeDistractorsWithStats,
  hasCylinderFeature,
  tfeFeatureKinds,
  type TfeViewName,
} from "../src/index.js";

/**
 * Oracle tests for the batch 4 TFE vocabulary (cylinder boss, cylinder
 * through-hole, wedge, rounded edge).
 *
 * Golden/oracle approval note (2026-12-30, batch 4): every expectation
 * below was derived by hand from the stated solid dimensions — circle
 * centre/radius, hole-wall tangent positions, wedge slope endpoints,
 * rounded-edge arc/tangent geometry — before being checked against the
 * projection output. No fingerprint was refreshed to make these pass.
 * The shared golden fixture (fixtures/geometry/tfe-golden.json) is
 * unchanged by this batch: it covers aperture-template solids through
 * the geometry package, neither of which this batch modifies, and the
 * new TFE templates intentionally have no golden fixture — their
 * drawings are locked by these readable segment expectations instead.
 * If a future change alters these drawings, update the hand derivation
 * here and record why, rather than regenerating expectations from code
 * output.
 *
 * Frame convention: front image (X, Z) camera at -Y, top image (X, Y)
 * camera at +Z, end image (Y, Z) camera at +X. +Y is the back.
 */

type Views = Readonly<Record<TfeViewName, OrthographicView>>;

const viewsOf = (kernel: GeometryKernel, solid: SolidHandle): Views => {
  const mesh = kernel.getMesh(solid);
  const options = { subdivisions: 6, visibilityRule: "midpoint" } as const;
  return {
    front: createOrthographicView(mesh, FRONT_FRAME, options),
    top: createOrthographicView(mesh, TOP_FRAME, options),
    end: createOrthographicView(mesh, RIGHT_END_FRAME, options),
  };
};

const near = (a: number, b: number, tolerance = 0.01): boolean =>
  Math.abs(a - b) <= tolerance;

const hasSegment = (
  segments: readonly Segment2[],
  a: Vec2,
  b: Vec2,
): boolean => segments.some((segment) =>
  (near(segment.a[0], a[0]) && near(segment.a[1], a[1])
    && near(segment.b[0], b[0]) && near(segment.b[1], b[1]))
  || (near(segment.a[0], b[0]) && near(segment.a[1], b[1])
    && near(segment.b[0], a[0]) && near(segment.b[1], a[1])));

/** Segments whose endpoints both lie on the circle of the given centre/radius. */
const circleSegments = (
  segments: readonly Segment2[],
  center: Vec2,
  radius: number,
): readonly Segment2[] => segments.filter((segment) =>
  [segment.a, segment.b].every((point) =>
    near(Math.hypot(point[0] - center[0], point[1] - center[1]), radius, 0.02)));

/**
 * Diagonal plate composite, hand dimensioned: plate 80 (X) x 60 (Y) x 16
 * (Z); vertical through-hole radius 9 at back-left (-20, +14); vertical
 * cylinder boss radius 11 under the plate at front-right (+20, -14),
 * spanning z -26..-6 (embedded 2 into the plate underside at z -8).
 */
const diagonalComposite = (kernel: GeometryKernel): SolidHandle => {
  using plate = kernel.cube([80, 60, 16], true);
  using holeBase = kernel.cylinder(40, 9, 9, 32, true);
  using hole = kernel.translate(holeBase, [-20, 14, 0]);
  using cut = kernel.difference(plate, hole);
  using bossBase = kernel.cylinder(20, 11, 11, 32, true);
  using boss = kernel.translate(bossBase, [20, -14, -16]);
  return kernel.union([cut, boss]);
};

const mirrorView = (view: OrthographicView, axis: 0 | 1): OrthographicView => {
  const map = (point: Vec2): Vec2 =>
    axis === 0 ? [-point[0], point[1]] : [point[0], -point[1]];
  return canonicalizeOrthographicView(
    view.frame,
    view.visible.map((segment) => ({ a: map(segment.a), b: map(segment.b) })),
    view.hidden.map((segment) => ({ a: map(segment.a), b: map(segment.b) })),
  );
};

describe("TFE curved/slanted vocabulary oracle", () => {
  it("draws a through-hole as a solid top circle and dashed walls in front/end", async () => {
    const kernel = await createManifoldKernel();
    using plate = kernel.cube([80, 60, 16], true);
    using holeBase = kernel.cylinder(40, 9, 9, 32, true);
    using hole = kernel.translate(holeBase, [-20, 14, 0]);
    using solid = kernel.difference(plate, hole);
    const views = viewsOf(kernel, solid);

    // Top: the hole rim is a visible 32-segment circle, centre (-20, 14).
    expect(circleSegments(views.top.visible, [-20, 14], 9)).toHaveLength(32);
    expect(circleSegments(views.top.hidden, [-20, 14], 9)).toHaveLength(0);
    // Front: hole walls are the dashed tangent lines x = -20 +/- 9,
    // spanning the plate thickness z -8..8; nothing solid stands there.
    expect(hasSegment(views.front.hidden, [-29, -8], [-29, 8])).toBe(true);
    expect(hasSegment(views.front.hidden, [-11, -8], [-11, 8])).toBe(true);
    expect(views.front.visible.some((segment) =>
      near(segment.a[0], -29) && near(segment.b[0], -29))).toBe(false);
    // End: dashed tangent lines y = 14 +/- 9.
    expect(hasSegment(views.end.hidden, [5, -8], [5, 8])).toBe(true);
    expect(hasSegment(views.end.hidden, [23, -8], [23, 8])).toBe(true);
  });

  it("draws an under-plate cylinder boss as a dashed top circle and solid walls below", async () => {
    const kernel = await createManifoldKernel();
    using solid = diagonalComposite(kernel);
    const views = viewsOf(kernel, solid);

    // Top: hole circle solid at back-left, boss circle dashed at
    // front-right because the plate occludes it — the hole/boss cue.
    expect(circleSegments(views.top.visible, [-20, 14], 9)).toHaveLength(32);
    expect(circleSegments(views.top.hidden, [20, -14], 11)).toHaveLength(32);
    expect(circleSegments(views.top.visible, [20, -14], 11)).toHaveLength(0);
    // Front: boss silhouette walls x = 20 +/- 11 solid from the plate
    // underside z -8 down to the boss face z -26, closed by its face line.
    expect(hasSegment(views.front.visible, [9, -26], [9, -8])).toBe(true);
    expect(hasSegment(views.front.visible, [31, -26], [31, -8])).toBe(true);
    expect(hasSegment(views.front.visible, [9, -26], [31, -26])).toBe(true);
    // Front: hole walls dashed at x = -29, -11 inside the plate band.
    expect(hasSegment(views.front.hidden, [-29, -8], [-29, 8])).toBe(true);
    expect(hasSegment(views.front.hidden, [-11, -8], [-11, 8])).toBe(true);
    // End: boss walls y = -14 +/- 11 solid below the plate; hole walls
    // y = 5, 23 dashed inside it.
    expect(hasSegment(views.end.visible, [-25, -26], [-25, -8])).toBe(true);
    expect(hasSegment(views.end.visible, [-3, -26], [-3, -8])).toBe(true);
    expect(hasSegment(views.end.hidden, [5, -8], [5, 8])).toBe(true);
    expect(hasSegment(views.end.hidden, [23, -8], [23, 8])).toBe(true);
  });

  it("draws a wedge slope line in front, ridge/footprint lines in top, rectangle in end", async () => {
    const kernel = await createManifoldKernel();
    // Base 76x52x18 (top at z 9). Wedge profile (-30,7)-(10,7)-(10,31)
    // extruded 36 deep centred at y -4, so it spans y -22..14 and its
    // slope face meets the base top (z 9) at x = -30 + 40*(2/24) = -26.667.
    using base = kernel.cube([76, 52, 18], true);
    using section = kernel.section([[[-30, 7], [10, 7], [10, 31]]]);
    using local = kernel.extrude(section, 36, { center: true });
    using oriented = kernel.rotate(local, [90, 0, 0]);
    using wedge = kernel.translate(oriented, [0, -4, 0]);
    using solid = kernel.union([base, wedge]);
    const views = viewsOf(kernel, solid);

    const diagonals = views.front.visible.filter((segment) =>
      Math.abs(segment.a[0] - segment.b[0]) > 0.01
      && Math.abs(segment.a[1] - segment.b[1]) > 0.01);
    expect(diagonals).toHaveLength(1);
    expect(hasSegment(diagonals, [-26.667, 9], [10, 31])).toBe(true);
    // Wedge back face is the vertical front line x 10, z 9..31.
    expect(hasSegment(views.front.visible, [10, 9], [10, 31])).toBe(true);
    // Top: ridge line x 10 and slope footprint edges y -22, 14.
    expect(hasSegment(views.top.visible, [10, -22], [10, 14])).toBe(true);
    expect(hasSegment(views.top.visible, [-26.667, -22], [10, -22])).toBe(true);
    expect(hasSegment(views.top.visible, [-26.667, 14], [10, 14])).toBe(true);
    // End: the wedge reads as a rectangle y -22..14 up to z 31.
    expect(hasSegment(views.end.visible, [-22, 31], [14, 31])).toBe(true);
    expect(hasSegment(views.end.visible, [-22, 9], [-22, 31])).toBe(true);
    expect(hasSegment(views.end.visible, [14, 9], [14, 31])).toBe(true);
  });

  it("draws a rounded edge as a front arc with full-extent rectangles in top and end", async () => {
    const kernel = await createManifoldKernel();
    // Block 76 wide, 44 high, 52 deep; top-right edge rounded with
    // radius 16 about centre (22, 6): tangent to the top face at
    // (22, 22) and to the right face at (38, 6).
    const profile: Vec2[] = [[-38, -22], [38, -22], [38, 6]];
    for (let step = 1; step < 16; step += 1) {
      const angle = (step / 16) * (Math.PI / 2);
      profile.push([22 + 16 * Math.cos(angle), 6 + 16 * Math.sin(angle)]);
    }
    profile.push([22, 22], [-38, 22]);
    using section = kernel.section([profile]);
    using local = kernel.extrude(section, 52, { center: true });
    using solid = kernel.rotate(local, [90, 0, 0]);
    const views = viewsOf(kernel, solid);

    // Front: 16 arc chords, every endpoint on the radius-16 circle.
    const arc = views.front.visible.filter((segment) =>
      Math.abs(segment.a[0] - segment.b[0]) > 0.001
      && Math.abs(segment.a[1] - segment.b[1]) > 0.001);
    expect(arc).toHaveLength(16);
    for (const segment of arc) {
      for (const point of [segment.a, segment.b]) {
        expect(Math.hypot(point[0] - 22, point[1] - 6)).toBeCloseTo(16, 1);
      }
    }
    expect(views.front.bounds).toEqual({ min: [-38, -22], max: [38, 22] });
    // Top and end: the tangent transitions are smooth, so no tangent
    // line is drawn — both views are plain full-extent rectangles
    // (76x52 top, 52x44 end). The arc exists only in the front view,
    // which is exactly the rounded-edge reading cue.
    expect(views.top.visible).toHaveLength(4);
    expect(views.top.hidden).toHaveLength(0);
    expect(hasSegment(views.top.visible, [-38, -26], [38, -26])).toBe(true);
    expect(hasSegment(views.top.visible, [38, -26], [38, 26])).toBe(true);
    expect(views.top.visible.some((segment) =>
      near(segment.a[0], 22) && near(segment.b[0], 22))).toBe(false);
    expect(views.end.visible).toHaveLength(4);
    expect(views.end.hidden).toHaveLength(0);
    expect(hasSegment(views.end.visible, [-26, 22], [26, 22])).toBe(true);
    expect(views.end.visible.some((segment) =>
      near(segment.a[1], 6) && near(segment.b[1], 6))).toBe(false);
  });

  it("refutes mirrored-hole and wrong-side-boss choices with named reasons", async () => {
    const kernel = await createManifoldKernel();
    using solid = diagonalComposite(kernel);
    const views = viewsOf(kernel, solid);
    const given = (missing: TfeViewName) =>
      (["front", "top", "end"] as const)
        .filter((name) => name !== missing)
        .map((name) => ({ name, view: views[name] }));

    for (const missing of ["front", "top", "end"] as const) {
      expect(
        analyzeTfeChoice(given(missing), missing, { name: missing, view: views[missing] })
          .consistent,
        `correct ${missing}`,
      ).toBe(true);
    }

    // Hole/boss mirrored left-right in the front choice.
    const mirroredFront = analyzeTfeChoice(given("front"), "front", {
      name: "front",
      view: mirrorView(views.front, 0),
    });
    expect(mirroredFront.consistent).toBe(false);
    expect(mirroredFront.inconsistencies.map(({ kind }) => kind))
      .toContain("segment-correspondence");

    // Hole mirrored to the right in the top choice.
    const mirroredTop = analyzeTfeChoice(given("top"), "top", {
      name: "top",
      view: mirrorView(views.top, 0),
    });
    expect(mirroredTop.consistent).toBe(false);
    expect(mirroredTop.inconsistencies.length).toBeGreaterThan(0);

    // Boss on the wrong (back) side in the end choice: mirror in Y.
    const wrongSideEnd = analyzeTfeChoice(given("end"), "end", {
      name: "end",
      view: mirrorView(views.end, 0),
    });
    expect(wrongSideEnd.consistent).toBe(false);
    expect(wrongSideEnd.inconsistencies.map(({ kind }) => kind))
      .toContain("segment-correspondence");
  });

  it("refutes a status-flipped curved drawing by feature-status", async () => {
    const kernel = await createManifoldKernel();
    using solid = diagonalComposite(kernel);
    const views = viewsOf(kernel, solid);
    const givenViews = [
      { name: "front" as const, view: views.front },
      { name: "end" as const, view: views.end },
    ];
    // Hole circle redrawn dashed (as if it were the under-plate boss).
    // Correspondence ignores line status for curved drawings, so this
    // used to be unrefutable and admission filtered it out; the
    // feature-status check (re-audit leftover 2) now proves it
    // inconsistent from both given views' wall-pair evidence, so it
    // may be emitted as a feature-kind-swap distractor.
    const holeCircle = circleSegments(views.top.visible, [-20, 14], 9);
    const statusSwapped = canonicalizeOrthographicView(
      views.top.frame,
      views.top.visible.filter((segment) => !holeCircle.includes(segment)),
      [...views.top.hidden, ...holeCircle],
    );
    const swappedAnalysis = analyzeTfeChoice(givenViews, "top", {
      name: "top",
      view: statusSwapped,
    });
    expect(swappedAnalysis.consistent).toBe(false);
    expect(swappedAnalysis.inconsistencies.map(({ kind }) => kind))
      .toContain("feature-status");
    const { distractors } = generateTfeDistractorsWithStats(
      views.top,
      { givenViews, missingView: "top" },
    );
    expect(distractors).toHaveLength(3);
    for (const distractor of distractors) {
      const analysis = analyzeTfeChoice(givenViews, "top", {
        name: "top",
        view: distractor.view,
      });
      expect(analysis.consistent).toBe(false);
      expect(analysis.inconsistencies.length).toBeGreaterThan(0);
    }
  });
});

describe("TFE vocabulary templates and metadata", () => {
  it("maps semantic types to feature kinds without counting box bosses as cylinders", () => {
    expect(tfeFeatureKinds([
      { semanticType: "body" },
      { semanticType: "through-bore" },
      { semanticType: "offset-boss" },
      { semanticType: "wedge" },
      { semanticType: "rounded-edge" },
    ])).toEqual(["body", "cylinder-through-hole", "boss", "wedge", "rounded-edge"]);
    expect(hasCylinderFeature(["body", "boss", "wedge", "rounded-edge"])).toBe(false);
    expect(hasCylinderFeature(["body", "cylinder-boss"])).toBe(true);
  });

  it("registers boss/hole/wedge/rounded templates in both pools", async () => {
    const kernel = await createManifoldKernel();
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["TFE15-cylinder-boss-block", "cylinder-boss"],
      ["TFE16-through-hole-block", "cylinder-through-hole"],
      ["TFE17-wedge-block", "wedge"],
      ["TFE18-rounded-edge-block", "rounded-edge"],
      ["TFE19-diagonal-plate-hole-boss", "cylinder-through-hole"],
      ["TFE20-wedge-hole-boss-plate", "wedge"],
      ["TFE21-rounded-edge-boss-pocket", "rounded-edge"],
      ["TFE22-horizontal-boss-hole-block", "cylinder-boss"],
      ["TFE23-axial-hole-wedge-block", "cylinder-through-hole"],
      ["TFE24-rounded-wedge-hole-block", "rounded-edge"],
    ];
    const all = [...TFE_TEMPLATES, ...TFE_ADVANCED_TEMPLATES];
    for (const [templateId, kind] of expected) {
      const template = all.find(({ id }) => id === templateId);
      expect(template, templateId).toBeDefined();
      const generated = template!.instantiate({
        kernel,
        seed: `vocab:${templateId}`,
        random: createRandomSource(`vocab:${templateId}`),
      });
      using solid = generated.solid;
      expect(solid).toBeDefined();
      expect(tfeFeatureKinds(generated.recipe.operations)).toContain(kind);
    }
    // The diagonal composite really places hole and boss in opposite
    // quadrants, the boss below the plate.
    const composite = TFE_ADVANCED_TEMPLATES
      .find(({ id }) => id === "TFE19-diagonal-plate-hole-boss")!;
    const generated = composite.instantiate({
      kernel,
      seed: "vocab:diagonal",
      random: createRandomSource("vocab:diagonal"),
    });
    using solid = generated.solid;
    expect(solid).toBeDefined();
    const offsetOf = (id: string): readonly number[] =>
      generated.recipe.operations.find((operation) => operation.id === id)!
        .params.offset as readonly number[];
    const holeOffset = offsetOf("hole");
    const bossOffset = offsetOf("boss");
    expect(holeOffset[0]).toBeLessThan(0);
    expect(holeOffset[1]).toBeGreaterThan(0);
    expect(bossOffset[0]).toBeGreaterThan(0);
    expect(bossOffset[1]).toBeLessThan(0);
    expect(bossOffset[2]).toBeLessThan(0);
    expect(tfeFeatureKinds(generated.recipe.operations)).toEqual(
      expect.arrayContaining(["cylinder-through-hole", "cylinder-boss"]),
    );
  });

  it("emits featureKinds metadata with a measurable cylinder share at d3 and d5", async () => {
    const generator = await createTfeGenerator();
    for (const [band, target, minimumShare] of [[3, 16, 0.2], [5, 24, 0.25]] as const) {
      let accepted = 0;
      let cylinder = 0;
      let wedge = 0;
      let rounded = 0;
      for (let index = 0; accepted < target; index += 1) {
        expect(index).toBeLessThan(target * 3);
        let question;
        try {
          question = generator.generate(`batch4-vocab-d${band}-${index}`, band);
        } catch {
          continue;
        }
        accepted += 1;
        const featureKinds = question.metadata.featureKinds as readonly string[];
        expect(Array.isArray(featureKinds)).toBe(true);
        expect(featureKinds.length).toBeGreaterThan(0);
        expect(question.metadata.hasCylinderFeature).toBe(
          featureKinds.includes("cylinder-boss")
          || featureKinds.includes("cylinder-through-hole"),
        );
        const admission = question.metadata.distractorAdmission as {
          candidatesExamined: number;
          candidatesRejectedConsistent: number;
        };
        expect(admission.candidatesExamined).toBeGreaterThanOrEqual(3);
        expect(admission.candidatesRejectedConsistent).toBeGreaterThanOrEqual(0);
        if (question.metadata.hasCylinderFeature === true) cylinder += 1;
        if (featureKinds.includes("wedge")) wedge += 1;
        if (featureKinds.includes("rounded-edge")) rounded += 1;
      }
      expect(cylinder / accepted, `d${band} cylinder share`)
        .toBeGreaterThanOrEqual(minimumShare);
      if (band === 5) {
        expect(wedge).toBeGreaterThanOrEqual(1);
        expect(rounded).toBeGreaterThanOrEqual(1);
      }
    }
    const stats = generator.generationStats();
    expect(stats.attempts).toBe(stats.accepted + stats.rejected);
    expect(stats.accepted).toBe(40);
    expect(stats.rejectionRate).toBeCloseTo(stats.rejected / stats.attempts);
    expect(Object.values(stats.acceptedByTemplate)
      .reduce((sum, count) => sum + count, 0)).toBe(40);
  }, 180_000);
});
