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
): GeneratedSolid => {
  const recipe: SolidRecipe = {
    id: `${templateId}:${context.seed}`,
    version: 1,
    seed: context.seed,
    templateId,
    operations,
  };
  return { solid, recipe, provenance: operations as readonly FeatureProvenance[] };
};

const translatedCube = (
  kernel: GeometryKernel,
  size: Vec3,
  translation: Vec3,
): SolidHandle => {
  using cube = kernel.cube(size, true);
  return kernel.translate(cube, translation);
};

/** Extrude an X/Z profile through Y (wedge and rounded-edge bodies). */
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
 * Cylinder with 32 circular segments (batch 3 bound): chord deviation from
 * the true circle is r(1 - cos(pi/32)) ≈ 0.48% of r, so the drawn circle
 * and its tangent (silhouette) lines stay true to scale.
 */
const translatedCylinder = (
  kernel: GeometryKernel,
  height: number,
  radius: number,
  translation: Vec3,
  rotation: Vec3 = [0, 0, 0],
): SolidHandle => {
  using cylinder = kernel.cylinder(height, radius, radius, 32, true);
  using oriented = kernel.rotate(cylinder, rotation);
  return kernel.translate(oriented, translation);
};

/**
 * X/Z profile of a block whose top-right long edge is rounded with a
 * quarter-circle of the given radius (16 arc chords, so the drawn arc
 * deviates from the true circle by well under 0.5% of the radius). The
 * arc is tangent to the top face at x = width/2 - radius and tangent to
 * the right face at z = height/2 - radius. The tangent transitions are
 * smooth, so no tangent line is drawn: the top and end views read as
 * full-extent rectangles and only the front view shows the arc.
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

/**
 * TFE foundation templates. Batch 4 adds the curved/slanted vocabulary the
 * audit found missing (cylinder boss, cylinder through-hole, wedge,
 * rounded edge) alongside the original orthogonal families: DAT objects
 * are a base primitive plus one to three features, and the solid/dashed
 * reading of a hole versus a boss is a core TFE cue. Each family places
 * its features asymmetrically so front, top and end each carry
 * independent position and visibility evidence.
 */
const steppedCorner = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const baseSize: Vec3 = [dimension(random.float(62, 72)), dimension(random.float(46, 56)), dimension(random.float(20, 26))];
  const middleSize: Vec3 = [dimension(random.float(38, 48)), dimension(random.float(30, 40)), dimension(random.float(18, 24))];
  const topSize: Vec3 = [dimension(random.float(18, 26)), dimension(random.float(16, 24)), dimension(random.float(14, 20))];
  const middleOffset: Vec3 = [dimension(random.float(-10, -4)), dimension(random.float(-6, 5)), baseSize[2] / 2 + middleSize[2] / 2 - 2];
  const topOffset: Vec3 = [dimension(random.float(8, 14)), dimension(random.float(3, 9)), middleOffset[2] + middleSize[2] / 2 + topSize[2] / 2 - 2];
  using base = kernel.cube(baseSize, true);
  using middle = translatedCube(kernel, middleSize, middleOffset);
  using top = translatedCube(kernel, topSize, topOffset);
  return result(context, "TFE01-stepped-corner", [
    operation("body", "base", "body", [], { size: baseSize }),
    operation("middle-step", "union", "step", ["body"], { size: middleSize, offset: middleOffset }),
    operation("top-step", "union", "step", ["body", "middle-step"], { size: topSize, offset: topOffset }),
  ], kernel.union([base, middle, top]));
};

const topFrontPocket = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(60, 70)), dimension(random.float(46, 56)), dimension(random.float(38, 48))];
  const pocketSize: Vec3 = [dimension(random.float(18, 26)), dimension(random.float(28, 36)), dimension(random.float(22, 30))];
  const pocketOffset: Vec3 = [
    dimension(random.float(6, 14)),
    -size[1] / 2 + pocketSize[1] / 2 - 2,
    size[2] / 2 - pocketSize[2] / 2 + 2,
  ];
  using base = kernel.cube(size, true);
  using pocket = translatedCube(kernel, pocketSize, pocketOffset);
  return result(context, "TFE02-top-front-pocket", [
    operation("body", "base", "body", [], { size }),
    operation("pocket", "subtract", "pocket", ["body"], { size: pocketSize, offset: pocketOffset }),
  ], kernel.difference(base, pocket));
};

