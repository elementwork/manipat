import type {
  FeatureProvenance,
  GeometryOperation,
  SolidRecipe,
  Vec2,
  Vec3,
} from "@manipat/core";
import type { GeometryKernel, SolidHandle } from "@manipat/geometry";
import type { GeneratedSolid, ObjectTemplate, TemplateContext } from "../types.js";

const dimension = (value: number): number => Math.round(value * 1000) / 1000;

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
): GeneratedSolid => ({
  solid,
  recipe: {
    id: `${templateId}:${context.seed}`,
    version: 2,
    seed: context.seed,
    templateId,
    operations,
  } satisfies SolidRecipe,
  provenance: operations as readonly FeatureProvenance[],
});

const translatedCube = (
  kernel: GeometryKernel,
  size: Vec3,
  translation: Vec3,
): SolidHandle => {
  using cube = kernel.cube(size, true);
  return kernel.translate(cube, translation);
};

/** Extrude an X/Z profile through Y. */
const profilePrismY = (
  kernel: GeometryKernel,
  profileXZ: readonly Vec2[],
  depth: number,
  translation: Vec3 = [0, 0, 0],
): SolidHandle => {
  using section = kernel.section([profileXZ]);
  using local = kernel.extrude(section, depth, { center: true });
  using oriented = kernel.rotate(local, [90, 0, 0]);
  return kernel.translate(oriented, translation);
};

/**
 * Curved surfaces use 32 circular segments (batch 3): the chord (sagitta)
 * deviation from the true circle is r(1 - cos(pi/32)) ≈ 0.48% of r, within
 * the 0.5% of r bound, so silhouettes and bore outlines stay true to scale.
 */
const translatedCylinder = (
  kernel: GeometryKernel,
  height: number,
  radius: number,
  translation: Vec3,
  rotation: Vec3,
  segments = 32,
): SolidHandle => {
  using cylinder = kernel.cylinder(height, radius, radius, segments, true);
  using oriented = kernel.rotate(cylinder, rotation);
  return kernel.translate(oriented, translation);
};

/**
 * X/Z profile of a block whose top-right long edge is rounded with a
 * quarter-circle of the given radius (16 arc chords). The arc is tangent
 * to the top face at x = width/2 - radius and to the right face at
 * z = height/2 - radius; the smooth tangent transitions draw no line,
 * so the top and end views read as full-extent rectangles and only the
 * front view shows the arc itself.
 */
const roundedEdgeProfile = (
  width: number,
  height: number,
  radius: number,
): readonly Vec2[] => {
  const centerX = width / 2 - radius;
  const centerZ = height / 2 - radius;
  const points: Vec2[] = [
    [-width / 2, -height / 2],
    [width / 2, -height / 2],
    [width / 2, centerZ],
  ];
  const arcSteps = 16;
  for (let step = 1; step < arcSteps; step += 1) {
    const angle = (step / arcSteps) * (Math.PI / 2);
    points.push([
      dimension(centerX + radius * Math.cos(angle)),
      dimension(centerZ + radius * Math.sin(angle)),
    ]);
  }
  points.push([centerX, height / 2], [-width / 2, height / 2]);
  return points;
};

/** Gabled envelope with an upper pocket and offset longitudinal rib. */
const gabledPocketRib = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(62, 72));
  const wall = dimension(random.float(28, 35));
  const roof = dimension(random.float(16, 23));
  const depth = dimension(random.float(44, 54));
  const profile: readonly Vec2[] = [
    [-width / 2, -wall / 2], [width / 2, -wall / 2],
    [width / 2, wall / 2], [0, wall / 2 + roof], [-width / 2, wall / 2],
  ];
  const pocket: Vec3 = [dimension(random.float(18, 24)), dimension(random.float(22, 30)), dimension(random.float(16, 22))];
  const pocketOffset: Vec3 = [dimension(random.float(7, 14)), -depth / 2 + pocket[1] / 2 - 1, wall / 2 + dimension(random.float(4, 9))];
  const rib: Vec3 = [dimension(random.float(11, 16)), depth, dimension(random.float(12, 18))];
  const ribOffset: Vec3 = [dimension(random.float(-17, -9)), dimension(random.float(1, 5)), wall / 2 + rib[2] / 2 - 2];
  const endNotch: Vec3 = [dimension(random.float(12, 17)), dimension(random.float(15, 21)), dimension(random.float(12, 18))];
  const endNotchOffset: Vec3 = [width / 2 - endNotch[0] / 2 + 1, depth / 2 - endNotch[1] / 2 + 1, -wall / 2 + endNotch[2] / 2 - 1];

  using body = profilePrismY(kernel, profile, depth);
  using pocketSolid = translatedCube(kernel, pocket, pocketOffset);
  using onceCut = kernel.difference(body, pocketSolid);
  using ribSolid = translatedCube(kernel, rib, ribOffset);
  using joined = kernel.union([onceCut, ribSolid]);
  using notch = translatedCube(kernel, endNotch, endNotchOffset);
  return result(context, "TFE07-gabled-pocket-rib", [
    operation("gable-body", "extrude", "gabled-envelope", [], { profile, depth }),
    operation("upper-pocket", "subtract", "recess", ["gable-body"], { size: pocket, offset: pocketOffset }),
    operation("long-rib", "union", "rib", ["gable-body", "upper-pocket"], { size: rib, offset: ribOffset }),
    operation("end-notch", "subtract", "notch", ["gable-body", "upper-pocket", "long-rib"], { size: endNotch, offset: endNotchOffset }),
  ], kernel.difference(joined, notch));
};

