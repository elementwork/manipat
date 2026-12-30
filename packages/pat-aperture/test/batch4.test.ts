import { createRandomSource, type Vec2 } from "@manipat/core";
import {
  canonicalizeSilhouette,
  createManifoldKernel,
  mapSilhouette,
  silhouetteFingerprint,
  validateGeometryQuality,
  type CanonicalSection2D,
} from "@manipat/geometry";
import { APERTURE_KEYHOLE_TEMPLATES } from "@manipat/object-generator";
import { describe, expect, it } from "vitest";
import {
  apertureCanContain,
  apertureTemplateFamily,
  apertureTemplatePoolFor,
  createApertureGenerator,
  generateApertureDistractors,
  passesSilhouetteQualityFloor,
  semanticDistractorCandidates,
  silhouetteEquivalent,
  silhouetteQualityMetrics,
  validateApertureQuestion,
  type ApertureQuestion,
} from "../src/index.js";

const silhouetteOf = (polygons: readonly (readonly Vec2[])[]): CanonicalSection2D =>
  canonicalizeSilhouette({
    polygons,
    bounds: { min: [0, 0], max: [0, 0] },
  });

// Asymmetric stepped outline: base plus a raised feature, no symmetry.
const STEP: readonly Vec2[] = [
  [0, 0], [60, 0], [60, 20], [35, 20], [35, 45], [15, 45], [15, 30], [0, 30],
];
const step = silhouetteOf([STEP]);

const rotate = (silhouette: CanonicalSection2D, degrees: number): CanonicalSection2D => {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return mapSilhouette(silhouette, ([x, y]): Vec2 => [
    x * cos - y * sin,
    x * sin + y * cos,
  ]);
};

describe("batch 4 template pool (vocabulary regression)", () => {
  it("keeps advanced composites a minority at every band", () => {
    for (const band of [1, 2, 3, 4, 5] as const) {
      const pool = apertureTemplatePoolFor(band);
      const share = (family: string): number =>
        pool.filter((template) => apertureTemplateFamily(template.id) === family).length
        / pool.length;
      expect(share("advanced"), `band ${band}`).toBeLessThanOrEqual(0.2);
      expect(share("keyhole"), `band ${band}`).toBeGreaterThanOrEqual(0.4);
      if (band <= 2) expect(share("advanced"), `band ${band}`).toBe(0);
    }
  });

  it("keyhole templates are base+1-3 features with valid geometry", async () => {
    const kernel = await createManifoldKernel();
    expect(APERTURE_KEYHOLE_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const template of APERTURE_KEYHOLE_TEMPLATES) {
      const generated = template.instantiate({
        kernel,
        seed: `${template.id}:fixture`,
        random: createRandomSource(`${template.id}:fixture`).fork("parameters"),
      });
      using solid = generated.solid;
      expect(validateGeometryQuality(kernel, solid).passed, template.id).toBe(true);
      // provenance[0] is the base; the rest are features.
      expect(generated.provenance.length - 1, template.id).toBeGreaterThanOrEqual(1);
      expect(generated.provenance.length - 1, template.id).toBeLessThanOrEqual(3);
    }
  });

  it("K01 wedge: front silhouette shows the slant, side silhouette hides it", async () => {
    // The eruditionprep example's defining trick: slanted wedge on a narrow
    // base, correct side-side aperture with the slant invisible.
    const kernel = await createManifoldKernel();
    const template = APERTURE_KEYHOLE_TEMPLATES[0]!;
    expect(template.id).toBe("K01-wedge-narrow-base");
    const generated = template.instantiate({
      kernel,
      seed: "k01-oracle",
      random: createRandomSource("k01-oracle").fork("parameters"),
    });
    using solid = generated.solid;
    const projectionAt = (orientation: readonly [number, number, number]) => {
      using rotated = kernel.rotate(solid, [...orientation]);
      using section = kernel.projectXY(rotated);
      return canonicalizeSilhouette(kernel.getSection(section));
    };
    const hasSlantedEdge = (silhouette: CanonicalSection2D): boolean =>
      silhouette.polygons.some((polygon) =>
        polygon.some((point, index) => {
          const next = polygon[(index + 1) % polygon.length]!;
          return Math.abs(next[0] - point[0]) > 0.01
            && Math.abs(next[1] - point[1]) > 0.01;
        }));
    expect(hasSlantedEdge(projectionAt([90, 0, 0]))).toBe(true);
    expect(hasSlantedEdge(projectionAt([0, 90, 0]))).toBe(false);
  });
});

