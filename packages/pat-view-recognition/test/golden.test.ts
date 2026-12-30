import { createRandomSource, fingerprint64 } from "@manipat/core";
import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  createManifoldKernel,
  createOrthographicView,
  normalizeSolid,
  type GeometryKernel,
  type SolidHandle,
} from "@manipat/geometry";
import { APERTURE_TEMPLATES } from "@manipat/object-generator";
import { describe, expect, it } from "vitest";
import golden from "../../../fixtures/geometry/tfe-golden.json";
import { renderTfeView, sharedTfeViewBox } from "../src/index.js";

const TEMPLATE_CASES = [
  ["stepped-block", "T06-stepped-block"],
  ["through-hole-block", "T04-cuboid-through-hole"],
  ["slotted-block", "T05-cuboid-slot"],
  ["wedge", "T02-cuboid-wedge"],
  ["cylinder-on-block", "T03-cuboid-cylinder-boss"],
  ["compound-notch", "T10-cuboid-wedge-slot"],
] as const;

const blindRecess = (kernel: GeometryKernel): SolidHandle => {
  using body = kernel.cube([64, 50, 44], true);
  using pocketBase = kernel.cube([24, 20, 18], true);
  using pocket = kernel.translate(pocketBase, [8, 3, 18]);
  return kernel.difference(body, pocket);
};

/**
 * Golden approval note (2026-12-30, batch 1): fixtures/geometry/tfe-golden.json
 * was regenerated after two deliberate, human-reviewed changes — not merely
 * refreshed to match new code output:
 *
 * 1. FRONT frame correction (audit P0-2): the front camera moved from the
 *    back (+Y, left-handed hybrid view) to the front (-Y looking toward +Y,
 *    imageRight +X), so front-face features are now solid and back-face
 *    features dashed at their true left/right positions. This was verified
 *    against the hand-derived asymmetric oracle in
 *    packages/geometry/test/front-frame.test.ts (front pocket solid left,
 *    back pocket dashed right) before approving the new fingerprints. For
 *    these eight cases the front view fingerprints happen to be unchanged
 *    (their front/back segment sets are symmetric); the oracle test, not
 *    this golden, is what locks the corrected direction.
 * 2. Shared display scale (audit P0-4): rendered SVGs now carry
 *    data-display-scale="1", changing every SVG fingerprint without
 *    changing view geometry.
 * 3. The test now uses the production projection parameters
 *    (subdivisions 6, midpoint visibility) instead of library defaults, so
 *    the golden actually locks the shipped rendering (audit §7); this
 *    changed the wedge end-view fingerprint.
 *
 * Golden approval note (2026-12-30, batch 3): regenerated after the
 * geometry-precision rewrite, with old-vs-new segment sets compared case
 * by case before approving (not a blind refresh):
 *
 * 1. Exact visible intervals replace subdivision sampling, and projected
 *    segments are canonicalized as an arrangement (split at crossings/T
 *    junctions, solid-wins interval subtraction). Most count increases are
 *    pure atomic splits of the same drawing (e.g. stepped-block front
 *    visible 7 -> 9, slotted-block top 6 -> 10, blind-recess front 4 -> 6
 *    with hidden unchanged at 3).
 * 2. Genuinely new lines are previously-deleted true edges now retained:
 *    through-hole-block front/end gain the two dashed hole-wall silhouette
 *    lines (hidden 0 -> 2, at the hole's tangent x positions spanning the
 *    full height) that crease suppression had removed; compound-notch end
 *    hidden 1 -> 3 is one dashed line split at its two T junctions.
 * 3. Fingerprints are now bounds-normalized (translation/scale invariant),
 *    so every fingerprint value changes even where the drawing is
 *    identical (cube: 4/4/4 visible, 0 hidden before and after).
 */
describe("TFE golden fixtures", () => {
  it("matches all approved front/top/end view and SVG fingerprints", async () => {
    const kernel = await createManifoldKernel();
    const cases: Array<readonly [string, SolidHandle]> = [["cube", kernel.cube([60, 50, 40], true)]];
    for (const [name, templateId] of TEMPLATE_CASES) {
      const template = APERTURE_TEMPLATES.find(({ id }) => id === templateId);
      if (template === undefined) throw new Error(`Missing fixture template ${templateId}`);
      cases.push([name, template.instantiate({
        kernel,
        seed: `golden:${name}`,
        random: createRandomSource(`golden:${name}`),
      }).solid]);
    }
    cases.push(["blind-recess", blindRecess(kernel)]);

    const actualByName: Record<string, Array<{ viewFingerprint: string; svgFingerprint: string }>> = {};
    for (const [name, source] of cases) {
      using ownedSource = source;
      const normalizedResult = normalizeSolid(kernel, ownedSource);
      using normalized = normalizedResult.solid;
      const mesh = kernel.getMesh(normalized);
      // Production parameters, matching TfeGenerator (TFE_SUBDIVISIONS = 6).
      const views = [FRONT_FRAME, TOP_FRAME, RIGHT_END_FRAME].map((frame) =>
        createOrthographicView(mesh, frame, {
          subdivisions: 6,
          visibilityRule: "midpoint",
        }));
      const viewBox = sharedTfeViewBox(views);
      actualByName[name] = views.map((view, index) => ({
        viewFingerprint: view.fingerprint,
        svgFingerprint: fingerprint64(renderTfeView(view, viewBox, ["front", "top", "end"][index] ?? "view")),
      }));
    }
    expect(actualByName).toEqual(golden);
  });
});