/** Chamfered outer envelope with independent front and top recess cues. */
const chamferedDualRecess = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(64, 74));
  const height = dimension(random.float(46, 56));
  const depth = dimension(random.float(46, 56));
  const chamfer = dimension(random.float(8, 13));
  const profile: readonly Vec2[] = [
    [-width / 2 + chamfer, -height / 2], [width / 2 - chamfer, -height / 2],
    [width / 2, -height / 2 + chamfer], [width / 2, height / 2 - chamfer],
    [width / 2 - chamfer, height / 2], [-width / 2 + chamfer, height / 2],
    [-width / 2, height / 2 - chamfer], [-width / 2, -height / 2 + chamfer],
  ];
  const frontPocket: Vec3 = [dimension(random.float(18, 24)), dimension(random.float(18, 25)), dimension(random.float(22, 30))];
  const frontOffset: Vec3 = [dimension(random.float(-15, -7)), -depth / 2 + frontPocket[1] / 2 - 1, dimension(random.float(4, 10))];
  const topPocket: Vec3 = [dimension(random.float(20, 28)), dimension(random.float(19, 27)), dimension(random.float(15, 21))];
  const topOffset: Vec3 = [dimension(random.float(9, 17)), dimension(random.float(7, 14)), height / 2 - topPocket[2] / 2 + 1];
  const boss: Vec3 = [dimension(random.float(12, 17)), dimension(random.float(15, 21)), dimension(random.float(12, 18))];
  const bossOffset: Vec3 = [width / 2 - boss[0] / 2 - 3, dimension(random.float(-12, -5)), dimension(random.float(-10, 2))];

  using body = profilePrismY(kernel, profile, depth);
  using pocketA = translatedCube(kernel, frontPocket, frontOffset);
  using cutA = kernel.difference(body, pocketA);
  using pocketB = translatedCube(kernel, topPocket, topOffset);
  using cutB = kernel.difference(cutA, pocketB);
  using bossSolid = translatedCube(kernel, boss, bossOffset);
  return result(context, "TFE08-chamfered-dual-recess", [
    operation("body", "extrude", "chamfered-envelope", [], { profile, depth }),
    operation("front-pocket", "subtract", "front-recess", ["body"], { size: frontPocket, offset: frontOffset }),
    operation("top-pocket", "subtract", "top-recess", ["body", "front-pocket"], { size: topPocket, offset: topOffset }),
    operation("side-boss", "union", "offset-boss", ["body", "front-pocket", "top-pocket"], { size: boss, offset: bossOffset }),
  ], kernel.union([cutB, bossSolid]));
};

/** Two unequal pillars, bridge deck, undercut and offset upper slab. */
const steppedUndercutBridge = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const left: Vec3 = [dimension(random.float(16, 21)), dimension(random.float(40, 50)), dimension(random.float(38, 48))];
  const right: Vec3 = [dimension(random.float(18, 23)), dimension(random.float(34, 44)), dimension(random.float(29, 38))];
  const span = dimension(random.float(42, 50));
  const leftOffset: Vec3 = [-span / 2, dimension(random.float(-3, 3)), 0];
  const rightOffset: Vec3 = [span / 2, dimension(random.float(4, 9)), -dimension(random.float(4, 8))];
  const deck: Vec3 = [span + left[0] / 2 + right[0] / 2 + 8, dimension(random.float(28, 36)), dimension(random.float(10, 14))];
  const deckZ = Math.min(left[2] / 2, rightOffset[2] + right[2] / 2) - deck[2] / 2 + 1;
  const deckOffset: Vec3 = [0, dimension(random.float(-5, 4)), deckZ];
  const upper: Vec3 = [dimension(random.float(26, 34)), dimension(random.float(18, 25)), dimension(random.float(12, 17))];
  const upperOffset: Vec3 = [dimension(random.float(8, 15)), dimension(random.float(7, 12)), deckZ + deck[2] / 2 + upper[2] / 2 - 2];
  const slot: Vec3 = [dimension(random.float(10, 14)), deck[1] + 10, dimension(random.float(8, 12))];
  const slotOffset: Vec3 = [dimension(random.float(-12, -4)), deckOffset[1], deckZ];

  using leftSolid = translatedCube(kernel, left, leftOffset);
  using rightSolid = translatedCube(kernel, right, rightOffset);
  using deckSolid = translatedCube(kernel, deck, deckOffset);
  using upperSolid = translatedCube(kernel, upper, upperOffset);
  using joined = kernel.union([leftSolid, rightSolid, deckSolid, upperSolid]);
  using cut = translatedCube(kernel, slot, slotOffset);
  return result(context, "TFE09-stepped-undercut-bridge", [
    operation("left", "base", "pillar", [], { size: left, offset: leftOffset }),
    operation("right", "union", "pillar", ["left"], { size: right, offset: rightOffset }),
    operation("deck", "union", "bridge", ["left", "right"], { size: deck, offset: deckOffset }),
    operation("upper", "union", "offset-step", ["deck"], { size: upper, offset: upperOffset }),
    operation("deck-slot", "subtract", "slot", ["deck", "upper"], { size: slot, offset: slotOffset }),
  ], kernel.difference(joined, cut));
};

