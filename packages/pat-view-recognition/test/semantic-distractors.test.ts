import { describe, expect, it } from "vitest";
import {
  analyzeTfeChoice,
  createTfeGenerator,
  detectTfeFeatureGroups,
  tagTfeSegments,
  tfeDistractorCandidates,
  validateTfeQuestion,
} from "../src/index.js";

const SEMANTIC_KINDS = new Set([
  "feature-kind-swap",
  "feature-swap",
  "feature-duplicate",
  "feature-flip-side",
]);

describe("semantic TFE distractors (re-audit leftover 2)", () => {
  it("detects circle/pair/rectangle feature groups in the diagonal plate", async () => {
    const generator = await createTfeGenerator();
    let checked = 0;
    let totalGroups = 0;
    let maxGroups = 0;
    for (let index = 0; index < 120 && checked < 3; index += 1) {
      let question;
      try {
        question = generator.generate(`semantic-groups-${index}`, 5);
      } catch {
        continue;
      }
      if (question.templateId !== "TFE19-diagonal-plate-hole-boss") continue;
      const correct = question.choices[question.correctChoiceIndex]!.view;
      const groups = detectTfeFeatureGroups(tagTfeSegments(correct), correct.bounds);
      // Hole + boss read as two circles (top) or two wall pairs
      // (front/end); the rib adds a rectangle or pair. Detection is
      // conservative (disjoint members), so a side view may resolve
      // only one group when lines are shared.
      expect(groups.length).toBeGreaterThanOrEqual(1);
      expect(groups.some(({ kind }) => kind === "circle" || kind === "pair")).toBe(true);
      totalGroups += groups.length;
      maxGroups = Math.max(maxGroups, groups.length);
      checked += 1;
    }
    expect(checked).toBe(3);
    expect(totalGroups).toBeGreaterThanOrEqual(4);
    expect(maxGroups).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it("solver refutes hole<->boss kind swaps by feature-status", async () => {
    const generator = await createTfeGenerator();
    let refutedByStatus = 0;
    let examined = 0;
    for (let index = 0; index < 80 && examined < 12; index += 1) {
      let question;
      try {
        question = generator.generate(`semantic-kindswap-${index}`, 5);
      } catch {
        continue;
      }
      if (question.metadata.hasCylinderFeature !== true) continue;
      const correct = question.choices[question.correctChoiceIndex]!.view;
      const candidates = tfeDistractorCandidates(
        correct,
        { givenViews: question.prompt.givenViews, missingView: question.prompt.missingView },
        { difficulty: 5 },
      ).filter(({ mutation }) => mutation === "feature-kind-swap");
      for (const candidate of candidates) {
        examined += 1;
        const analysis = analyzeTfeChoice(
          question.prompt.givenViews,
          question.prompt.missingView,
          { name: question.prompt.missingView, view: candidate.view },
        );
        // Every admitted kind-swap must carry a named inconsistency;
        // the status-only ones are decided by feature-status.
        if (!analysis.consistent
          && analysis.inconsistencies.some(({ kind }) => kind === "feature-status")) {
          refutedByStatus += 1;
        }
      }
    }
    expect(examined).toBeGreaterThanOrEqual(6);
    expect(refutedByStatus).toBeGreaterThanOrEqual(3);
  }, 180_000);

  it("band 5 composition: semantic share, flip share, no dominant family", async () => {
    const generator = await createTfeGenerator();
    const kinds = new Map<string, number>();
    const cylinderKinds = new Map<string, number>();
    let accepted = 0;
    for (let index = 0; accepted < 90 && index < 140; index += 1) {
      let question;
      try {
        question = generator.generate(`semantic-dist-${index}`, 5);
      } catch {
        continue;
      }
      expect(validateTfeQuestion(question).passed).toBe(true);
      accepted += 1;
      for (const choice of question.choices) {
        if (choice.mutation === undefined) continue;
        kinds.set(choice.mutation, (kinds.get(choice.mutation) ?? 0) + 1);
        if (question.metadata.hasCylinderFeature === true) {
          cylinderKinds.set(choice.mutation, (cylinderKinds.get(choice.mutation) ?? 0) + 1);
        }
      }
    }
    expect(accepted).toBe(90);
    const share = (counts: Map<string, number>, predicate: (kind: string) => boolean): number => {
      const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
      const part = [...counts.entries()]
        .filter(([kind]) => predicate(kind))
        .reduce((sum, [, value]) => sum + value, 0);
      return part / total;
    };
    // Re-audit §4.2 targets (300-question acceptance run in the
    // leftover report; this sample asserts with slack): semantic
    // family at least ~30% in cylinder questions, visibility-flip
    // retained at >=10% overall, no family above 40%.
    expect(share(cylinderKinds, (kind) => SEMANTIC_KINDS.has(kind)))
      .toBeGreaterThanOrEqual(0.24);
    expect(share(kinds, (kind) => kind === "visibility-flip"))
      .toBeGreaterThanOrEqual(0.06);
    for (const kind of kinds.keys()) {
      expect(share(kinds, (candidate) => candidate === kind), kind)
        .toBeLessThanOrEqual(0.4);
    }
  }, 240_000);
});
