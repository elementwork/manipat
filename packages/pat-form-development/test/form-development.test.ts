import { describe, expect, it } from "vitest";
import {
  POLYHEDRA,
  buildFaceAdjacency,
  choiceVisibleFaces,
  createFormDevelopmentPreview,
  createNet,
  facesArePlanar,
  generateFormDevelopmentQuestion,
  parseSvgDisplayScale,
  parseSvgViewBox,
  validateFormDevelopmentQuestion,
  verifyNet,
} from "../src/index.js";

describe("form development", () => {
  it("derives closed adjacency and verifies supported reference nets", () => {
    for (const polyhedron of POLYHEDRA) {
      const adjacency = buildFaceAdjacency(polyhedron);
      expect(adjacency.length).toBeGreaterThanOrEqual(polyhedron.faces.length);
      for (const variant of [0, 1, 2]) {
        expect(verifyNet(polyhedron, createNet(polyhedron, variant)), `${polyhedron.id}:${variant}`).toEqual({ valid: true, errors: [] });
      }
      using preview = createFormDevelopmentPreview(polyhedron);
      expect(preview.surface.geometry.getAttribute("position").count).toBe(polyhedron.vertices.length);
      expect(preview.disposed).toBe(false);
    }
  });

  // Batch 4 replaced the unmarked five-family geometry model (patterns
  // always empty, three deterministic net layouts, profile prisms only at
  // hard bands) with patterned solids across seven families, spanning-
  // tree net sampling, and marking/chirality/adjacency distractors. The
  // assertions below lock the new production contract instead.
  it("generates 1,200 uniquely foldable patterned questions across families", () => {
    const families = new Set<string>();
    const geometries = new Set<string>();
    const signatures = new Set<string>();
    const distractorKinds = new Set<string>();
    const patternKinds = new Set<string>();
    for (let index = 0; index < 1_200; index += 1) {
      const band = ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
      const question = generateFormDevelopmentQuestion(`form-${index}`, band);
      const validation = validateFormDevelopmentQuestion(question);
      expect(validation.matchingChoiceIndices).toEqual([question.correctChoiceIndex]);
      expect(validation.passed).toBe(true);
      expect(new Set(question.choices.map(({ svg }) => svg)).size).toBe(4);
      expect(question.choices.every(({ vertices }) =>
        vertices !== undefined && vertices.length === question.prompt.polyhedron.vertices.length)).toBe(true);
      expect(question.choices.every((choice) => {
        const visibleFaceCount = choice.svg.match(/data-face-id=/gu)?.length ?? 0;
        // Pyramids legitimately show two faces; no choice shows every face.
        return visibleFaceCount >= 2 && visibleFaceCount < question.prompt.polyhedron.faces.length;
      })).toBe(true);
      expect(question.choices.every((choice) =>
        choice.presentedFaces !== undefined
        && choice.vertices !== undefined
        && facesArePlanar(choice.vertices, choice.presentedFaces))).toBe(true);
      const patternedFaceCount = question.metadata.patternedFaceCount as number;
      expect(patternedFaceCount).toBeGreaterThanOrEqual(2);
      expect(question.explanation.markedFaces).toHaveLength(patternedFaceCount);
      expect(question.prompt.net.faces.filter(({ pattern }) => pattern !== undefined))
        .toHaveLength(patternedFaceCount);
      expect(question.metadata.geometryVariation).toBe("continuous-parameters");
      expect(question.metadata.netLayoutStyle).toBe("spanning-tree");
      expect(typeof question.metadata.netLayoutSignature).toBe("string");
      expect(question.metadata.distractorKinds).toHaveLength(3);
      if (band >= 4) expect(patternedFaceCount).toBeGreaterThanOrEqual(3);
      // The correct drawing shows at least one marked face to judge from.
      const correct = question.choices[question.correctChoiceIndex]!;
      expect(choiceVisibleFaces(question.prompt.polyhedron, correct)
        .some(({ pattern }) => pattern !== undefined)).toBe(true);
      families.add(String(question.metadata.solidFamily));
      geometries.add(question.fingerprints.net!);
      signatures.add(String(question.metadata.netLayoutSignature));
      for (const kind of question.metadata.distractorKinds as string[]) {
        distractorKinds.add(kind);
      }
      for (const kind of question.metadata.patternKinds as string[]) {
        patternKinds.add(kind);
      }
    }
    expect(families).toEqual(new Set([
      "cube",
      "triangular-prism",
      "square-pyramid",
      "trapezoidal-prism",
      "house-prism",
      "profile-prism",
      "concave-composite",
    ]));
    expect(distractorKinds).toEqual(new Set([
      "mirror",
      "pattern-swap",
      "pattern-orientation",
      "geometry-deformation",
    ]));
    expect(patternKinds).toEqual(new Set([
      "shaded",
      "half-shaded",
      "diagonal-shaded",
      "stripes",
      "dot",
      "label",
    ]));
    // Spanning-tree layouts are diverse, not three fixed routines.
    expect(signatures.size).toBeGreaterThan(900);
    expect(geometries.size).toBeGreaterThan(1_100);
  }, 180_000);

  it("shares one display scale between the net and all choices", () => {
    const question = generateFormDevelopmentQuestion("form-scale-check", 3);
    const svgs = [question.prompt.svg, ...question.choices.map(({ svg }) => svg)];
    const viewBoxes = svgs.map(parseSvgViewBox);
    // Same square size on every figure; origins may differ by translation.
    const size = viewBoxes[0]![2];
    for (const viewBox of viewBoxes) {
      expect(viewBox![2]).toBe(size);
      expect(viewBox![3]).toBe(size);
    }
    for (const svg of svgs) expect(parseSvgDisplayScale(svg)).toBe(1);
    expect(question.metadata.sharedViewBoxSize).toBe(size);
    expect(
      validateFormDevelopmentQuestion(question).checks
        .find(({ id }) => id === "shared-display-scale")?.passed,
    ).toBe(true);
  });

  it("rejects a renormalized choice rendering (scale tampering)", () => {
    const question = generateFormDevelopmentQuestion("form-scale-tamper", 2);
    const firstChoice = question.choices[0]!;
    const viewBox = parseSvgViewBox(firstChoice.svg)!;
    // Simulate the old per-figure normalization: shrink one choice's viewBox
    // so the solid renders larger than the net at the same CSS size.
    const shrunk = `viewBox="${viewBox[0]} ${viewBox[1]} ${viewBox[2] / 2} ${viewBox[3] / 2}"`;
    const tampered = {
      ...question,
      choices: [
        { ...firstChoice, svg: firstChoice.svg.replace(/viewBox="[^"]+"/u, shrunk) },
        ...question.choices.slice(1),
      ],
    };
    const validation = validateFormDevelopmentQuestion(tampered);
    expect(validation.passed).toBe(false);
    expect(validation.checks.find(({ id }) => id === "shared-display-scale")?.passed).toBe(false);
  });
});