/** Irregular stepped profile with transverse rib and hidden side pocket. */
const asymmetricSaddle = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(66, 78));
  const height = dimension(random.float(45, 56));
  const depth = dimension(random.float(42, 54));
  const profile: readonly Vec2[] = [
    [-width / 2, -height / 2], [width / 2, -height / 2],
    [width / 2, -height * 0.05], [width * 0.23, -height * 0.05],
    [width * 0.23, height / 2], [-width * 0.13, height / 2],
    [-width * 0.13, height * 0.2], [-width / 2, height * 0.2],
  ];
  const rib: Vec3 = [dimension(random.float(42, 52)), dimension(random.float(11, 16)), dimension(random.float(13, 18))];
  const ribOffset: Vec3 = [dimension(random.float(3, 10)), dimension(random.float(-8, 7)), height * 0.08];
  const pocket: Vec3 = [dimension(random.float(18, 25)), dimension(random.float(18, 25)), dimension(random.float(16, 23))];
  const pocketOffset: Vec3 = [-width / 2 + pocket[0] / 2 - 1, depth / 2 - pocket[1] / 2 + 1, -height / 2 + pocket[2] / 2 + 5];
  const cap: Vec3 = [dimension(random.float(17, 24)), dimension(random.float(16, 22)), dimension(random.float(10, 15))];
  const capOffset: Vec3 = [dimension(random.float(-4, 5)), dimension(random.float(9, 15)), height / 2 + cap[2] / 2 - 2];

  using body = profilePrismY(kernel, profile, depth);
  using ribSolid = translatedCube(kernel, rib, ribOffset);
  using capSolid = translatedCube(kernel, cap, capOffset);
  using joined = kernel.union([body, ribSolid, capSolid]);
  using cut = translatedCube(kernel, pocket, pocketOffset);
  return result(context, "TFE10-asymmetric-saddle", [
    operation("body", "extrude", "stepped-envelope", [], { profile, depth }),
    operation("rib", "union", "transverse-rib", ["body"], { size: rib, offset: ribOffset }),
    operation("cap", "union", "offset-cap", ["body", "rib"], { size: cap, offset: capOffset }),
    operation("side-pocket", "subtract", "hidden-recess", ["body", "rib", "cap"], { size: pocket, offset: pocketOffset }),
  ], kernel.difference(joined, cut));
};

/** Tapered tower with a through slot, shoulder step and side boss. */
const taperedTowerSlot = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(54, 64));
  const depth = dimension(random.float(42, 52));
  const footprint: readonly Vec2[] = [[-width / 2, -depth / 2], [width / 2, -depth / 2], [width / 2, depth / 2], [-width / 2, depth / 2]];
  const height = dimension(random.float(46, 58));
  using section = kernel.section([footprint]);
  using tower = kernel.extrude(section, height, { center: true, scaleTop: dimension(random.float(0.68, 0.8)) });
  const slot: Vec3 = [dimension(random.float(13, 18)), depth + 12, dimension(random.float(20, 28))];
  const slotOffset: Vec3 = [dimension(random.float(5, 12)), 0, dimension(random.float(6, 13))];
  const shoulder: Vec3 = [dimension(random.float(28, 37)), dimension(random.float(22, 30)), dimension(random.float(12, 17))];
  const shoulderOffset: Vec3 = [dimension(random.float(-10, -4)), dimension(random.float(7, 13)), height / 2 + shoulder[2] / 2 - 2];
  const boss: Vec3 = [dimension(random.float(12, 17)), dimension(random.float(14, 20)), dimension(random.float(15, 21))];
  const bossOffset: Vec3 = [-width / 2 - boss[0] / 2 + 3, dimension(random.float(-11, -5)), dimension(random.float(-5, 6))];

  using slotSolid = translatedCube(kernel, slot, slotOffset);
  using cut = kernel.difference(tower, slotSolid);
  using shoulderSolid = translatedCube(kernel, shoulder, shoulderOffset);
  using bossSolid = translatedCube(kernel, boss, bossOffset);
  return result(context, "TFE11-tapered-tower-slot", [
    operation("tower", "extrude", "tapered-envelope", [], { footprint, height, scaleTop: 0.74 }),
    operation("through-slot", "subtract", "slot", ["tower"], { size: slot, offset: slotOffset }),
    operation("shoulder", "union", "upper-step", ["tower", "through-slot"], { size: shoulder, offset: shoulderOffset }),
    operation("side-boss", "union", "boss", ["tower", "through-slot", "shoulder"], { size: boss, offset: bossOffset }),
  ], kernel.union([cut, shoulderSolid, bossSolid]));
};

