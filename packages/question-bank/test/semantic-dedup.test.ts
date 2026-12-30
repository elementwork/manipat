import { describe, expect, it } from "vitest";
import {
  QuestionDuplicateDetector,
  createPatEngine,
  questionSemanticKey,
  semanticDistance,
  type AnyPatQuestion,
} from "../src/index.js";

type OfType<T extends AnyPatQuestion["type"]> = Extract<AnyPatQuestion, { type: T }>;

const clone = <T>(value: T): T => structuredClone(value);

const rotate2 = ([x, y]: readonly [number, number], degrees: number): [number, number] => {
  const radians = (degrees * Math.PI) / 180;
  return [x * Math.cos(radians) - y * Math.sin(radians),
    x * Math.sin(radians) + y * Math.cos(radians)];
};

describe("semantic duplicate detection (batch 6, audit §6.8)", () => {
  it("angle: rotation/scale presentation is exact, 0.01° jitter is near, 1° is new", async () => {
    const engine = await createPatEngine();
    const original = await engine.generate({ type: "angle", seed: "dedup:angle", difficulty: 4 });
    if (original.type !== "angle") throw new Error("expected angle");
    const detector = new QuestionDuplicateDetector([original]);

    const presented = clone(original);
    presented.prompt = {
      ...presented.prompt,
      items: presented.prompt.items.map((item) => ({
        ...item,
        vertex: [item.vertex[0] + 5, item.vertex[1] - 3] as const,
        rotationDegrees: item.rotationDegrees + 37,
        rayLengths: [item.rayLengths[0] * 2.7, item.rayLengths[1] * 2.7] as const,
      })),
    };
    expect(detector.check(presented).status).toBe("exact");
    expect(questionSemanticKey(presented)).toBe(questionSemanticKey(original));

    const jittered = clone(original);
    jittered.prompt = {
      ...jittered.prompt,
      items: jittered.prompt.items.map((item, index) =>
        index === 0 ? { ...item, angleDegrees: item.angleDegrees + 0.01 } : item),
    };
    const near = detector.check(jittered);
    expect(near.status).toBe("near");
    expect(near.distance).toBeCloseTo(0.01, 6);
    expect(detector.accept(jittered)).toBe(false);

    const different = clone(original);
    different.prompt = {
      ...different.prompt,
      items: different.prompt.items.map((item) =>
        ({ ...item, angleDegrees: item.angleDegrees + 1 })),
    };
    expect(detector.check(different).status).toBe("new");
    expect(detector.accept(different)).toBe(true);
  });

  it("cube: rotation+translation is exact, mirror/one-cube change is near, other target is new", async () => {
    const engine = await createPatEngine();
    const original = await engine.generate({ type: "cube-counting", seed: "dedup:cube", difficulty: 4 });
    if (original.type !== "cube-counting") throw new Error("expected cube-counting");
    const detector = new QuestionDuplicateDetector([original]);
    const cubes = original.prompt.figure.cubes;

    const rotated = clone(original);
    rotated.prompt = {
      ...rotated.prompt,
      figure: {
        ...rotated.prompt.figure,
        // Proper rotation (x,y,z) -> (z,x,y), then translation. floatingCount
        // would be recomputed under gravity in a real regeneration; the
        // semantic key deliberately ignores it.
        cubes: cubes.map(({ x, y, z }) => ({ x: z + 10, y: x + 3, z: y + 1 })),
      },
    };
    expect(detector.check(rotated).status).toBe("exact");

    const mirrored = clone(original);
    mirrored.prompt = {
      ...mirrored.prompt,
      figure: {
        ...mirrored.prompt.figure,
        cubes: cubes.map(({ x, y, z }) => ({ x: -x + 10, y, z })),
      },
    };
    // Mirror is not semantically identical (different key) but is a
    // near-duplicate for bank purposes.
    expect(questionSemanticKey(mirrored)).not.toBe(questionSemanticKey(original));
    expect(detector.check(mirrored).status).toBe("near");

    const oneMore = clone(original);
    const occupied = new Set(cubes.map(({ x, y, z }) => `${x},${y},${z}`));
    const extra = { x: 0, y: 0, z: Math.max(...cubes.map(({ z }) => z)) + 1 };
    expect(occupied.has(`${extra.x},${extra.y},${extra.z}`)).toBe(false);
    oneMore.prompt = {
      ...oneMore.prompt,
      figure: { ...oneMore.prompt.figure, cubes: [...cubes, extra] },
    };
    const near = detector.check(oneMore);
    expect(near.status).toBe("near");
    expect(near.distance).toBe(1);

    // Same figure, different painted-face target: a deliberately grouped,
    // different question — must not be deduplicated.
    const otherTarget = clone(original);
    otherTarget.prompt = {
      ...otherTarget.prompt,
      targetPaintedFaces: (original.prompt.targetPaintedFaces === 5
        ? 4
        : original.prompt.targetPaintedFaces + 1) as OfType<"cube-counting">["prompt"]["targetPaintedFaces"],
    };
    expect(detector.check(otherTarget).status).toBe("new");
    expect(detector.accept(otherTarget)).toBe(true);
  });

  it("aperture: scaled/rotated/mirrored silhouette is exact, vertex jitter is near", async () => {
    const engine = await createPatEngine();
    const original = await engine.generate({ type: "aperture", seed: "dedup:aperture", difficulty: 3 });
    if (original.type !== "aperture") throw new Error("expected aperture");
    const detector = new QuestionDuplicateDetector([original]);
    const correct = original.choices[original.correctChoiceIndex]!;

    const transformSilhouette = (
      transform: (point: readonly [number, number]) => [number, number],
    ): OfType<"aperture"> => {
      const copy = clone(original);
      const polygons = correct.silhouette.polygons.map((polygon) => polygon.map(transform));
      const points = polygons.flat();
      copy.choices = copy.choices.map((choice, index) => index === copy.correctChoiceIndex
        ? {
          ...choice,
          silhouette: {
            polygons,
            bounds: {
              min: [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y))] as const,
              max: [Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))] as const,
            },
          },
        }
        : choice);
      return copy;
    };

    const scaledRotated = transformSilhouette((point) => {
      const [x, y] = rotate2(point, 37);
      return [x * 2.7 + 11, y * 2.7 - 4];
    });
    expect(detector.check(scaledRotated).status).toBe("exact");

    // Mirror equivalence is the user decision: a mirrored opening is correct.
    const mirrored = transformSilhouette(([x, y]) => [-x * 1.9 + 3, y * 1.9]);
    expect(detector.check(mirrored).status).toBe("exact");

    // Pure translation is presentation: exact, not merely near.
    const jittered = transformSilhouette(([x, y]) => [x + 0.001, y]);
    expect(detector.check(jittered).status).toBe("exact");

    const vertexJitter = clone(original);
    vertexJitter.choices = vertexJitter.choices.map((choice, index) => {
      if (index !== vertexJitter.correctChoiceIndex) return choice;
      const polygons = choice.silhouette.polygons.map((polygon, polygonIndex) =>
        polygon.map((point, pointIndex): [number, number] =>
          polygonIndex === 0 && pointIndex === 0
            ? [point[0] + 0.01, point[1] + 0.01]
            : [point[0], point[1]]));
      return { ...choice, silhouette: { ...choice.silhouette, polygons } };
    });
    expect(detector.check(vertexJitter).status).toBe("near");
  }, 60_000);

  it("form: different net layout / relabeling is exact, vertex jitter near, pattern change new", async () => {
    const engine = await createPatEngine();
    const original = await engine.generate({ type: "form-development", seed: "dedup:form", difficulty: 4 });
    if (original.type !== "form-development") throw new Error("expected form-development");
    const detector = new QuestionDuplicateDetector([original]);

    // Same solid, net faces shuffled and translated (different layout),
    // polyhedron faces shuffled and vertices relabeled.
    const relaid = clone(original);
    const permutation = relaid.prompt.polyhedron.vertices.map((_, index) =>
      (index * 5 + 3) % relaid.prompt.polyhedron.vertices.length);
    // Fall back to reversal if the stride is not a permutation for this size.
    const order = new Set(permutation).size === permutation.length
      ? permutation
      : relaid.prompt.polyhedron.vertices.map((_, index) =>
        relaid.prompt.polyhedron.vertices.length - 1 - index);
    const inverse = order.map((_, newIndex) => order.indexOf(newIndex));
    relaid.prompt = {
      ...relaid.prompt,
      polyhedron: {
        ...relaid.prompt.polyhedron,
        vertices: order.map((oldIndex) => relaid.prompt.polyhedron.vertices[oldIndex]!),
        faces: [...relaid.prompt.polyhedron.faces].reverse().map((face) => ({
          ...face,
          vertexIds: face.vertexIds.map((id) => inverse[id]!),
        })),
      },
      net: {
        ...relaid.prompt.net,
        faces: [...relaid.prompt.net.faces].reverse().map((face) => ({
          ...face,
          polygon: face.polygon.map(([x, y]): [number, number] => [x + 7, y - 2]),
        })),
        connections: [...relaid.prompt.net.connections].reverse(),
      },
    };
    expect(detector.check(relaid).status).toBe("exact");
    expect(questionSemanticKey(relaid)).toBe(questionSemanticKey(original));

    // Uniform scale + rotation of the solid is the same question.
    const scaled = clone(original);
    scaled.prompt = {
      ...scaled.prompt,
      polyhedron: {
        ...scaled.prompt.polyhedron,
        vertices: scaled.prompt.polyhedron.vertices.map(([x, y, z]): [number, number, number] =>
          [(-y + 2) * 2.7, (x - 1) * 2.7, z * 2.7]),
      },
    };
    expect(detector.check(scaled).status).toBe("exact");

    const jittered = clone(original);
    jittered.prompt = {
      ...jittered.prompt,
      polyhedron: {
        ...jittered.prompt.polyhedron,
        vertices: jittered.prompt.polyhedron.vertices.map((vertex, index) =>
          index === 0
            ? [vertex[0] + 0.001, vertex[1], vertex[2]] as const
            : vertex),
      },
    };
    expect(detector.check(jittered).status).toBe("near");

    // Mirror: near for bank purposes; a chiral solid also gets a different
    // canonical key (an achiral solid's mirror is rotation-equivalent and
    // legitimately exact, so search seeds for a chiral case).
    let chiralChecked = false;
    for (let index = 0; index < 12 && !chiralChecked; index += 1) {
      const candidate = index === 0
        ? original
        : await engine.generate({
          type: "form-development",
          seed: `dedup:form:mirror:${index}`,
          difficulty: 5,
        });
      if (candidate.type !== "form-development") throw new Error("expected form-development");
      const mirrored = clone(candidate);
      mirrored.prompt = {
        ...mirrored.prompt,
        polyhedron: {
          ...mirrored.prompt.polyhedron,
          vertices: mirrored.prompt.polyhedron.vertices.map(([x, y, z]): [number, number, number] =>
            [-x, y, z]),
        },
      };
      const mirrorDetector = new QuestionDuplicateDetector([candidate]);
      expect(mirrorDetector.check(mirrored).status).not.toBe("new");
      if (questionSemanticKey(mirrored) !== questionSemanticKey(candidate)) {
        expect(mirrorDetector.check(mirrored).status).toBe("near");
        chiralChecked = true;
      }
    }
    expect(chiralChecked).toBe(true);

    // Changing a face pattern is a semantic change, not a near-duplicate.
    const patterned = clone(original);
    const faceIndex = patterned.prompt.polyhedron.faces.findIndex(
      (face) => face.pattern !== undefined,
    );
    if (faceIndex >= 0) {
      patterned.prompt = {
        ...patterned.prompt,
        polyhedron: {
          ...patterned.prompt.polyhedron,
          faces: patterned.prompt.polyhedron.faces.map((face, index) => index === faceIndex
            ? { ...face, pattern: { kind: "dot" as const, anchorVertex: 0 } }
            : face),
        },
      };
      // Only meaningful if the original pattern was not already that dot.
      const originalPattern = original.prompt.polyhedron.faces[faceIndex]?.pattern;
      if (originalPattern?.kind !== "dot" || originalPattern.anchorVertex !== 0) {
        expect(detector.check(patterned).status).toBe("new");
      }
    }
  }, 60_000);

  it("paper: dihedral presentation is exact, punch jitter near, moved hole new", async () => {
    const engine = await createPatEngine();
    const original = await engine.generate({ type: "paper-folding", seed: "dedup:paper", difficulty: 4 });
    if (original.type !== "paper-folding") throw new Error("expected paper-folding");
    const detector = new QuestionDuplicateDetector([original]);

    // Rotate the whole sheet 90°: (x, y) -> (4 - y, x).
    const rotated = clone(original);
    const rotatePoint = ([x, y]: readonly [number, number]): [number, number] => [4 - y, x];
    rotated.prompt = {
      ...rotated.prompt,
      folds: rotated.prompt.folds.map((fold) => ({
        ...fold,
        line: {
          point: rotatePoint(fold.line.point),
          unitDirection: rotate2(fold.line.unitDirection, 90),
        },
      })),
      punches: rotated.prompt.punches.map(rotatePoint),
    };
    rotated.choices = rotated.choices.map((choice, index) =>
      index === rotated.correctChoiceIndex
        ? { ...choice, holes: choice.holes.map(rotatePoint) }
        : choice);
    expect(detector.check(rotated).status).toBe("exact");

    const jittered = clone(original);
    jittered.prompt = {
      ...jittered.prompt,
      punches: jittered.prompt.punches.map(([x, y], index): [number, number] =>
        index === 0 ? [x + 0.001, y] : [x, y]),
    };
    jittered.choices = jittered.choices.map((choice, index) =>
      index === jittered.correctChoiceIndex
        ? {
          ...choice,
          holes: choice.holes.map(([x, y], holeIndex): [number, number] =>
            holeIndex === 0 ? [x + 0.001, y] : [x, y]),
        }
        : choice);
    expect(detector.check(jittered).status).toBe("near");

    const moved = clone(original);
    moved.choices = moved.choices.map((choice, index) =>
      index === moved.correctChoiceIndex
        ? {
          ...choice,
          holes: choice.holes.map(([x, y], holeIndex): [number, number] =>
            holeIndex === 0 ? [x + 0.5, y] : [x, y]),
        }
        : choice);
    expect(detector.check(moved).status).toBe("new");
  });

  it("tfe: scaled/translated views are exact, endpoint jitter near, moved line new", async () => {
    const engine = await createPatEngine();
    const original = await engine.generate({ type: "view-recognition", seed: "dedup:tfe", difficulty: 3 });
    if (original.type !== "view-recognition") throw new Error("expected view-recognition");
    const detector = new QuestionDuplicateDetector([original]);

    const transformView = <V extends OfType<"view-recognition">["prompt"]["givenViews"][number]["view"]>(
      view: V,
      transform: (point: readonly [number, number]) => [number, number],
    ): V => ({
      ...view,
      visible: view.visible.map(({ a, b }) => ({ a: transform(a), b: transform(b) })),
      hidden: view.hidden.map(({ a, b }) => ({ a: transform(a), b: transform(b) })),
      bounds: { min: transform(view.bounds.min), max: transform(view.bounds.max) },
    });
    const withTransformedViews = (
      transform: (point: readonly [number, number]) => [number, number],
    ): OfType<"view-recognition"> => {
      const copy = clone(original);
      copy.prompt = {
        ...copy.prompt,
        givenViews: copy.prompt.givenViews.map((diagram) =>
          ({ ...diagram, view: transformView(diagram.view, transform) })),
      };
      copy.choices = copy.choices.map((choice, index) =>
        index === copy.correctChoiceIndex
          ? { ...choice, view: transformView(choice.view, transform) }
          : choice);
      return copy;
    };

    const scaled = withTransformedViews(([x, y]) => [x * 2.7 + 5, y * 2.7 - 3]);
    expect(detector.check(scaled).status).toBe("exact");

    const jittered = withTransformedViews(([x, y]) => [x + 0.001, y]);
    // Pure translation is presentation: exact, not merely near.
    expect(detector.check(jittered).status).toBe("exact");

    const endpointJitter = clone(original);
    endpointJitter.prompt = {
      ...endpointJitter.prompt,
      givenViews: endpointJitter.prompt.givenViews.map((diagram, diagramIndex) => ({
        ...diagram,
        view: {
          ...diagram.view,
          visible: diagram.view.visible.map((segment, segmentIndex) =>
            diagramIndex === 0 && segmentIndex === 0
              ? { ...segment, a: [segment.a[0] + 0.01, segment.a[1]] as const }
              : segment),
        },
      })),
    };
    expect(detector.check(endpointJitter).status).toBe("near");

    const moved = clone(original);
    moved.prompt = {
      ...moved.prompt,
      givenViews: moved.prompt.givenViews.map((diagram, diagramIndex) => ({
        ...diagram,
        view: {
          ...diagram.view,
          visible: diagram.view.visible.map((segment, segmentIndex) =>
            diagramIndex === 0 && segmentIndex === 0
              ? { ...segment, a: [segment.a[0] + (diagram.view.bounds.max[0] - diagram.view.bounds.min[0]) * 0.2, segment.a[1]] as const }
              : segment),
        },
      })),
    };
    expect(detector.check(moved).status).toBe("new");

    // A different missing view is a different question.
    const otherMissing = clone(original);
    otherMissing.prompt = {
      ...otherMissing.prompt,
      missingView: original.prompt.missingView === "front" ? "top" : "front",
    };
    expect(detector.check(otherMissing).status).toBe("new");
  }, 60_000);

  it("detector: cross-batch existing, detailed stats, legacy boolean, check is non-mutating", async () => {
    const engine = await createPatEngine();
    const first = await engine.generate({ type: "angle", seed: "dedup:cross-1", difficulty: 3 });
    const second = await engine.generate({ type: "angle", seed: "dedup:cross-2", difficulty: 3 });
    const detector = new QuestionDuplicateDetector([first]);
    expect(detector.size).toBe(1);
    expect(detector.check(first).status).toBe("exact");
    expect(detector.size).toBe(1); // check does not index
    expect(detector.accept(first)).toBe(false);
    expect(detector.acceptDetailed(second).status).toBe("new");
    expect(detector.size).toBe(2);
    expect(detector.stats).toEqual({ accepted: 1, exactRejected: 1, nearRejected: 0 });

    // rejectNearDuplicates: false restores legacy exact-only acceptance.
    const legacy = new QuestionDuplicateDetector([first], { rejectNearDuplicates: false });
    if (first.type !== "angle") throw new Error("expected angle");
    const jittered = clone(first);
    jittered.prompt = {
      ...jittered.prompt,
      items: jittered.prompt.items.map((item, index) =>
        index === 0 ? { ...item, angleDegrees: item.angleDegrees + 0.01 } : item),
    };
    expect(legacy.check(jittered).status).toBe("near");
    expect(legacy.accept(jittered)).toBe(true);
    expect(legacy.accept(first)).toBe(false);
  });

  it("does not flag independently generated questions as duplicates (sampled)", async () => {
    const engine = await createPatEngine();
    const detector = new QuestionDuplicateDetector();
    const types = [
      "angle", "paper-folding", "cube-counting", "form-development",
      "aperture", "view-recognition",
    ] as const;
    for (const type of types) {
      for (let index = 0; index < 6; index += 1) {
        const question = await engine.generate({
          type,
          seed: `dedup:sample:${type}:${index}`,
          difficulty: ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5,
        });
        const result = detector.acceptDetailed(question);
        expect(result.status, `${type} #${index} distance=${result.distance}`).toBe("new");
      }
    }
    expect(detector.size).toBe(36);
  }, 120_000);

  it("semanticDistance is infinite across types and zero for identical questions", async () => {
    const engine = await createPatEngine();
    const angle = await engine.generate({ type: "angle", seed: "dedup:dist", difficulty: 3 });
    const paper = await engine.generate({ type: "paper-folding", seed: "dedup:dist", difficulty: 3 });
    expect(semanticDistance(angle, paper)).toBe(Number.POSITIVE_INFINITY);
    expect(semanticDistance(angle, angle)).toBe(0);
  });

  it("buckets keep large-batch checks fast (no O(n^2) distance comparisons)", () => {
    const syntheticAngle = (index: number): AnyPatQuestion => {
      // Deterministic spread of angle sets, pairwise far apart.
      const base = 15 + (index % 97) * 0.83;
      const items = [0, 1, 2, 3].map((k) => ({
        id: k + 1,
        vertex: [k * 10, 0] as const,
        rayA: [k * 10 + 1, 0] as const,
        rayB: [k * 10, 1] as const,
        angleDegrees: base + k * (7 + (index % 13)) + Math.floor(index / 97) * 0.37,
        rotationDegrees: 0,
        rayLengths: [1, 1] as const,
      }));
      return {
        id: `synthetic-angle-${index}`,
        type: "angle",
        prompt: { items, svg: "" },
      } as unknown as AnyPatQuestion;
    };
    const detector = new QuestionDuplicateDetector();
    const started = performance.now();
    let maxCandidates = 0;
    for (let index = 0; index < 3000; index += 1) {
      const result = detector.acceptDetailed(syntheticAngle(index));
      maxCandidates = Math.max(maxCandidates, result.candidatesCompared);
    }
    for (let index = 3000; index < 6000; index += 1) {
      const result = detector.check(syntheticAngle(index));
      maxCandidates = Math.max(maxCandidates, result.candidatesCompared);
    }
    const elapsedMs = performance.now() - started;
    expect(detector.size).toBeGreaterThan(2500);
    // Bucket candidates stay tiny compared with the 3000 indexed questions.
    expect(maxCandidates).toBeLessThan(100);
    expect(elapsedMs).toBeLessThan(5000);
  });
});
