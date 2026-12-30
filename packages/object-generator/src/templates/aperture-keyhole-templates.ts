import type {
  FeatureProvenance,
  GeometryOperation,
  RandomSource,
  SolidRecipe,
  Vec2,
  Vec3,
} from "@manipat/core";
import type { GeometryKernel, SolidHandle } from "@manipat/geometry";
import type { GeneratedSolid, ObjectTemplate, TemplateContext } from "../types.js";

/**
 * Keyhole vocabulary bank (batch 4, audit §6.1/§9).
 *
 * Real DAT Aperture objects are a base plus one to three legible features,
 * solvable in about 40 seconds: a slanted wedge on a narrow base that
 * protrudes on both sides (the eruditionprep example, whose side-side
 * silhouette deliberately hides the slant), a plinth with a cylinder and a
 * tab, an L base with a notch and a boss, and so on. The advanced bank's
 * 4–6-feature arbitrary-angle composites remain available as a minority
 * pool in the generator; this bank is the default vocabulary.
 *
 * Feature count convention: `provenance.length - 1` (the base body is not
 * a feature; a shaped base such as the L prism counts as one feature in
 * generator metadata). Every template here has 1–3 features, asymmetric
 * offsets so the six principal silhouettes differ, and feature widths of
 * roughly 10+ model units before normalization so silhouettes clear the
 * aperture quality floor.
 */

const dimension = (random: RandomSource, min: number, max: number): number =>
  Math.round(random.float(min, max) * 1000) / 1000;

const operation = (
  id: string,
  kind: GeometryOperation["kind"],
  semanticType: string,
  parentIds: readonly string[],
  params: Readonly<Record<string, unknown>>,
): GeometryOperation => ({ id, kind, semanticType, parentIds, params });

const result = (
  context: TemplateContext,
  templateId: string,
  operations: readonly GeometryOperation[],
  solid: SolidHandle,
): GeneratedSolid => {
  const recipe: SolidRecipe = {
    id: `${templateId}:${context.seed}`,
    version: 4,
    seed: context.seed,
    templateId,
    operations,
  };
  return {
    solid,
    recipe,
    provenance: operations as readonly FeatureProvenance[],
  };
};

const translatedCube = (
  kernel: GeometryKernel,
  size: Vec3,
  translation: Vec3,
): SolidHandle => {
  using cube = kernel.cube(size, true);
  return kernel.translate(cube, translation);
};

const extrudedPolygon = (
  kernel: GeometryKernel,
  polygon: readonly Vec2[],
  height: number,
): SolidHandle => {
  using section = kernel.section([polygon]);
  return kernel.extrude(section, height, { center: true });
};

/**
 * Wedge/trapezoid prism standing upright: `profile` is drawn in the X–height
 * plane (y = height above the profile base line), extruded along depth, then
 * rotated so height maps to +Z. Verified against the kernel: rotate
 * [90, 0, 0] maps profile +Y to +Z and the extrusion axis to Y.
 */
const uprightWedge = (
  kernel: GeometryKernel,
  profile: readonly Vec2[],
  depth: number,
  translation: Vec3,
): SolidHandle => {
  using prism = extrudedPolygon(kernel, profile, depth);
  using upright = kernel.rotate(prism, [90, 0, 0]);
  return kernel.translate(upright, translation);
};

interface WedgeBaseParameters {
  readonly base: Vec3;
  readonly profile: readonly Vec2[];
  readonly wedgeDepth: number;
  readonly wedgeOffsetX: number;
}

const wedgeBaseParameters = (random: RandomSource): WedgeBaseParameters => {
  const base: Vec3 = [
    dimension(random, 66, 78),
    dimension(random, 30, 38),
    dimension(random, 12, 16),
  ];
  const bottomHalf = dimension(random, 22, 27);
  const topHalf = dimension(random, 10, 15);
  const topOffset = dimension(random, -7, 7);
  const wedgeHeight = dimension(random, 34, 44);
  const profile: readonly Vec2[] = [
    [-bottomHalf, 0],
    [bottomHalf, 0],
    [topOffset + topHalf, wedgeHeight],
    [topOffset - topHalf, wedgeHeight],
  ];
  return {
    base,
    profile,
    wedgeDepth: dimension(random, 42, 52),
    wedgeOffsetX: dimension(random, -4, 4),
  };
};

const wedgeOnBase = (
  kernel: GeometryKernel,
  parameters: WedgeBaseParameters,
): SolidHandle => {
  const { base, profile, wedgeDepth, wedgeOffsetX } = parameters;
  using baseSolid = translatedCube(kernel, base, [0, 0, base[2] / 2]);
  // Wedge depth exceeds the narrow base depth, and the base protrudes past
  // the wedge on both X sides: front silhouette is trapezoid-on-wide-base,
  // side silhouette hides the slant, top silhouette is a plus shape.
  using wedge = uprightWedge(kernel, profile, wedgeDepth, [
    wedgeOffsetX,
    0,
    base[2] - 2,
  ]);
  return kernel.union([baseSolid, wedge]);
};