/** Orthogonal base with crossing ribs and two visibility-producing pockets. */
const crossedRibsDualPocket = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const base: Vec3 = [dimension(random.float(62, 72)), dimension(random.float(48, 58)), dimension(random.float(24, 31))];
  const ribX: Vec3 = [dimension(random.float(46, 56)), dimension(random.float(12, 17)), dimension(random.float(19, 25))];
  const ribY: Vec3 = [dimension(random.float(13, 18)), dimension(random.float(40, 50)), dimension(random.float(24, 31))];
  const ribXOffset: Vec3 = [dimension(random.float(5, 11)), dimension(random.float(-8, 7)), base[2] / 2 + ribX[2] / 2 - 2];
  const ribYOffset: Vec3 = [dimension(random.float(-13, -6)), dimension(random.float(4, 10)), base[2] / 2 + ribY[2] / 2 - 2];
  const pocketA: Vec3 = [dimension(random.float(14, 20)), base[1] + 8, dimension(random.float(12, 18))];
  const pocketAOffset: Vec3 = [base[0] / 2 - pocketA[0] / 2 + 1, 0, base[2] / 2 - pocketA[2] / 2 + 1];
  const pocketB: Vec3 = [base[0] + 8, dimension(random.float(12, 18)), dimension(random.float(14, 20))];
  const pocketBOffset: Vec3 = [0, -base[1] / 2 + pocketB[1] / 2 - 1, ribYOffset[2] + dimension(random.float(1, 6))];

  using body = kernel.cube(base, true);
  using firstRib = translatedCube(kernel, ribX, ribXOffset);
  using secondRib = translatedCube(kernel, ribY, ribYOffset);
  using joined = kernel.union([body, firstRib, secondRib]);
  using firstPocket = translatedCube(kernel, pocketA, pocketAOffset);
  using onceCut = kernel.difference(joined, firstPocket);
  using secondPocket = translatedCube(kernel, pocketB, pocketBOffset);
  return result(context, "TFE12-crossed-ribs-dual-pocket", [
    operation("body", "base", "body", [], { size: base }),
    operation("rib-x", "union", "rib", ["body"], { size: ribX, offset: ribXOffset }),
    operation("rib-y", "union", "rib", ["body", "rib-x"], { size: ribY, offset: ribYOffset }),
    operation("pocket-a", "subtract", "front-pocket", ["body", "rib-x", "rib-y"], { size: pocketA, offset: pocketAOffset }),
    operation("pocket-b", "subtract", "side-pocket", ["body", "rib-x", "rib-y", "pocket-a"], { size: pocketB, offset: pocketBOffset }),
  ], kernel.difference(onceCut, secondPocket));
};

/** Chamfered block with a cylindrical through-bore and stepped top. */
const boreAndStep = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(62, 72));
  const height = dimension(random.float(44, 54));
  const depth = dimension(random.float(44, 54));
  const c = dimension(random.float(7, 11));
  const profile: readonly Vec2[] = [
    [-width / 2, -height / 2], [width / 2 - c, -height / 2], [width / 2, -height / 2 + c],
    [width / 2, height / 2], [-width / 2 + c, height / 2], [-width / 2, height / 2 - c],
  ];
  const boreRadius = dimension(random.float(8, 11));
  const boreOffset: Vec3 = [dimension(random.float(-9, 9)), 0, dimension(random.float(-4, 6))];
  const step: Vec3 = [dimension(random.float(28, 36)), dimension(random.float(22, 30)), dimension(random.float(14, 19))];
  const stepOffset: Vec3 = [dimension(random.float(8, 15)), dimension(random.float(5, 11)), height / 2 + step[2] / 2 - 2];
  const notch: Vec3 = [dimension(random.float(10, 15)), depth + 8, dimension(random.float(11, 16))];
  const notchOffset: Vec3 = [-width / 2 + notch[0] / 2 - 1, 0, height / 2 - notch[2] / 2 + 1];

  using body = profilePrismY(kernel, profile, depth);
  using bore = translatedCylinder(kernel, depth + 12, boreRadius, boreOffset, [90, 0, 0], 32);
  using cutBore = kernel.difference(body, bore);
  using stepSolid = translatedCube(kernel, step, stepOffset);
  using joined = kernel.union([cutBore, stepSolid]);
  using notchSolid = translatedCube(kernel, notch, notchOffset);
  return result(context, "TFE13-bore-and-step", [
    operation("body", "extrude", "chamfered-body", [], { profile, depth }),
    operation("bore", "subtract", "through-bore", ["body"], { radius: boreRadius, axis: "y", offset: boreOffset }),
    operation("step", "union", "upper-step", ["body", "bore"], { size: step, offset: stepOffset }),
    operation("notch", "subtract", "top-edge-notch", ["body", "bore", "step"], { size: notch, offset: notchOffset }),
  ], kernel.difference(joined, notchSolid));
};

