import { canonicalStringify, type JsonValue } from "@manipat/core";
import { describe, expect, it } from "vitest";
import {
  createTfeGenerator,
  parseSvgDisplayScale,
  parseSvgViewBox,
  validateTfeQuestion,
} from "../src/index.js";

describe("TfeGenerator", () => {
  it("reproduces complete questions from a seed", async () => {
    const generator = await createTfeGenerator();
    const first = generator.generate("tfe-replay", 3);
    const second = generator.generate("tfe-replay", 3);
    expect(canonicalStringify(first as unknown as JsonValue)).toBe(
      canonicalStringify(second as unknown as JsonValue),
    );
  });

  it("generates 1,000 uniquely solvable questions with coherent golden-style choices", async () => {
    const generator = await createTfeGenerator();
    const templates = new Set<string>();
    const missingViews = new Set<string>();
    const mutationKinds = new Set<string>();
    let advancedTemplateCount = 0;
    // Batch 2 rejection sampling: the independent solver now proves each
    // distractor inconsistent and the correct choice consistent under
    // exact visible/hidden semantics. Seeds whose drawing violates those
    // semantics (the projection visibility sampling occasionally draws a
    // segment with the wrong status on part of its length), or whose
    // distractor pool has no three solver-refuted candidates with
    // variety, are rejected by the generator instead of emitting an
    // unproven question. Measured rejection is about 6% of seeds; the
    // attempt bound below fails the test if it regresses past ~17%.
    let accepted = 0;
    let attempts = 0;
    for (let index = 0; accepted < 1_000; index += 1) {
      attempts += 1;
      expect(attempts).toBeLessThanOrEqual(1_200);
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      let question;
      try {
        question = generator.generate(`tfe-${index}`, band);
      } catch {
        continue;
      }
      accepted += 1;
      const validation = validateTfeQuestion(question);
      expect(validation.passed, `seed tfe-${index}`).toBe(true);
      expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      expect(new Set(question.choices.map(({ svg }) => svg)).size).toBe(4);
      const mutations = question.choices.flatMap(({ mutation }) => mutation === undefined ? [] : [mutation]);
      expect(new Set(mutations).size).toBeGreaterThanOrEqual(2);
      // Twelve mutation kinds incl. semantic feature mutations
      // (distribution asserted in batch5/semantic tests).
      expect(question.metadata.distractorModel).toBe("missing-view-semantic-v6-feature-mutations");
      expect(Number(question.metadata.projectionSubdivisions ?? 0)).toBe(6);
      expect(question.templateId.startsWith("TFE")).toBe(true);
      expect(Number(question.metadata.totalProjectionInformation ?? 0)).toBeGreaterThanOrEqual(
        Number(question.metadata.targetInformation ?? 0),
      );
      if (question.metadata.modelTier === "golden-complex-v3") advancedTemplateCount += 1;
      if (band >= 4) {
        // Batch 5: band 4/5 pools are advanced-dominated but keep a
        // curved-foundation minority for line-density control, so
        // feature count is at least 2 rather than always advanced.
        expect(Number(question.metadata.semanticFeatureCount ?? 0)).toBeGreaterThanOrEqual(3);
      }
      templates.add(question.templateId);
      missingViews.add(question.prompt.missingView);
      mutations.forEach((mutation) => mutationKinds.add(mutation));
    }
    expect(templates.size).toBeGreaterThanOrEqual(10);
    expect(advancedTemplateCount).toBeGreaterThan(500);
    expect(missingViews).toEqual(new Set(["front", "top", "end"]));
    expect(mutationKinds).toContain("dimension-change");
    expect(mutationKinds.size).toBeGreaterThanOrEqual(6);
    expect(mutationKinds).toContain("visibility-flip");
  }, 600_000); // batch-5 near-miss combo search + solver admission is slower per question

  it("shares one display scale between given views and choices", async () => {
    const generator = await createTfeGenerator();
    const question = generator.generate("tfe-scale-check", 3);
    const svgs = [
      ...question.prompt.givenViews.map(({ svg }) => svg),
      ...question.choices.map(({ svg }) => svg),
    ];
    const viewBoxes = svgs.map(parseSvgViewBox);
    for (const viewBox of viewBoxes) expect(viewBox).toEqual(viewBoxes[0]);
    for (const svg of svgs) expect(parseSvgDisplayScale(svg)).toBe(1);
    expect(question.metadata.sharedViewBox).toEqual(viewBoxes[0]);
    expect(
      validateTfeQuestion(question).checks
        .find(({ id }) => id === "shared-display-scale")?.passed,
    ).toBe(true);
  });

  it("rejects a renormalized given view (scale tampering)", async () => {
    const generator = await createTfeGenerator();
    const question = generator.generate("tfe-scale-tamper", 2);
    const firstGiven = question.prompt.givenViews[0]!;
    const viewBox = parseSvgViewBox(firstGiven.svg)!;
    const shrunk = `viewBox="${viewBox[0] / 2} ${viewBox[1] / 2} ${viewBox[2] / 2} ${viewBox[3] / 2}"`;
    const tampered = {
      ...question,
      prompt: {
        ...question.prompt,
        givenViews: [
          { ...firstGiven, svg: firstGiven.svg.replace(/viewBox="[^"]+"/u, shrunk) },
          ...question.prompt.givenViews.slice(1),
        ],
      },
    };
    const validation = validateTfeQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "shared-display-scale")?.passed).toBe(false);
  });
});