describe("batch 4 semantic distractors (oracle)", () => {
  it("builds protrusion/feature-shift/proportion candidates from a known outline", () => {
    const candidates = semanticDistractorCandidates(step, [step]);
    const kinds = new Set(candidates.map(({ kind }) => kind));
    expect(kinds).toContain("protrusion-added");
    expect(kinds).toContain("protrusion-removed");
    expect(kinds).toContain("feature-shift");
    expect(kinds).toContain("single-parameter-proportion");
    // No rotation/mirror family: those are equivalent correct openings.
    for (const { silhouette } of candidates) {
      expect(silhouetteEquivalent(silhouette, step)).toBe(false);
    }
  });

  it("protrusion-added is non-equivalent and non-containing; full-size tab would contain", () => {
    const tab = semanticDistractorCandidates(step, [step])
      .find(({ kind }) => kind === "protrusion-added")!;
    expect(silhouetteEquivalent(tab.silhouette, step)).toBe(false);
    expect(apertureCanContain(tab.silhouette, step)).toBe(false);
    // Undoing the outline shrink gives the pure superset (correct outline
    // plus tab), which the object fits through — exactly why admission
    // must reject it and the candidate is presented shrunk.
    const cx = (tab.silhouette.bounds.min[0] + tab.silhouette.bounds.max[0]) / 2;
    const cy = (tab.silhouette.bounds.min[1] + tab.silhouette.bounds.max[1]) / 2;
    const unshrunk = mapSilhouette(tab.silhouette, ([x, y]): Vec2 => [
      cx + (x - cx) / 0.9,
      cy + (y - cy) / 0.9,
    ]);
    expect(apertureCanContain(unshrunk, step)).toBe(true);
  });

  it("selected distractors are kind-diverse near misses clearing the quality floor", () => {
    const distractors = generateApertureDistractors(step, [step]);
    expect(distractors).toHaveLength(4);
    expect(new Set(distractors.map(({ kind }) => kind)).size).toBeGreaterThanOrEqual(3);
    for (const distractor of distractors) {
      expect(silhouetteEquivalent(distractor.silhouette, step)).toBe(false);
      expect(apertureCanContain(distractor.silhouette, step)).toBe(false);
      expect(passesSilhouetteQualityFloor(distractor.silhouette)).toBe(true);
      expect(distractor.reason.details?.kind).toBe(distractor.kind);
    }
  });

  it("admits a proven non-principal silhouette and rejects equivalent/containing ones", () => {
    // A real off-axis-style outline: neither congruent to nor containing
    // the correct silhouette.
    const offAxis = silhouetteOf([[[0, 0], [55, 5], [65, 30], [40, 50], [10, 45], [-5, 20]]]);
    expect(silhouetteEquivalent(offAxis, step)).toBe(false);
    expect(apertureCanContain(offAxis, step)).toBe(false);
    const admitted = generateApertureDistractors(step, [step], 4, {
      nonPrincipalSilhouettes: [{ silhouette: offAxis, axisDegrees: [30, 0, 0] }],
    });
    expect(admitted.map(({ kind }) => kind)).toContain("non-principal-silhouette");

    // Negative: a rotated copy of the correct outline offered as a
    // "non-principal" candidate is a second correct answer — never admitted.
    const rotatedCorrect = generateApertureDistractors(step, [step], 4, {
      nonPrincipalSilhouettes: [{ silhouette: rotate(step, 37), axisDegrees: [30, 0, 0] }],
    });
    expect(rotatedCorrect.map(({ kind }) => kind)).not.toContain("non-principal-silhouette");
    expect(rotatedCorrect.some(({ silhouette }) =>
      silhouetteEquivalent(silhouette, step))).toBe(false);

    // Negative: a larger outline that can contain the correct silhouette
    // (multi-solution) is likewise rejected.
    const containing = mapSilhouette(step, ([x, y]): Vec2 => [
      30 + (x - 30) * 1.3,
      22 + (y - 22) * 1.3,
    ]);
    const rejected = generateApertureDistractors(step, [step], 4, {
      nonPrincipalSilhouettes: [{ silhouette: containing, axisDegrees: [30, 0, 0] }],
    });
    expect(rejected.map(({ kind }) => kind)).not.toContain("non-principal-silhouette");
    expect(rejected.some(({ silhouette }) =>
      apertureCanContain(silhouette, step))).toBe(false);
  });
});