/** Gabled body with top channel, offset tower and rear shoulder. */
const roofChannelTower = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(64, 76));
  const wall = dimension(random.float(27, 34));
  const roof = dimension(random.float(14, 21));
  const depth = dimension(random.float(48, 58));
  const profile: readonly Vec2[] = [
    [-width / 2, -wall / 2], [width / 2, -wall / 2], [width / 2, wall / 2],
    [width * 0.12, wall / 2 + roof], [-width * 0.14, wall / 2 + roof * 0.86], [-width / 2, wall / 2],
  ];
  const channel: Vec3 = [dimension(random.float(12, 18)), dimension(random.float(34, 42)), dimension(random.float(12, 17))];
  const channelOffset: Vec3 = [dimension(random.float(-5, 5)), dimension(random.float(-2, 5)), wall / 2 + roof - channel[2] / 2 + 1];
  const tower: Vec3 = [dimension(random.float(16, 22)), dimension(random.float(18, 25)), dimension(random.float(26, 35))];
  const towerOffset: Vec3 = [dimension(random.float(18, 24)), -depth / 2 + tower[1] / 2 - 2, wall / 2 + tower[2] / 2 - 3];
  const shoulder: Vec3 = [dimension(random.float(27, 35)), dimension(random.float(16, 22)), dimension(random.float(12, 17))];
  const shoulderOffset: Vec3 = [dimension(random.float(-17, -9)), depth / 2 - shoulder[1] / 2 + 2, dimension(random.float(-3, 5))];

  using body = profilePrismY(kernel, profile, depth);
  using channelSolid = translatedCube(kernel, channel, channelOffset);
  using cut = kernel.difference(body, channelSolid);
  using towerSolid = translatedCube(kernel, tower, towerOffset);
  using shoulderSolid = translatedCube(kernel, shoulder, shoulderOffset);
  return result(context, "TFE14-roof-channel-tower", [
    operation("body", "extrude", "irregular-gabled-envelope", [], { profile, depth }),
    operation("channel", "subtract", "top-channel", ["body"], { size: channel, offset: channelOffset }),
    operation("tower", "union", "offset-tower", ["body", "channel"], { size: tower, offset: towerOffset }),
    operation("shoulder", "union", "rear-shoulder", ["body", "channel", "tower"], { size: shoulder, offset: shoulderOffset }),
  ], kernel.union([cut, towerSolid, shoulderSolid]));
};

/**
 * Diagonal plate composite (batch 4): a flat plate with a vertical
 * cylinder through-hole in the back-left quadrant, a vertical cylinder
 * boss hanging below the plate in the front-right quadrant, and a rib on
 * top in the front-left quadrant. This is the same complexity class as
 * published DAT teaching examples (plate + hole + boss placed diagonally,
 * told apart by solid versus dashed lines) with original randomized
 * proportions: the hole reads as a solid circle in the top view and
 * dashed walls in front/end, the under-plate boss as a dashed circle in
 * the top view and solid walls below the plate in front/end.
 */