const bridge = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const pillarSize: Vec3 = [dimension(random.float(15, 20)), dimension(random.float(34, 44)), dimension(random.float(30, 40))];
  const halfSpan = dimension(random.float(19, 24));
  const slabSize: Vec3 = [halfSpan * 2 + pillarSize[0], pillarSize[1], dimension(random.float(10, 14))];
  const slabZ = pillarSize[2] / 2 + slabSize[2] / 2 - 2;
  using left = translatedCube(kernel, pillarSize, [-halfSpan, 0, 0]);
  using right = translatedCube(kernel, pillarSize, [halfSpan, 0, 0]);
  using slab = translatedCube(kernel, slabSize, [0, 0, slabZ]);
  return result(context, "TFE03-bridge", [
    operation("left-pillar", "base", "pillar", [], { size: pillarSize, offset: [-halfSpan, 0, 0] }),
    operation("right-pillar", "union", "pillar", ["left-pillar"], { size: pillarSize, offset: [halfSpan, 0, 0] }),
    operation("top-slab", "union", "bridge", ["left-pillar", "right-pillar"], { size: slabSize, offset: [0, 0, slabZ] }),
  ], kernel.union([left, right, slab]));
};

const terrace = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const lower: Vec3 = [dimension(random.float(66, 74)), dimension(random.float(48, 56)), dimension(random.float(16, 21))];
  const middle: Vec3 = [dimension(random.float(44, 52)), dimension(random.float(34, 42)), dimension(random.float(16, 21))];
  const upper: Vec3 = [dimension(random.float(24, 32)), dimension(random.float(22, 30)), dimension(random.float(15, 20))];
  const middleOffset: Vec3 = [dimension(random.float(-10, -4)), dimension(random.float(2, 7)), lower[2] / 2 + middle[2] / 2 - 2];
  const upperOffset: Vec3 = [dimension(random.float(7, 13)), dimension(random.float(-6, 1)), middleOffset[2] + middle[2] / 2 + upper[2] / 2 - 2];
  using low = kernel.cube(lower, true);
  using mid = translatedCube(kernel, middle, middleOffset);
  using high = translatedCube(kernel, upper, upperOffset);
  return result(context, "TFE04-terrace", [
    operation("lower", "base", "body", [], { size: lower }),
    operation("middle", "union", "step", ["lower"], { size: middle, offset: middleOffset }),
    operation("upper", "union", "step", ["lower", "middle"], { size: upper, offset: upperOffset }),
  ], kernel.union([low, mid, high]));
};

const cornerNotch = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(60, 70)), dimension(random.float(48, 58)), dimension(random.float(38, 48))];
  const notch: Vec3 = [dimension(random.float(22, 30)), dimension(random.float(20, 28)), dimension(random.float(20, 28))];
  const offset: Vec3 = [
    size[0] / 2 - notch[0] / 2 + 2,
    size[1] / 2 - notch[1] / 2 + 2,
    size[2] / 2 - notch[2] / 2 + 2,
  ];
  using base = kernel.cube(size, true);
  using cut = translatedCube(kernel, notch, offset);
  return result(context, "TFE05-corner-notch", [
    operation("body", "base", "body", [], { size }),
    operation("corner-notch", "subtract", "notch", ["body"], { size: notch, offset }),
  ], kernel.difference(base, cut));
};

