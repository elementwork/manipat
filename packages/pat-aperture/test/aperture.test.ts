import { canonicalStringify, type JsonValue } from "@manipat/core";
import {
  canonicalizeSilhouette,
  createManifoldKernel,
} from "@manipat/geometry";
import { describe, expect, it } from "vitest";
import {
  createApertureGenerator,
  parseSvgDisplayScale,
  parseSvgViewBox,
  selectPictorialSpin,
  validateApertureQuestion,
} from "../src/index.js";

describe("ApertureGenerator", () => {
  it("reproduces complete questions from a seed", async () => {
    const generator = await createApertureGenerator();
    const first = generator.generate("aperture-replay-003", 3);
    const second = generator.generate("aperture-replay-003", 3);
    expect(canonicalStringify(first as unknown as JsonValue)).toBe(
      canonicalStringify(second as unknown as JsonValue),
    );
  });

  it("generates valid candidates from the base+1-3-feature vocabulary", async () => {
    // Batch 4 vocabulary regression: the default pool is base+1-3-feature
    // objects at every band; advanced 4-6-feature composites are a
    // minority (<=20% of the pool, 0% at d1-d2) instead of 100% at d4-d5.
    const generator = await createApertureGenerator();
    const templates = new Set<string>();
    let accepted = 0;
    let rejected = 0;
    let advancedTemplateCount = 0;
    let basePlusFewFeatures = 0;
    let hardBandAccepted = 0;
    let hardBandAdvanced = 0;
    for (let index = 0; index < 600; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      let question;
      try {
        question = generator.generate(`phase1-${index}`, band);
      } catch {
        // Rejection sampling: an occasional seed whose object cannot
        // produce a valid question is rejected for the caller to retry
        // with another seed (batch generation does exactly that).
        rejected += 1;
        continue;
      }
      accepted += 1;
      const validation = validateApertureQuestion(question);
      expect(validation.passed, `seed phase1-${index}`).toBe(true);
      expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      expect(new Set(question.choices.map(({ svg }) => svg)).size).toBe(5);
      expect(Number(question.metadata.pictorialSubdivisions ?? 0)).toBe(12);
      // Batch-5 target complexity floor per band (difficulty.ts), with
      // no silent fallback below it.
      expect(Number(question.metadata.projectionComplexity ?? 0)).toBeGreaterThanOrEqual(
        [4, 5, 6, 7, 8][band - 1]!,
      );
      // Batch-4 metadata contract.
      expect(typeof question.metadata.featureCount).toBe("number");
      expect(["keyhole", "legacy", "rich", "advanced"]).toContain(
        question.metadata.templateFamily,
      );
      const distractorKinds = question.metadata.distractorKinds as readonly unknown[];
      expect(distractorKinds).toHaveLength(5);
      expect(distractorKinds[question.correctChoiceIndex]).toBeNull();
      if (question.metadata.templateFamily === "advanced") advancedTemplateCount += 1;
      if (Number(question.metadata.featureCount) <= 3) basePlusFewFeatures += 1;
      if (band >= 4) {
        hardBandAccepted += 1;
        if (question.metadata.templateFamily === "advanced") hardBandAdvanced += 1;
      }
      templates.add(question.templateId);
    }
    // Batch-5 hard floors (target complexity with no fallback,
    // single-parameter near-miss floor) reject a few percent of seeds;
    // batch generation retries with another seed.
    expect(rejected / 600).toBeLessThanOrEqual(0.04);
    expect(templates.size).toBeGreaterThanOrEqual(16);
    expect(advancedTemplateCount / accepted).toBeLessThanOrEqual(0.2);
    expect(hardBandAdvanced / hardBandAccepted).toBeLessThanOrEqual(0.3);
    expect(basePlusFewFeatures / accepted).toBeGreaterThanOrEqual(0.85);
  }, 240_000);

  it("rejects a duplicated choice", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("duplicate-check", 2);
    const tampered = {
      ...question,
      choices: [question.choices[0], question.choices[0], ...question.choices.slice(2)],
    };
    expect(validateApertureQuestion(tampered).passed).toBe(false);
  });

  it("shares one display scale between pictorial and choices, with shading", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("scale-check", 3);
    const svgs = [question.prompt.pictorialSvg, ...question.choices.map(({ svg }) => svg)];
    const viewBoxes = svgs.map(parseSvgViewBox);
    // Identical viewBox (origin and size) on prompt and every choice.
    for (const viewBox of viewBoxes) expect(viewBox).toEqual(viewBoxes[0]);
    for (const svg of svgs) expect(parseSvgDisplayScale(svg)).toBe(1);
    expect(question.metadata.sharedViewBox).toEqual(viewBoxes[0]);
    // Shaded faces with multiple grays, not a pure wireframe.
    const fills = new Set(
      [...question.prompt.pictorialSvg.matchAll(/class="pictorial-face"[^>]*fill="([^"]+)"/gu)]
        .map((match) => match[1]),
    );
    expect(fills.size).toBeGreaterThanOrEqual(2);
    // Spin selection recorded and above the decisive-visibility floor.
    expect([0, 90, 180, 270]).toContain(question.metadata.pictorialSpin);
    expect(Number(question.metadata.pictorialDecisiveVisibility)).toBeGreaterThanOrEqual(0.3);
    const validation = validateApertureQuestion(question);
    expect(validation.checks.find(({ id }) => id === "shared-display-scale")?.passed).toBe(true);
    expect(validation.checks.find(({ id }) => id === "pictorial-shading")?.passed).toBe(true);
    expect(validation.checks.find(({ id }) => id === "pictorial-spin-visibility")?.passed).toBe(true);
  });

  it("rejects a renormalized choice rendering (scale tampering)", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("scale-tamper", 2);
    const firstChoice = question.choices[0]!;
    // Simulate the old per-figure normalization: shrink one choice's viewBox
    // so it renders larger than the prompt at the same CSS size.
    const viewBox = parseSvgViewBox(firstChoice.svg)!;
    const shrunk = `viewBox="${viewBox[0] / 2} ${viewBox[1] / 2} ${viewBox[2] / 2} ${viewBox[3] / 2}"`;
    const tampered = {
      ...question,
      choices: [
        { ...firstChoice, svg: firstChoice.svg.replace(/viewBox="[^"]+"/u, shrunk) },
        ...question.choices.slice(1),
      ],
    };
    const validation = validateApertureQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "shared-display-scale")?.passed).toBe(false);
  });

  it("rotates the pictorial spin to show a back-side decisive feature", async () => {
    // Known geometry: a boss on the back-right (+Y/+X) extends the front
    // silhouette (orientation [90,0,0], silhouette axes X/Z) beyond the body
    // on the right. From the base spin-0 camera (-X,-Y,+Z) the boss is
    // largely occluded by the body; the selector must pick a spin that
    // brings the back side toward the camera.
    const kernel = await createManifoldKernel();
    using body = kernel.cube([50, 30, 40], true);
    using bossBase = kernel.cube([20, 18, 16], true);
    using boss = kernel.translate(bossBase, [35, 24, 0]);
    using solid = kernel.union([body, boss]);
    const mesh = kernel.getMesh(solid);
    using rotated = kernel.rotate(solid, [90, 0, 0]);
    using section = kernel.projectXY(rotated);
    const silhouette = canonicalizeSilhouette(kernel.getSection(section));

    const selection = selectPictorialSpin(mesh, [90, 0, 0], silhouette);
    expect(selection.spin).not.toBe(0);
    expect(selection.decisiveVisibility).toBeGreaterThanOrEqual(0.3);
  });
});