/** Slanted wedge on a narrow base protruding on both sides (base + 1). */
const wedgeNarrowBase = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const parameters = wedgeBaseParameters(random);
  return result(context, "K01-wedge-narrow-base", [
    operation("body", "base", "narrow-base", [], { size: parameters.base }),
    operation("wedge", "union", "wedge", ["body"], {
      profile: parameters.profile,
      depth: parameters.wedgeDepth,
      offsetX: parameters.wedgeOffsetX,
    }),
  ], wedgeOnBase(kernel, parameters));
};

/** Wedge on a narrow base plus a side tab (base + 2). */
const wedgeBaseTab = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const parameters = wedgeBaseParameters(random);
  const tab: Vec3 = [
    dimension(random, 15, 21),
    dimension(random, 17, 24),
    dimension(random, 12, 18),
  ];
  const side = random.float(0, 1) < 0.5 ? -1 : 1;
  const tabOffset: Vec3 = [
    side * (parameters.base[0] / 2 - tab[0] / 2 - dimension(random, 1, 5)),
    dimension(random, -6, 6),
    parameters.base[2] + tab[2] / 2 - 2,
  ];
  using body = wedgeOnBase(kernel, parameters);
  using tabSolid = translatedCube(kernel, tab, tabOffset);
  return result(context, "K02-wedge-base-tab", [
    operation("body", "base", "narrow-base", [], { size: parameters.base }),
    operation("wedge", "union", "wedge", ["body"], {
      profile: parameters.profile,
      depth: parameters.wedgeDepth,
      offsetX: parameters.wedgeOffsetX,
    }),
    operation("tab", "union", "tab", ["body", "wedge"], { size: tab, offset: tabOffset }),
  ], kernel.union([body, tabSolid]));
};

/** Plinth with an offset cylinder boss and a rectangular tab (base + 2). */
const plinthCylinderTab = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const plinth: Vec3 = [
    dimension(random, 62, 74),
    dimension(random, 44, 54),
    dimension(random, 14, 18),
  ];
  const radius = dimension(random, 11, 15);
  const bossHeight = dimension(random, 26, 36);
  const bossOffset: Vec3 = [
    dimension(random, -16, -8),
    dimension(random, -8, 8),
    plinth[2] + bossHeight / 2 - 2,
  ];
  const tab: Vec3 = [
    dimension(random, 17, 23),
    dimension(random, 15, 21),
    dimension(random, 11, 16),
  ];
  const tabOffset: Vec3 = [
    dimension(random, 14, 22),
    dimension(random, -10, 10),
    plinth[2] + tab[2] / 2 - 2,
  ];
  using base = translatedCube(kernel, plinth, [0, 0, plinth[2] / 2]);
  using bossBase = kernel.cylinder(bossHeight, radius, radius, 32, true);
  using boss = kernel.translate(bossBase, bossOffset);
  using tabSolid = translatedCube(kernel, tab, tabOffset);
  return result(context, "K03-plinth-cylinder-tab", [
    operation("body", "base", "plinth", [], { size: plinth }),
    operation("boss", "union", "cylinder-boss", ["body"], {
      radius,
      height: bossHeight,
      offset: bossOffset,
    }),
    operation("tab", "union", "tab", ["body", "boss"], { size: tab, offset: tabOffset }),
  ], kernel.union([base, boss, tabSolid]));
};

/** L-shaped base with a through notch and a boss on one arm (base + 2). */
const lBaseNotchBoss = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random, 58, 70);
  const depth = dimension(random, 46, 56);
  const arm = dimension(random, 19, 25);
  const height = dimension(random, 30, 40);
  const polygon: readonly Vec2[] = [
    [-width / 2, -depth / 2],
    [width / 2, -depth / 2],
    [width / 2, -depth / 2 + arm],
    [-width / 2 + arm, -depth / 2 + arm],
    [-width / 2 + arm, depth / 2],
    [-width / 2, depth / 2],
  ];
  const notch: Vec3 = [
    dimension(random, 12, 17),
    arm + 10,
    dimension(random, 14, 20),
  ];
  const notchOffset: Vec3 = [
    dimension(random, 8, 18),
    -depth / 2 + arm / 2,
    height / 2 - notch[2] / 2 + 1,
  ];
  const boss: Vec3 = [
    dimension(random, 14, 19),
    dimension(random, 14, 19),
    dimension(random, 12, 18),
  ];
  const bossOffset: Vec3 = [
    -width / 2 + arm / 2,
    dimension(random, 6, 14),
    height / 2 + boss[2] / 2 - 2,
  ];
  using base = extrudedPolygon(kernel, polygon, height);
  using cut = translatedCube(kernel, notch, notchOffset);
  using notched = kernel.difference(base, cut);
  using bossSolid = translatedCube(kernel, boss, bossOffset);
  return result(context, "K04-l-base-notch-boss", [
    operation("body", "extrude", "l-base", [], { polygon, height }),
    operation("notch", "subtract", "notch", ["body"], { size: notch, offset: notchOffset }),
    operation("boss", "union", "boss", ["body", "notch"], { size: boss, offset: bossOffset }),
  ], kernel.union([notched, bossSolid]));
};