const crossingRibs = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const base: Vec3 = [dimension(random.float(58, 68)), dimension(random.float(46, 54)), dimension(random.float(20, 26))];
  const verticalRib: Vec3 = [dimension(random.float(14, 20)), base[1], dimension(random.float(20, 28))];
  const transverseRib: Vec3 = [dimension(random.float(38, 48)), dimension(random.float(12, 17)), dimension(random.float(14, 20))];
  const ribZ = base[2] / 2 + verticalRib[2] / 2 - 2;
  const transverseZ = base[2] / 2 + transverseRib[2] / 2 - 2;
  const verticalOffset: Vec3 = [dimension(random.float(-10, 9)), 0, ribZ];
  const transverseOffset: Vec3 = [dimension(random.float(5, 12)), dimension(random.float(-8, 7)), transverseZ];
  using body = kernel.cube(base, true);
  using ribA = translatedCube(kernel, verticalRib, verticalOffset);
  using ribB = translatedCube(kernel, transverseRib, transverseOffset);
  return result(context, "TFE06-crossing-ribs", [
    operation("body", "base", "body", [], { size: base }),
    operation("rib-a", "union", "rib", ["body"], { size: verticalRib, offset: verticalOffset }),
    operation("rib-b", "union", "rib", ["body", "rib-a"], { size: transverseRib, offset: transverseOffset }),
  ], kernel.union([body, ribA, ribB]));
};

/** Block with a vertical cylinder boss on top and a front-right top notch. */
const cylinderBossBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(62, 72)), dimension(random.float(46, 56)), dimension(random.float(34, 44))];
  const bossRadius = dimension(random.float(8, 11));
  const bossHeight = dimension(random.float(16, 24));
  const bossOffset: Vec3 = [
    dimension(random.float(-16, -8)),
    dimension(random.float(4, 10)),
    size[2] / 2 + bossHeight / 2 - 2,
  ];
  const notch: Vec3 = [dimension(random.float(16, 22)), dimension(random.float(16, 22)), dimension(random.float(14, 20))];
  const notchOffset: Vec3 = [
    size[0] / 2 - notch[0] / 2 + 1,
    -size[1] / 2 + notch[1] / 2 - 1,
    size[2] / 2 - notch[2] / 2 + 1,
  ];
  using body = kernel.cube(size, true);
  using boss = translatedCylinder(kernel, bossHeight, bossRadius, bossOffset);
  using joined = kernel.union([body, boss]);
  using cut = translatedCube(kernel, notch, notchOffset);
  return result(context, "TFE15-cylinder-boss-block", [
    operation("body", "base", "body", [], { size }),
    operation("boss", "union", "cylinder-boss", ["body"], { radius: bossRadius, height: bossHeight, axis: "z", offset: bossOffset }),
    operation("notch", "subtract", "notch", ["body", "boss"], { size: notch, offset: notchOffset }),
  ], kernel.difference(joined, cut));
};

/** Block with a vertical cylinder through-hole and an offset top step. */
const throughHoleBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(64, 74)), dimension(random.float(48, 58)), dimension(random.float(36, 46))];
  const holeRadius = dimension(random.float(7.5, 10.5));
  const holeOffset: Vec3 = [dimension(random.float(-17, -10)), dimension(random.float(5, 11)), 0];
  const step: Vec3 = [dimension(random.float(20, 24)), dimension(random.float(18, 22)), dimension(random.float(12, 18))];
  const stepOffset: Vec3 = [
    dimension(random.float(14, 18)),
    dimension(random.float(-10, -5)),
    size[2] / 2 + step[2] / 2 - 2,
  ];
  using body = kernel.cube(size, true);
  using hole = translatedCylinder(kernel, size[2] + 12, holeRadius, holeOffset);
  using cut = kernel.difference(body, hole);
  using stepSolid = translatedCube(kernel, step, stepOffset);
  return result(context, "TFE16-through-hole-block", [
    operation("body", "base", "body", [], { size }),
    operation("hole", "subtract", "through-hole", ["body"], { radius: holeRadius, axis: "z", offset: holeOffset }),
    operation("step", "union", "step", ["body", "hole"], { size: step, offset: stepOffset }),
  ], kernel.union([cut, stepSolid]));
};