const diagonalPlateHoleBoss = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(76, 86)), dimension(random.float(56, 64)), dimension(random.float(14, 18))];
  const holeRadius = dimension(random.float(8, 10));
  const holeOffset: Vec3 = [dimension(random.float(-26, -20)), dimension(random.float(12, 16)), 0];
  const bossRadius = dimension(random.float(9.5, 11));
  const bossHeight = dimension(random.float(16, 22));
  const bossOffset: Vec3 = [
    dimension(random.float(20, 25)),
    dimension(random.float(-15, -12)),
    -size[2] / 2 - bossHeight / 2 + 2,
  ];
  const rib: Vec3 = [dimension(random.float(22, 28)), dimension(random.float(10, 14)), dimension(random.float(10, 14))];
  const ribOffset: Vec3 = [
    dimension(random.float(-22, -17)),
    dimension(random.float(-20, -16)),
    size[2] / 2 + rib[2] / 2 - 2,
  ];
  using body = kernel.cube(size, true);
  using hole = translatedCylinder(kernel, size[2] + 12, holeRadius, holeOffset, [0, 0, 0], 32);
  using cut = kernel.difference(body, hole);
  using boss = translatedCylinder(kernel, bossHeight, bossRadius, bossOffset, [0, 0, 0], 32);
  using joined = kernel.union([cut, boss]);
  using ribSolid = translatedCube(kernel, rib, ribOffset);
  return result(context, "TFE19-diagonal-plate-hole-boss", [
    operation("plate", "base", "body", [], { size }),
    operation("hole", "subtract", "through-hole", ["plate"], { radius: holeRadius, axis: "z", offset: holeOffset }),
    operation("boss", "union", "cylinder-boss", ["plate", "hole"], { radius: bossRadius, height: bossHeight, axis: "z", offset: bossOffset }),
    operation("rib", "union", "rib", ["plate", "hole", "boss"], { size: rib, offset: ribOffset }),
  ], kernel.union([joined, ribSolid]));
};

/** Plate with a wedge on the left, a through-hole and a cylinder boss on the right. */
const wedgeHoleBossPlate = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(78, 88)), dimension(random.float(54, 62)), dimension(random.float(16, 20))];
  const wedgeLeft = dimension(random.float(-35, -30));
  const wedgeRight = dimension(random.float(-8, -2));
  const wedgeHeight = dimension(random.float(20, 27));
  const wedgeDepth = dimension(random.float(32, 40));
  const wedgeBaseZ = size[2] / 2 - 2;
  const profile: readonly Vec2[] = [
    [wedgeLeft, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ + wedgeHeight],
  ];
  const wedgeOffset: Vec3 = [0, dimension(random.float(0, 5)), 0];
  const holeRadius = dimension(random.float(7.5, 9.5));
  const holeOffset: Vec3 = [dimension(random.float(22, 28)), dimension(random.float(12, 17)), 0];
  const bossRadius = dimension(random.float(8.5, 10.5));
  const bossHeight = dimension(random.float(14, 20));
  const bossOffset: Vec3 = [
    dimension(random.float(20, 26)),
    dimension(random.float(-16, -12)),
    size[2] / 2 + bossHeight / 2 - 2,
  ];
  using body = kernel.cube(size, true);
  using wedge = profilePrismY(kernel, profile, wedgeDepth, wedgeOffset);
  using joined = kernel.union([body, wedge]);
  using hole = translatedCylinder(kernel, size[2] + 12, holeRadius, holeOffset, [0, 0, 0], 32);
  using cut = kernel.difference(joined, hole);
  using boss = translatedCylinder(kernel, bossHeight, bossRadius, bossOffset, [0, 0, 0], 32);
  return result(context, "TFE20-wedge-hole-boss-plate", [
    operation("plate", "base", "body", [], { size }),
    operation("wedge", "union", "wedge", ["plate"], { profile, depth: wedgeDepth, offset: wedgeOffset }),
    operation("hole", "subtract", "through-hole", ["plate", "wedge"], { radius: holeRadius, axis: "z", offset: holeOffset }),
    operation("boss", "union", "cylinder-boss", ["plate", "wedge", "hole"], { radius: bossRadius, height: bossHeight, axis: "z", offset: bossOffset }),
  ], kernel.union([cut, boss]));
};

/** Rounded-edge body with a front pocket, a corner notch and a cylinder boss. */
const roundedEdgeBossPocket = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(70, 80));
  const height = dimension(random.float(42, 52));
  const depth = dimension(random.float(48, 58));
  const radius = dimension(random.float(14, 20));
  const profile = roundedEdgeProfile(width, height, radius);
  const pocket: Vec3 = [dimension(random.float(16, 22)), dimension(random.float(16, 22)), dimension(random.float(14, 20))];
  const pocketOffset: Vec3 = [
    dimension(random.float(8, 14)),
    -depth / 2 + pocket[1] / 2 - 1,
    dimension(random.float(-12, -7)),
  ];
  const notch: Vec3 = [dimension(random.float(14, 18)), dimension(random.float(16, 20)), dimension(random.float(12, 16))];
  const notchOffset: Vec3 = [
    -width / 2 + notch[0] / 2 - 1,
    depth / 2 - notch[1] / 2 + 1,
    height / 2 - notch[2] / 2 + 1,
  ];
  const bossRadius = dimension(random.float(8, 10.5));
  const bossHeight = dimension(random.float(15, 21));
  const bossOffset: Vec3 = [
    dimension(random.float(-24, -19)),
    dimension(random.float(-12, -7)),
    height / 2 + bossHeight / 2 - 2,
  ];
  using body = profilePrismY(kernel, profile, depth);
  using pocketSolid = translatedCube(kernel, pocket, pocketOffset);
  using onceCut = kernel.difference(body, pocketSolid);
  using notchSolid = translatedCube(kernel, notch, notchOffset);
  using twiceCut = kernel.difference(onceCut, notchSolid);
  using boss = translatedCylinder(kernel, bossHeight, bossRadius, bossOffset, [0, 0, 0], 32);
  return result(context, "TFE21-rounded-edge-boss-pocket", [
    operation("body", "extrude", "rounded-edge", [], { profile, depth, radius }),
    operation("pocket", "subtract", "pocket", ["body"], { size: pocket, offset: pocketOffset }),
    operation("notch", "subtract", "notch", ["body", "pocket"], { size: notch, offset: notchOffset }),
    operation("boss", "union", "cylinder-boss", ["body", "pocket", "notch"], { radius: bossRadius, height: bossHeight, axis: "z", offset: bossOffset }),
  ], kernel.union([twiceCut, boss]));
};