describe("batch 4 silhouette quality floor", () => {
  it("rejects slit and pure-rectangle outlines", () => {
    const slit = silhouetteOf([
      [[0, 0], [60, 0], [60, 40], [31, 40], [31, 10], [30, 10], [30, 40], [0, 40]],
    ]);
    expect(silhouetteQualityMetrics(slit).facingWidthRatio).toBeLessThan(0.03);
    expect(passesSilhouetteQualityFloor(slit)).toBe(false);

    const rectangle = silhouetteOf([[[0, 0], [60, 0], [60, 40], [0, 40]]]);
    expect(silhouetteQualityMetrics(rectangle).isRectangleLike).toBe(true);
    expect(passesSilhouetteQualityFloor(rectangle)).toBe(false);
    // A trapezoid (wedge profile) is a legitimate keyhole outline.
    const trapezoid = silhouetteOf([[[-30, 0], [30, 0], [12, 40], [-14, 40]]]);
    expect(silhouetteQualityMetrics(trapezoid).isRectangleLike).toBe(false);
    expect(passesSilhouetteQualityFloor(trapezoid)).toBe(true);
  });

  it("validator rejects slit/rectangle distractors in a generated question", async () => {
    const generator = await createApertureGenerator();
    const question = generator.generate("batch4-quality-floor", 3);
    const distractorIndex = (question.correctChoiceIndex + 1) % question.choices.length;
    const withSilhouette = (silhouette: CanonicalSection2D): ApertureQuestion => ({
      ...question,
      choices: question.choices.map((choice, index) =>
        index === distractorIndex
          ? { ...choice, silhouette, fingerprint: silhouetteFingerprint(silhouette) }
          : choice),
    });
    const slit = silhouetteOf([
      [[0, 0], [60, 0], [60, 40], [31, 40], [31, 10], [30, 10], [30, 40], [0, 40]],
    ]);
    const slitValidation = validateApertureQuestion(withSilhouette(slit));
    expect(slitValidation.passed).toBe(false);
    expect(slitValidation.checks.find(({ id }) => id === "distractor-quality-floor")?.passed)
      .toBe(false);

    const rectangle = silhouetteOf([[[0, 0], [60, 0], [60, 40], [0, 40]]]);
    const rectangleValidation = validateApertureQuestion(withSilhouette(rectangle));
    expect(rectangleValidation.passed).toBe(false);
    expect(
      rectangleValidation.checks.find(({ id }) => id === "distractor-quality-floor")?.passed,
    ).toBe(false);
  });
});

describe("batch 4 presentation randomization and metadata", () => {
  it("varies entry direction (inversions included), rotation and pictorial", async () => {
    const generator = await createApertureGenerator();
    const directions = new Set<string>();
    const rotations = new Set<number>();
    const spins = new Set<number>();
    let inversions = 0;
    let pictorialInverted = 0;
    let accepted = 0;
    for (let index = 0; index < 60; index += 1) {
      let question;
      try {
        question = generator.generate(`batch4-presentation-${index}`, ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5);
      } catch {
        continue;
      }
      accepted += 1;
      const metadata = question.metadata;
      directions.add(String(metadata.entryDirection));
      rotations.add(Number(metadata.correctPresentationRotationDegrees));
      spins.add(Number(metadata.pictorialSpin));
      if (metadata.inversion === true) inversions += 1;
      if (metadata.pictorialInverted === true) pictorialInverted += 1;
      // Inversion flag agrees with the direction sign.
      expect(metadata.inversion).toBe(String(metadata.entryDirection).startsWith("-"));
      // Decisive features stay visible at the presented pictorial.
      expect(Number(metadata.pictorialDecisiveVisibility)).toBeGreaterThanOrEqual(0.3);
      expect(validateApertureQuestion(question).passed).toBe(true);
    }
    expect(accepted).toBeGreaterThanOrEqual(55);
    expect(directions.size).toBeGreaterThanOrEqual(4);
    expect(inversions).toBeGreaterThan(0);
    expect(inversions).toBeLessThan(accepted);
    expect(rotations.size).toBeGreaterThanOrEqual(4);
    expect(spins.size).toBeGreaterThanOrEqual(3);
    expect(pictorialInverted).toBeGreaterThan(0);
  }, 120_000);
});