/** Base slab with a wedge (triangular prism) on top and a top pocket. */
const wedgeBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const size: Vec3 = [dimension(random.float(68, 78)), dimension(random.float(48, 58)), dimension(random.float(18, 24))];
  const wedgeLeft = dimension(random.float(-32, -26));
  const wedgeRight = dimension(random.float(4, 10));
  const wedgeHeight = dimension(random.float(20, 28));
  const wedgeDepth = dimension(random.float(32, 42));
  const wedgeBaseZ = size[2] / 2 - 2;
  const profile: readonly Vec2[] = [
    [wedgeLeft, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ],
    [wedgeRight, wedgeBaseZ + wedgeHeight],
  ];
  const wedgeOffset: Vec3 = [0, dimension(random.float(-6, 2)), 0];
  const pocket: Vec3 = [dimension(random.float(15, 19)), dimension(random.float(18, 24)), dimension(random.float(12, 16))];
  const pocketOffset: Vec3 = [
    dimension(random.float(20, 24)),
    dimension(random.float(-14, -8)),
    size[2] / 2 - pocket[2] / 2 + 1,
  ];
  using body = kernel.cube(size, true);
  using wedge = profilePrismY(kernel, profile, wedgeDepth, wedgeOffset);
  using joined = kernel.union([body, wedge]);
  using cut = translatedCube(kernel, pocket, pocketOffset);
  return result(context, "TFE17-wedge-block", [
    operation("body", "base", "body", [], { size }),
    operation("wedge", "union", "wedge", ["body"], { profile, depth: wedgeDepth, offset: wedgeOffset }),
    operation("pocket", "subtract", "pocket", ["body", "wedge"], { size: pocket, offset: pocketOffset }),
  ], kernel.difference(joined, cut));
};

/** Block with a rounded top edge, a small top block and a front pocket. */
const roundedEdgeBlock = (context: TemplateContext): GeneratedSolid => {
  const { kernel, random } = context;
  const width = dimension(random.float(64, 74));
  const height = dimension(random.float(40, 50));
  const depth = dimension(random.float(46, 56));
  const radius = dimension(random.float(13, 19));
  const profile = roundedEdgeProfile(width, height, radius);
  const block: Vec3 = [dimension(random.float(18, 26)), dimension(random.float(20, 28)), dimension(random.float(12, 18))];
  const blockOffset: Vec3 = [
    dimension(random.float(-20, -12)),
    dimension(random.float(-8, 2)),
    height / 2 + block[2] / 2 - 2,
  ];
  const pocket: Vec3 = [dimension(random.float(14, 18)), dimension(random.float(16, 22)), dimension(random.float(14, 18))];
  const pocketOffset: Vec3 = [
    dimension(random.float(-22, -16)),
    -depth / 2 + pocket[1] / 2 - 1,
    dimension(random.float(-12, -6)),
  ];
  using body = profilePrismY(kernel, profile, depth);
  using blockSolid = translatedCube(kernel, block, blockOffset);
  using joined = kernel.union([body, blockSolid]);
  using cut = translatedCube(kernel, pocket, pocketOffset);
  return result(context, "TFE18-rounded-edge-block", [
    operation("body", "extrude", "rounded-edge", [], { profile, depth, radius }),
    operation("top-block", "union", "step", ["body"], { size: block, offset: blockOffset }),
    operation("pocket", "subtract", "pocket", ["body", "top-block"], { size: pocket, offset: pocketOffset }),
  ], kernel.difference(joined, cut));
};

const template = (
  id: string,
  instantiate: (context: TemplateContext) => GeneratedSolid,
): ObjectTemplate => ({ id, version: 1, allowedQuestionTypes: ["view-recognition"], instantiate });

export const TFE_TEMPLATES: readonly ObjectTemplate[] = Object.freeze([
  template("TFE01-stepped-corner", steppedCorner),
  template("TFE02-top-front-pocket", topFrontPocket),
  template("TFE03-bridge", bridge),
  template("TFE04-terrace", terrace),
  template("TFE05-corner-notch", cornerNotch),
  template("TFE06-crossing-ribs", crossingRibs),
  template("TFE15-cylinder-boss-block", cylinderBossBlock),
  template("TFE16-through-hole-block", throughHoleBlock),
  template("TFE17-wedge-block", wedgeBlock),
  template("TFE18-rounded-edge-block", roundedEdgeBlock),
]);