/** Block with a horizontal cylinder boss on the front face, a vertical through-hole and a top step. */
const horizontalBossHoleBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(72, 82)), dimension(random.float(48, 56)), dimension(random.float(42, 52))];
  const bossRadius = dimension(random.float(9, 11));
  const bossLength = dimension(random.float(18, 24));
  const bossOffset: Vec3 = [
    dimension(random.float(-24, -18)),
    -size[1] / 2 - bossLength / 2 + 3,
    dimension(random.float(2, 7)),
  ];
  const holeRadius = dimension(random.float(7.5, 9.5));
  const holeOffset: Vec3 = [dimension(random.float(18, 24)), dimension(random.float(8, 14)), 0];
  const step: Vec3 = [dimension(random.float(20, 26)), dimension(random.float(16, 22)), dimension(random.float(11, 15))];
  const stepOffset: Vec3 = [
    dimension(random.float(-14, -8)),
    dimension(random.float(6, 11)),
    size[2] / 2 + step[2] / 2 - 2,
  ];
  using body = kernel.cube(size, true);
  using boss = translatedCylinder(kernel, bossLength, bossRadius, bossOffset, [90, 0, 0], 32);
  using joined = kernel.union([body, boss]);
  using hole = translatedCylinder(kernel, size[2] + 12, holeRadius, holeOffset, [0, 0, 0], 32);
  using cut = kernel.difference(joined, hole);
  using stepSolid = translatedCube(kernel, step, stepOffset);
  return result(context, "TFE22-horizontal-boss-hole-block", [
    operation("body", "base", "body", [], { size }),
    operation("boss", "union", "cylinder-boss", ["body"], { radius: bossRadius, height: bossLength, axis: "y", offset: bossOffset }),
    operation("hole", "subtract", "through-hole", ["body", "boss"], { radius: holeRadius, axis: "z", offset: holeOffset }),
    operation("step", "union", "step", ["body", "boss", "hole"], { size: step, offset: stepOffset }),
  ], kernel.union([cut, stepSolid]));
};

/** Block with a through-hole along X, a wedge on top and a corner notch. */
const axialHoleWedgeBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(70, 80)), dimension(random.float(50, 58)), dimension(random.float(40, 50))];
  const holeRadius = dimension(random.float(8, 9.5));
  const holeOffset: Vec3 = [0, dimension(random.float(-13, -8)), dimension(random.float(-10, -7))];
  const wedgeLeft = dimension(random.float(-33, -28));
  const wedgeRight = dimension(random.float(2, 8));
  const wedgeHeight = dimension(random.float(16, 22));
  const wedgeDepth = dimension(random.float(30, 36));
  const wedgeBaseZ = size[2] / 2 - 2;
  const profile: readonly Vec2[] = [
    [wedgeLeft, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ + wedgeHeight],
  ];
  const wedgeOffset: Vec3 = [0, dimension(random.float(0, 5)), 0];
  const notch: Vec3 = [dimension(random.float(15, 20)), dimension(random.float(16, 20)), dimension(random.float(13, 17))];
  const notchOffset: Vec3 = [
    size[0] / 2 - notch[0] / 2 + 1,
    -size[1] / 2 + notch[1] / 2 - 1,
    size[2] / 2 - notch[2] / 2 + 1,
  ];
  using body = kernel.cube(size, true);
  using hole = translatedCylinder(kernel, size[0] + 12, holeRadius, holeOffset, [0, 90, 0], 32);
  using cut = kernel.difference(body, hole);
  using wedge = profilePrismY(kernel, profile, wedgeDepth, wedgeOffset);
  using joined = kernel.union([cut, wedge]);
  using notchSolid = translatedCube(kernel, notch, notchOffset);
  return result(context, "TFE23-axial-hole-wedge-block", [
    operation("body", "base", "body", [], { size }),
    operation("hole", "subtract", "through-hole", ["body"], { radius: holeRadius, axis: "x", offset: holeOffset }),
    operation("wedge", "union", "wedge", ["body", "hole"], { profile, depth: wedgeDepth, offset: wedgeOffset }),
    operation("notch", "subtract", "notch", ["body", "hole", "wedge"], { size: notch, offset: notchOffset }),
  ], kernel.difference(joined, notchSolid));
};

