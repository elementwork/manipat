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
    const first = generator.generate("aperture-replay-001", 3);
    const second = generator.generate("aperture-replay-001", 3);
    expect(canonicalStringify(first as unknown as JsonValue)).toBe(
      canonicalStringify(second as unknown as JsonValue),
    );
  });

  it("generates 1,000 valid candidates with complex source geometry at hard bands", async () => {
    const generator = await createApertureGenerator();
    const templates = new Set<string>();
    let advancedTemplateCount = 0;
    for (let index = 0; index < 1_000; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generator.generate(`phase1-${index}`, band);
      const validation = validateApertureQuestion(question);
      expect(validation.passed, `seed phase1-${index}`).toBe(true);
      expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      expect(new Set(question.choices.map(({ svg }) => svg)).size).toBe(5);
      expect(Number(question.metadata.pictorialSubdivisions ?? 0)).toBe(12);
      expect(Number(question.metadata.projectionComplexity ?? 0)).toBeGreaterThanOrEqual(
        band === 1 ? 4 : band === 2 ? 5 : 6,
      );
      if (question.metadata.modelTier === "golden-complex-v3") advancedTemplateCount += 1;
      if (band >= 4) {
        expect(question.metadata.modelTier, `seed phase1-${index}`).toBe("golden-complex-v3");
        expect(Number(question.metadata.semanticFeatureCount ?? 0)).toBeGreaterThanOrEqual(4);
      }
      templates.add(question.templateId);
    }
    expect(templates.size).toBeGreaterThanOrEqual(16);
    expect(advancedTemplateCount).toBeGreaterThan(500);
  }, 180_000);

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