/** Block with a slanted wedge roof and a through slot (base + 2). */
const slantedRoofSlot = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const block: Vec3 = [
    dimension(random, 58, 70),
    dimension(random, 42, 52),
    dimension(random, 26, 34),
  ];
  const roofBottomHalf = block[0] / 2 - dimension(random, 4, 9);
  const roofTopHalf = dimension(random, 9, 15);
  const roofTopOffset = dimension(random, -8, 8);
  const roofHeight = dimension(random, 16, 24);
  const profile: readonly Vec2[] = [
    [-roofBottomHalf, 0],
    [roofBottomHalf, 0],
    [roofTopOffset + roofTopHalf, roofHeight],
    [roofTopOffset - roofTopHalf, roofHeight],
  ];
  const roofDepth = block[1] - dimension(random, 6, 12);
  const slot: Vec3 = [
    dimension(random, 11, 16),
    block[1] + 10,
    dimension(random, 13, 19),
  ];
  // Slot bites down from the block's top face, front to back.
  const slotOffset: Vec3 = [
    dimension(random, -20, -11),
    0,
    block[2] - slot[2] / 2 + 1,
  ];
  using base = translatedCube(kernel, block, [0, 0, block[2] / 2]);
  using roof = uprightWedge(kernel, profile, roofDepth, [0, 0, block[2] - 2]);
  using joined = kernel.union([base, roof]);
  using cut = translatedCube(kernel, slot, slotOffset);
  return result(context, "K05-slanted-roof-slot", [
    operation("body", "base", "block", [], { size: block }),
    operation("roof", "union", "wedge-roof", ["body"], { profile, depth: roofDepth }),
    operation("slot", "subtract", "slot", ["body", "roof"], {
      size: slot,
      offset: slotOffset,
    }),
  ], kernel.difference(joined, cut));
};

/** Wide base, offset upper block, wedge cap and a base notch (base + 3). */
const steppedWedgeNotch = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const base: Vec3 = [
    dimension(random, 64, 76),
    dimension(random, 44, 54),
    dimension(random, 13, 17),
  ];
  const upper: Vec3 = [
    dimension(random, 36, 46),
    dimension(random, 32, 42),
    dimension(random, 20, 28),
  ];
  const upperOffset: Vec3 = [
    dimension(random, -12, -5),
    dimension(random, -6, 6),
    base[2] + upper[2] / 2 - 2,
  ];
  const capBottomHalf = upper[0] / 2 - dimension(random, 2, 6);
  const capTopHalf = dimension(random, 8, 13);
  const capTopOffset = dimension(random, -6, 6);
  const capHeight = dimension(random, 14, 21);
  const profile: readonly Vec2[] = [
    [-capBottomHalf, 0],
    [capBottomHalf, 0],
    [capTopOffset + capTopHalf, capHeight],
    [capTopOffset - capTopHalf, capHeight],
  ];
  const capDepth = upper[1] - dimension(random, 5, 10);
  const notch: Vec3 = [
    dimension(random, 12, 17),
    base[1] + 10,
    dimension(random, 9, 13),
  ];
  const notchOffset: Vec3 = [
    base[0] / 2 - notch[0] / 2 + 1,
    0,
    base[2] - notch[2] / 2 + 1,
  ];
  using baseSolid = translatedCube(kernel, base, [0, 0, base[2] / 2]);
  using upperSolid = translatedCube(kernel, upper, upperOffset);
  using cap = uprightWedge(kernel, profile, capDepth, [
    upperOffset[0],
    upperOffset[1],
    base[2] + upper[2] - 4,
  ]);
  using joined = kernel.union([baseSolid, upperSolid, cap]);
  using cut = translatedCube(kernel, notch, notchOffset);
  return result(context, "K06-stepped-wedge-notch", [
    operation("body", "base", "base-slab", [], { size: base }),
    operation("upper", "union", "step", ["body"], { size: upper, offset: upperOffset }),
    operation("cap", "union", "wedge-cap", ["body", "upper"], {
      profile,
      depth: capDepth,
    }),
    operation("notch", "subtract", "notch", ["body", "upper", "cap"], {
      size: notch,
      offset: notchOffset,
    }),
  ], kernel.difference(joined, cut));
};

const template = (
  id: string,
  instantiate: (context: TemplateContext) => GeneratedSolid,
): ObjectTemplate => ({ id, version: 4, allowedQuestionTypes: ["aperture"], instantiate });

export const APERTURE_KEYHOLE_TEMPLATES: readonly ObjectTemplate[] = Object.freeze([
  template("K01-wedge-narrow-base", wedgeNarrowBase),
  template("K02-wedge-base-tab", wedgeBaseTab),
  template("K03-plinth-cylinder-tab", plinthCylinderTab),
  template("K04-l-base-notch-boss", lBaseNotchBoss),
  template("K05-slanted-roof-slot", slantedRoofSlot),
  template("K06-stepped-wedge-notch", steppedWedgeNotch),
]);