/**
 * Rounded-edge body with a wedge at the back-left, a vertical
 * through-hole at the front-left and a low front-right notch. (A
 * horizontal half-cylinder ridge was tried first and dropped: its
 * silhouette generator line projects into the interior of the top view
 * with no corresponding drawn line, so the correspondence solver rightly
 * rejects the correct view.)
 */
const roundedWedgeHoleBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(80, 90));
  const height = dimension(random.float(36, 44));
  const depth = dimension(random.float(54, 62));
  const radius = dimension(random.float(12, 17));
  const profile = roundedEdgeProfile(width, height, radius);
  const wedgeLeft = dimension(random.float(-34, -30));
  const wedgeRight = dimension(random.float(-10, -5));
  const wedgeHeight = dimension(random.float(16, 22));
  const wedgeDepth = dimension(random.float(20, 24));
  const wedgeBaseZ = height / 2 - 2;
  const wedgeProfile: readonly Vec2[] = [
    [wedgeLeft, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ + wedgeHeight],
  ];
  const wedgeOffset: Vec3 = [0, dimension(random.float(11, 14)), 0];
  const holeRadius = dimension(random.float(7.5, 9));
  const holeOffset: Vec3 = [dimension(random.float(-25, -20)), dimension(random.float(-17, -13)), 0];
  const notch: Vec3 = [dimension(random.float(15, 20)), dimension(random.float(16, 20)), dimension(random.float(11, 13))];
  const notchOffset: Vec3 = [
    width / 2 - notch[0] / 2 + 1,
    -depth / 2 + notch[1] / 2 - 1,
    dimension(random.float(-11, -8)),
  ];
  using body = profilePrismY(kernel, profile, depth);
  using wedge = profilePrismY(kernel, wedgeProfile, wedgeDepth, wedgeOffset);
  using joined = kernel.union([body, wedge]);
  using hole = translatedCylinder(kernel, height + 12, holeRadius, holeOffset, [0, 0, 0], 32);
  using cut = kernel.difference(joined, hole);
  using notchSolid = translatedCube(kernel, notch, notchOffset);
  return result(context, "TFE24-rounded-wedge-hole-block", [
    operation("body", "extrude", "rounded-edge", [], { profile, depth, radius }),
    operation("wedge", "union", "wedge", ["body"], { profile: wedgeProfile, depth: wedgeDepth, offset: wedgeOffset }),
    operation("hole", "subtract", "through-hole", ["body", "wedge"], { radius: holeRadius, axis: "z", offset: holeOffset }),
    operation("notch", "subtract", "notch", ["body", "wedge", "hole"], { size: notch, offset: notchOffset }),
  ], kernel.difference(cut, notchSolid));
};

const template = (
  id: string,
  instantiate: (context: TemplateContext) => GeneratedSolid,
): ObjectTemplate => ({ id, version: 2, allowedQuestionTypes: ["view-recognition"], instantiate });

/** Multi-feature models intended for medium-hard and hard TFE questions. */
export const TFE_ADVANCED_TEMPLATES: readonly ObjectTemplate[] = Object.freeze([
  template("TFE07-gabled-pocket-rib", gabledPocketRib),
  template("TFE08-chamfered-dual-recess", chamferedDualRecess),
  template("TFE09-stepped-undercut-bridge", steppedUndercutBridge),
  template("TFE10-asymmetric-saddle", asymmetricSaddle),
  template("TFE11-tapered-tower-slot", taperedTowerSlot),
  template("TFE12-crossed-ribs-dual-pocket", crossedRibsDualPocket),
  template("TFE13-bore-and-step", boreAndStep),
  template("TFE14-roof-channel-tower", roofChannelTower),
  template("TFE19-diagonal-plate-hole-boss", diagonalPlateHoleBoss),
  template("TFE20-wedge-hole-boss-plate", wedgeHoleBossPlate),
  template("TFE21-rounded-edge-boss-pocket", roundedEdgeBossPocket),
  template("TFE22-horizontal-boss-hole-block", horizontalBossHoleBlock),
  template("TFE23-axial-hole-wedge-block", axialHoleWedgeBlock),
  template("TFE24-rounded-wedge-hole-block", roundedWedgeHoleBlock),
]);
