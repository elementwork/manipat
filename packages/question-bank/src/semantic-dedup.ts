import type { Vec2, Vec3 } from "@manipat/core";
import type { AnyPatQuestion } from "./types.js";

/**
 * Semantic duplicate detection (batch 6, audit §6.8).
 *
 * The legacy fingerprint (`questionContentFingerprint`) only catches
 * byte-identical content: a parameter changed by 0.001, a uniform scale, a
 * rotated/mirrored presentation, or the same solid with a different net
 * layout all counted as new questions, and each batch started from an empty
 * detector. This module extracts a *semantic profile* per question:
 *
 * - a canonical key that is invariant under the presentation transforms that
 *   do not change what the examinee is asked (per type, see below), and
 * - a type-specific semantic distance used for near-duplicate detection.
 *
 * Canonical forms / distances per type:
 *
 * - angle: the sorted multiset of `angleDegrees`. Vertex position, ray
 *   rotation and ray lengths are presentation and are ignored. Distance =
 *   max |Δ| between sorted angle lists, in degrees.
 * - cube-counting: the voxel set canonicalized over the 24 proper rotations
 *   plus translation, together with `targetPaintedFaces` (the same figure
 *   asked for a different painted-face count is a different question — batch
 *   generation deliberately groups those). `floatingCount` is deliberately
 *   NOT part of the key: it is derived from the presented orientation
 *   (gravity), so a rotated copy of the same structure would recompute it;
 *   the structure + target is the question identity. Mirror images are not
 *   equivalent (only proper rotations). Distance = minimum voxel symmetric
 *   difference over all rotations/translations (an integer cube count).
 * - aperture: the correct choice's silhouette, canonicalized over
 *   translation, uniform scale, arbitrary rotation and mirror (mirror
 *   equivalence is the 2026-12-30 user decision: a mirrored opening is a
 *   correct opening). Template/pictorial identity is ignored — the same
 *   opening shape is the same question. Distance = Hausdorff distance
 *   between normalized vertex sets (RMS radius = 1) under the best
 *   rotation/mirror alignment; different polygon (component/hole) counts
 *   are incomparable (distance ∞).
 * - form-development: the prompt solid + face patterns, independent of the
 *   net layout (net faces/connections are ignored entirely). Canonical form
 *   is the minimum, over all right-handed frames anchored on ordered vertex
 *   pairs, of the centered/scale-normalized vertex set plus face cycles with
 *   pattern anchors — invariant under rotation/translation/uniform scale
 *   and vertex/face relabeling, but NOT under mirror (chirality matters:
 *   a mirrored solid is a different, wrong solid). Distance = max relative
 *   deviation of sorted pairwise vertex distances, gated to ∞ when the
 *   pattern assignment (per-face pattern + pattern adjacency) differs.
 *   A mirror image has distance 0 (near-duplicate: too similar for one
 *   bank) but a different canonical key (not semantically identical).
 * - paper-folding: fold sequence (line canonicalized: direction sign,
 *   sliding point, extent re-based), punch set and final hole set, all
 *   normalized by sheet size and canonicalized over the 8 dihedral
 *   transforms of the square sheet. Distance = max deviation of matched
 *   holes/punches/fold lines in sheet-normalized units; different fold
 *   kinds/counts or hole counts are incomparable.
 * - view-recognition (TFE): the two given views plus the correct missing
 *   view, each view's visible/hidden segment sets normalized by translation
 *   and uniform scale. Rotation/mirror are NOT equivalences (front/top/end
 *   frames are fixed; a mirrored view is a different drawing), and a
 *   different `missingView` is a different question. Distance = max matched
 *   segment-endpoint deviation in view-normalized units.
 *
 * Near-duplicate thresholds (exported below) are set far below the smallest
 * semantic step the generators produce (angle gaps ≥ 1°, paper holes on a
 * 0.5 grid, TFE/aperture feature steps of whole percent) and far above
 * parameter jitter of order 0.001, so jitter is caught and genuinely
 * different questions are not.
 *
 * Complexity: exact lookup is a hash map. Near lookup buckets profiles by
 * discrete invariants plus a few continuous invariants quantized into cells;
 * a query probes the neighboring cells (±1 per dimension, at most 3^4 = 81
 * map lookups) and computes distances only against bucket candidates.
 * Insert + check is therefore O(1) map work plus O(candidates) distance
 * work, not O(n) per query / O(n²) per batch, as long as buckets stay
 * small — which the discrete invariants (counts, topology, target, missing
 * view, fold kinds) ensure in practice. `candidatesCompared` in the check
 * result exposes the actual candidate count for monitoring.
 */

/** Near-duplicate thresholds, in the per-type distance units documented above. */
export const NEAR_DUPLICATE_THRESHOLDS = {
  /** Max sorted-angle deviation, degrees. Catches ≤0.01° jitter; generator gaps are ≥1°. */
  angleDegrees: 0.05,
  /** Hausdorff distance between RMS-normalized silhouette vertex sets. */
  apertureRelative: 0.01,
  /** Voxel symmetric difference, in cubes (one cube added/removed, or one moved = 2). */
  cubeSymmetricDifference: 2,
  /** Max relative deviation of sorted pairwise vertex distances (RMS radius = 1). */
  formRelative: 0.005,
  /** Max hole/punch/fold deviation in sheet-normalized units (sheet = 1). */
  paperRelative: 0.01,
  /** Max segment-endpoint deviation in view-normalized units (view extent = 1). */
  tfeRelative: 0.005,
} as const;

export type NearDuplicateThresholds = typeof NEAR_DUPLICATE_THRESHOLDS;

export type DuplicateStatus = "exact" | "near" | "new";

export interface DuplicateCheckResult {
  readonly status: DuplicateStatus;
  /** Canonical semantic key of the checked question. */
  readonly semanticKey: string;
  /** Semantic distance to the closest indexed question (0 for exact, ∞ if none comparable). */
  readonly distance: number;
  /** Id of the closest indexed question, when one was compared. */
  readonly matchedQuestionId?: string;
  /** How many indexed profiles the bucket lookup actually compared against. */
  readonly candidatesCompared: number;
}

export interface SemanticProfile {
  readonly type: AnyPatQuestion["type"];
  /** Presentation-invariant canonical key; equal keys = semantically identical. */
  readonly canonicalKey: string;
  /** Discrete invariants that near-duplicates must share (bucket partition). */
  readonly discreteKey: string;
  /** Continuous invariants quantized into bucket cells (near-duplicates are close in each). */
  readonly bucketDims: readonly number[];
  readonly bucketWidths: readonly number[];
  /** Distance at or below which another profile of this type is a near-duplicate. */
  readonly threshold: number;
  /** Type-specific semantic distance; ∞ when the two are not comparable. */
  distanceTo(other: SemanticProfile): number;
  /** Internal feature payload, interpreted only by the same type's distance. */
  readonly features: unknown;
}

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

const quantize = (value: number, step: number): number => Math.round(value / step);

const quantizedKey = (values: readonly number[], step: number): string =>
  values.map((value) => quantize(value, step)).join(",");

const sortedNumbers = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

/** Greedy nearest matching; returns the largest matched pair distance. */
const greedyMatchMaxDistance = (
  a: readonly (readonly number[])[],
  b: readonly (readonly number[])[],
  pairDistance: (x: readonly number[], y: readonly number[]) => number,
): number => {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  const pairs: Array<{ i: number; j: number; d: number }> = [];
  a.forEach((x, i) => b.forEach((y, j) => pairs.push({ i, j, d: pairDistance(x, y) })));
  pairs.sort((p, q) => p.d - q.d);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  let worst = 0;
  for (const pair of pairs) {
    if (usedA.has(pair.i) || usedB.has(pair.j)) continue;
    usedA.add(pair.i);
    usedB.add(pair.j);
    worst = Math.max(worst, pair.d);
    if (usedA.size === a.length) break;
  }
  return worst;
};

const pointDistance2 = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));

const hausdorff = (a: readonly Vec2[], b: readonly Vec2[], cap: number): number => {
  let worst = 0;
  for (const points of [a, b] as const) {
    const others = points === a ? b : a;
    for (const point of points) {
      let nearest = Number.POSITIVE_INFINITY;
      for (const other of others) nearest = Math.min(nearest, pointDistance2(point, other));
      worst = Math.max(worst, nearest);
      if (worst > cap) return worst;
    }
  }
  return worst;
};

// ---------------------------------------------------------------------------
// Angle
// ---------------------------------------------------------------------------

const angleProfile = (question: Extract<AnyPatQuestion, { type: "angle" }>): SemanticProfile => {
  const angles = sortedNumbers(question.prompt.items.map(({ angleDegrees }) => angleDegrees));
  return {
    type: "angle",
    canonicalKey: `angle|${quantizedKey(angles, 1e-4)}`,
    discreteKey: `angle|n=${angles.length}`,
    bucketDims: angles,
    bucketWidths: angles.map(() => 1),
    threshold: NEAR_DUPLICATE_THRESHOLDS.angleDegrees,
    features: angles,
    distanceTo(other) {
      const theirs = other.features as number[];
      if (theirs.length !== angles.length) return Number.POSITIVE_INFINITY;
      return Math.max(...angles.map((angle, index) => Math.abs(angle - (theirs[index] ?? 0))));
    },
  };
};

// ---------------------------------------------------------------------------
// Cube counting: 24 proper rotations + translation
// ---------------------------------------------------------------------------

type Cube = readonly [number, number, number];

/** All signed permutation matrices with determinant +1, as axis/sign rows. */
const signedPermutations = (
  determinant: 1 | -1,
): ReadonlyArray<ReadonlyArray<readonly [number, number]>> => {
  const permutations: ReadonlyArray<readonly [number, number, number]> = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  // Sign of the permutation: (-1)^(inversion count).
  const permutationSign = (p: readonly [number, number, number]): number =>
    (p[0] < p[1] ? 1 : -1) * (p[0] < p[2] ? 1 : -1) * (p[1] < p[2] ? 1 : -1);
  const rotations: Array<ReadonlyArray<readonly [number, number]>> = [];
  for (const permutation of permutations) {
    for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
      if (permutationSign(permutation) * sx * sy * sz !== determinant) continue;
      const signs = [sx, sy, sz];
      rotations.push(permutation.map((axis, row) => [axis, signs[row] ?? 1] as const));
    }
  }
  return rotations;
};

/** Proper rotations: the exact-equivalence group for voxel structures. */
const ROTATIONS_24 = signedPermutations(1);
/**
 * All 48 signed permutations. Used only for the near-duplicate distance:
 * a mirrored structure is not semantically identical (chirality is real),
 * but it is too similar to appear twice in one bank, so it counts as near.
 */
const SYMMETRIES_48 = [...ROTATIONS_24, ...signedPermutations(-1)];

const rotateCube = (cube: Cube, rotation: ReadonlyArray<readonly [number, number]>): Cube =>
  rotation.map(([axis, sign]) => sign * (cube[axis] ?? 0)) as unknown as Cube;

const cubeKeyOf = (cube: Cube): string => cube.join(",");

const canonicalCubeForm = (cubes: readonly Cube[]): string => {
  let best: string | undefined;
  for (const rotation of ROTATIONS_24) {
    const rotated = cubes.map((cube) => rotateCube(cube, rotation));
    const min = [0, 1, 2].map((axis) => Math.min(...rotated.map((cube) => cube[axis] ?? 0)));
    const normalized = rotated
      .map((cube) => cube.map((value, axis) => value - (min[axis] ?? 0)).join(","))
      .sort()
      .join(";");
    if (best === undefined || normalized < best) best = normalized;
  }
  return best ?? "";
};

/** Minimum symmetric difference over all 48 symmetries and translations. */
const cubeSymmetricDifference = (a: readonly Cube[], b: readonly Cube[]): number => {
  let best = Number.POSITIVE_INFINITY;
  for (const rotation of SYMMETRIES_48) {
    const rotated = b.map((cube) => rotateCube(cube, rotation));
    // For each translation, matches = pairs (x in a, y in rotated) with
    // x - y = translation; count them all with a difference histogram.
    const matchesByTranslation = new Map<string, number>();
    let maxMatches = 0;
    for (const x of a) {
      for (const y of rotated) {
        const key = `${x[0] - y[0]},${x[1] - y[1]},${x[2] - y[2]}`;
        const count = (matchesByTranslation.get(key) ?? 0) + 1;
        matchesByTranslation.set(key, count);
        if (count > maxMatches) maxMatches = count;
      }
    }
    best = Math.min(best, a.length + b.length - 2 * maxMatches);
    if (best === 0) break;
  }
  return best;
};

const cubeProfile = (
  question: Extract<AnyPatQuestion, { type: "cube-counting" }>,
): SemanticProfile => {
  const cubes: Cube[] = question.prompt.figure.cubes.map(({ x, y, z }) => [x, y, z]);
  const target = question.prompt.targetPaintedFaces;
  const cubeSet = new Set(cubes.map(cubeKeyOf));
  let adjacencyPairs = 0;
  for (const [x, y, z] of cubes) {
    for (const neighbor of [[x + 1, y, z], [x, y + 1, z], [x, y, z + 1]] as const) {
      if (cubeSet.has(cubeKeyOf(neighbor))) adjacencyPairs += 1;
    }
  }
  const extents = sortedNumbers([0, 1, 2].map((axis) =>
    Math.max(...cubes.map((cube) => cube[axis] ?? 0))
    - Math.min(...cubes.map((cube) => cube[axis] ?? 0)) + 1));
  return {
    type: "cube-counting",
    canonicalKey: `cube|target=${target}|${canonicalCubeForm(cubes)}`,
    discreteKey: `cube|target=${target}`,
    bucketDims: [cubes.length, adjacencyPairs, ...extents],
    bucketWidths: [2, 8, 2, 2, 2],
    threshold: NEAR_DUPLICATE_THRESHOLDS.cubeSymmetricDifference,
    features: { cubes, target },
    distanceTo(other) {
      const theirs = other.features as { cubes: Cube[]; target: number };
      if (theirs.target !== target) return Number.POSITIVE_INFINITY;
      return cubeSymmetricDifference(cubes, theirs.cubes);
    },
  };
};

// ---------------------------------------------------------------------------
// Aperture: silhouette under translation / scale / rotation / mirror
// ---------------------------------------------------------------------------

interface ApertureFeatures {
  readonly points: readonly Vec2[]; // centered, RMS radius 1
  readonly polygonCount: number;
  readonly areaRatio: number; // |area| / RMS^2, scale invariant
}

const cleanCollinear = (polygon: readonly Vec2[]): Vec2[] => {
  const points = [...polygon];
  let changed = true;
  while (changed && points.length > 3) {
    changed = false;
    for (let index = 0; index < points.length; index += 1) {
      const prev = points[(index - 1 + points.length) % points.length]!;
      const point = points[index]!;
      const next = points[(index + 1) % points.length]!;
      const cross = (point[0] - prev[0]) * (next[1] - point[1])
        - (point[1] - prev[1]) * (next[0] - point[0]);
      const scale = Math.hypot(point[0] - prev[0], point[1] - prev[1])
        * Math.hypot(next[0] - point[0], next[1] - point[1]);
      if (scale > 0 && Math.abs(cross) <= 1e-9 * scale) {
        points.splice(index, 1);
        changed = true;
        break;
      }
    }
  }
  return points;
};

const apertureFeatures = (
  question: Extract<AnyPatQuestion, { type: "aperture" }>,
): { features: ApertureFeatures; canonicalKey: string; bucketDims: number[] } => {
  const correct = question.choices[question.correctChoiceIndex];
  const polygons = (correct?.silhouette.polygons ?? []).map(cleanCollinear)
    .filter((polygon) => polygon.length >= 3);
  // Area-weighted centroid (signed areas: holes subtract) and RMS radius.
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  let perimeter = 0;
  for (const polygon of polygons) {
    polygon.forEach((point, index) => {
      const next = polygon[(index + 1) % polygon.length]!;
      const cross = point[0] * next[1] - next[0] * point[1];
      area2 += cross;
      cx += (point[0] + next[0]) * cross;
      cy += (point[1] + next[1]) * cross;
      perimeter += Math.hypot(next[0] - point[0], next[1] - point[1]);
    });
  }
  const centroid: Vec2 = Math.abs(area2) > 1e-12
    ? [cx / (3 * area2), cy / (3 * area2)]
    : [0, 0];
  const centered = polygons.map((polygon) =>
    polygon.map((point): Vec2 => [point[0] - centroid[0], point[1] - centroid[1]]));
  const allPoints = centered.flat();
  const rms = Math.sqrt(
    allPoints.reduce((sum, [x, y]) => sum + x * x + y * y, 0) / Math.max(1, allPoints.length),
  ) || 1;
  const normalized = centered.map((polygon) =>
    polygon.map(([x, y]): Vec2 => [x / rms, y / rms]));
  const points = normalized.flat();
  const edges: Array<readonly [Vec2, Vec2]> = normalized.flatMap((polygon) =>
    polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]!] as const));

  // Canonical form: rotate each vertex onto the +x axis (and the mirrored
  // variant), quantize the edge set, keep the minimum. Any rotation/mirror/
  // scale/translation of the same silhouette reaches the same candidate set.
  let best: string | undefined;
  for (const mirror of [1, -1]) {
    const mirrored = points.map(([x, y]): Vec2 => [x, mirror * y]);
    const mirroredEdges = edges.map(([a, b]) =>
      [[a[0], mirror * a[1]], [b[0], mirror * b[1]]] as const);
    for (const anchor of mirrored) {
      const radius = Math.hypot(anchor[0], anchor[1]);
      if (radius < 1e-9) continue;
      const cos = anchor[0] / radius;
      const sin = -anchor[1] / radius;
      const rotate = ([x, y]: Vec2): Vec2 => [x * cos - y * sin, x * sin + y * cos];
      const key = mirroredEdges
        .map(([a, b]) => {
          const ra = rotate(a);
          const rb = rotate(b);
          const ka = `${quantize(ra[0], 1e-4)},${quantize(ra[1], 1e-4)}`;
          const kb = `${quantize(rb[0], 1e-4)},${quantize(rb[1], 1e-4)}`;
          return ka < kb ? `${ka}-${kb}` : `${kb}-${ka}`;
        })
        .sort()
        .join(";");
      if (best === undefined || key < best) best = key;
    }
  }
  const area = Math.abs(area2) / 2 / (rms * rms);
  const isoperimetric = perimeter > 0
    ? (4 * Math.PI * (Math.abs(area2) / 2)) / (perimeter * perimeter)
    : 0;
  // Eigenvalue ratio of the vertex covariance: rotation/mirror invariant.
  const meanX = points.reduce((sum, [x]) => sum + x, 0) / Math.max(1, points.length);
  const meanY = points.reduce((sum, [, y]) => sum + y, 0) / Math.max(1, points.length);
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of points) {
    sxx += (x - meanX) ** 2;
    syy += (y - meanY) ** 2;
    sxy += (x - meanX) * (y - meanY);
  }
  const trace = sxx + syy;
  const spread = Math.sqrt(Math.max(0, (sxx - syy) ** 2 / 4 + sxy * sxy));
  const eigenRatio = trace > 0 ? (trace / 2 - spread) / (trace / 2 + spread || 1) : 1;
  return {
    features: { points, polygonCount: polygons.length, areaRatio: area },
    canonicalKey: `aperture|polys=${polygons.length}|${best ?? ""}`,
    bucketDims: [points.length, isoperimetric, eigenRatio],
  };
};

const apertureDistance = (a: ApertureFeatures, b: ApertureFeatures): number => {
  if (a.polygonCount !== b.polygonCount) return Number.POSITIVE_INFINITY;
  if (Math.abs(a.areaRatio - b.areaRatio) > 0.05) return Number.POSITIVE_INFINITY;
  let best = Number.POSITIVE_INFINITY;
  for (const mirror of [1, -1]) {
    const mirrored = b.points.map(([x, y]): Vec2 => [x, mirror * y]);
    for (const anchorA of a.points) {
      const radiusA = Math.hypot(anchorA[0], anchorA[1]);
      if (radiusA < 1e-9) continue;
      for (const anchorB of mirrored) {
        const radiusB = Math.hypot(anchorB[0], anchorB[1]);
        if (radiusB < 1e-9 || Math.abs(radiusA - radiusB) > 0.02) continue;
        const angle = Math.atan2(anchorA[1], anchorA[0]) - Math.atan2(anchorB[1], anchorB[0]);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rotated = mirrored.map(([x, y]): Vec2 => [x * cos - y * sin, x * sin + y * cos]);
        best = Math.min(best, hausdorff(a.points, rotated, best));
        if (best === 0) return 0;
      }
    }
  }
  return best;
};

const apertureProfile = (
  question: Extract<AnyPatQuestion, { type: "aperture" }>,
): SemanticProfile => {
  const { features, canonicalKey, bucketDims } = apertureFeatures(question);
  return {
    type: "aperture",
    canonicalKey,
    discreteKey: `aperture|polys=${features.polygonCount}`,
    bucketDims,
    bucketWidths: [8, 0.05, 0.1],
    threshold: NEAR_DUPLICATE_THRESHOLDS.apertureRelative,
    features,
    distanceTo: (other) => apertureDistance(features, other.features as ApertureFeatures),
  };
};

// ---------------------------------------------------------------------------
// Form development: solid + patterns, net-layout independent, chirality kept
// ---------------------------------------------------------------------------

interface FormFaceDescriptor {
  readonly patternKey: string;
  readonly numeric: readonly number[]; // sorted edge lengths + anchor distances
}

interface FormFeatures {
  readonly vertexCount: number;
  readonly faceCount: number;
  readonly pairwiseDistances: readonly number[]; // sorted, RMS radius = 1
  readonly faces: readonly FormFaceDescriptor[];
  readonly adjacency: ReadonlyArray<{ key: string; sharedEdge: number }>;
}

const patternKeyOf = (
  pattern: { kind: string; label?: string } | undefined,
): string => (pattern === undefined ? "none" : `${pattern.kind}:${pattern.label ?? ""}`);

const formProfile = (
  question: Extract<AnyPatQuestion, { type: "form-development" }>,
): SemanticProfile => {
  const { polyhedron } = question.prompt;
  const rawVertices = polyhedron.vertices;
  const centroid = [0, 1, 2].map((axis) =>
    rawVertices.reduce((sum, vertex) => sum + (vertex[axis] ?? 0), 0)
    / Math.max(1, rawVertices.length));
  const centered = rawVertices.map((vertex): Vec3 => [
    vertex[0] - (centroid[0] ?? 0),
    vertex[1] - (centroid[1] ?? 0),
    vertex[2] - (centroid[2] ?? 0),
  ]);
  const rms = Math.sqrt(
    centered.reduce((sum, [x, y, z]) => sum + x * x + y * y + z * z, 0)
    / Math.max(1, centered.length),
  ) || 1;
  const vertices = centered.map(([x, y, z]): Vec3 => [x / rms, y / rms, z / rms]);
  const distance3 = (a: Vec3, b: Vec3): number =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  const pairwiseDistances: number[] = [];
  vertices.forEach((a, i) => vertices.forEach((b, j) => {
    if (j > i) pairwiseDistances.push(distance3(a, b));
  }));
  pairwiseDistances.sort((x, y) => x - y);

  const faces: FormFaceDescriptor[] = polyhedron.faces.map((face) => {
    const cycle = face.vertexIds.map((id) => vertices[id]!);
    const edgeLengths = sortedNumbers(cycle.map((point, index) =>
      distance3(point, cycle[(index + 1) % cycle.length]!)));
    // Pattern anchor described by distances to the face's own vertices:
    // representation-invariant (no dependence on stored cycle direction).
    let anchorDistances: number[] = [];
    const pattern = face.pattern;
    if (pattern?.anchorVertex !== undefined) {
      const anchor = cycle[pattern.anchorVertex];
      if (anchor !== undefined) {
        anchorDistances = sortedNumbers(cycle.map((point) => distance3(anchor, point)));
      }
    } else if (pattern?.anchorEdge !== undefined) {
      const a = cycle[pattern.anchorEdge];
      const b = cycle[(pattern.anchorEdge + 1) % cycle.length];
      if (a !== undefined && b !== undefined) {
        const midpoint: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        anchorDistances = sortedNumbers(cycle.map((point) => distance3(midpoint, point)));
      }
    }
    return {
      patternKey: `${cycle.length}|${patternKeyOf(pattern)}`,
      numeric: [...edgeLengths, ...anchorDistances],
    };
  });

  const adjacency: Array<{ key: string; sharedEdge: number }> = [];
  polyhedron.faces.forEach((faceA, i) => {
    polyhedron.faces.forEach((faceB, j) => {
      if (j <= i) return;
      const shared = faceA.vertexIds.filter((id) => faceB.vertexIds.includes(id));
      if (shared.length < 2) return;
      const sharedEdge = Math.max(...shared.flatMap((x) =>
        shared.map((y) => distance3(vertices[x]!, vertices[y]!))));
      const pair = [faces[i]!.patternKey, faces[j]!.patternKey].sort().join("~");
      adjacency.push({ key: pair, sharedEdge });
    });
  });
  adjacency.sort((x, y) => x.key.localeCompare(y.key) || x.sharedEdge - y.sharedEdge);

  // Canonical form over right-handed frames anchored on ordered vertex
  // pairs. Mirror images produce different minima (frames stay right-handed).
  const candidates: Array<{ key: string }> = [];
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const normalize = (a: Vec3): Vec3 | undefined => {
    const length = Math.hypot(a[0], a[1], a[2]);
    return length < 1e-12 ? undefined : [a[0] / length, a[1] / length, a[2] / length];
  };
  vertices.forEach((anchorA, i) => {
    const e1 = normalize(anchorA);
    if (e1 === undefined) return;
    vertices.forEach((anchorB, j) => {
      if (j === i) return;
      const projected: Vec3 = [
        anchorB[0] - dot(anchorB, e1) * e1[0],
        anchorB[1] - dot(anchorB, e1) * e1[1],
        anchorB[2] - dot(anchorB, e1) * e1[2],
      ];
      const e2 = normalize(projected);
      if (e2 === undefined) return;
      const e3 = cross(e1, e2);
      const frame = (point: Vec3): Vec3 => [dot(point, e1), dot(point, e2), dot(point, e3)];
      const framed = vertices.map(frame);
      const vertexKey = framed
        .map((point) => quantizedKey(point, 1e-4))
        .sort()
        .join(";");
      const faceKey = polyhedron.faces.map((face) => {
        const cycle = face.vertexIds.map((id) => quantizedKey(framed[id]!, 1e-4));
        const rotations = cycle.map((_, start) =>
          [...cycle.slice(start), ...cycle.slice(0, start)].join(">"));
        const reversed = [...cycle].reverse();
        const reversedRotations = reversed.map((_, start) =>
          [...reversed.slice(start), ...reversed.slice(0, start)].join(">"));
        const cycleKey = [...rotations, ...reversedRotations].sort()[0] ?? "";
        const pattern = face.pattern;
        let anchorKey = "";
        if (pattern?.anchorVertex !== undefined) {
          const anchorId = face.vertexIds[pattern.anchorVertex];
          if (anchorId !== undefined) anchorKey = `@${quantizedKey(framed[anchorId]!, 1e-4)}`;
        } else if (pattern?.anchorEdge !== undefined) {
          const a = face.vertexIds[pattern.anchorEdge];
          const b = face.vertexIds[(pattern.anchorEdge + 1) % face.vertexIds.length];
          if (a !== undefined && b !== undefined) {
            anchorKey = `@${[quantizedKey(framed[a]!, 1e-4), quantizedKey(framed[b]!, 1e-4)].sort().join("~")}`;
          }
        }
        return `${patternKeyOf(pattern)}${anchorKey}|${cycleKey}`;
      }).sort().join(";");
      candidates.push({ key: `${vertexKey}#${faceKey}` });
    });
  });
  candidates.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));

  // Bucket invariants: |volume| and surface area at RMS radius 1.
  let volume6 = 0;
  let area = 0;
  for (const face of polyhedron.faces) {
    const cycle = face.vertexIds.map((id) => vertices[id]!);
    for (let index = 1; index + 1 < cycle.length; index += 1) {
      const a = cycle[0]!;
      const b = cycle[index]!;
      const c = cycle[index + 1]!;
      volume6 += dot(a, cross(b, c));
      const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const normal = cross(ab, ac);
      area += Math.hypot(normal[0], normal[1], normal[2]) / 2;
    }
  }

  const features: FormFeatures = {
    vertexCount: vertices.length,
    faceCount: polyhedron.faces.length,
    pairwiseDistances,
    faces,
    adjacency,
  };
  const patternMultiset = faces.map(({ patternKey }) => patternKey).sort().join(",");
  return {
    type: "form-development",
    canonicalKey: `form|${candidates[0]?.key ?? ""}`,
    discreteKey: `form|v=${vertices.length}|f=${polyhedron.faces.length}|${patternMultiset}`,
    bucketDims: [Math.abs(volume6) / 6, area],
    bucketWidths: [0.1, 0.2],
    threshold: NEAR_DUPLICATE_THRESHOLDS.formRelative,
    features,
    distanceTo(other) {
      const theirs = other.features as FormFeatures;
      if (theirs.vertexCount !== features.vertexCount
        || theirs.faceCount !== features.faceCount) {
        return Number.POSITIVE_INFINITY;
      }
      // Pattern assignment gate: same per-face patterns (matched by geometry)
      // and same pattern adjacency, or the questions differ semantically.
      const sortFaces = (list: readonly FormFaceDescriptor[]): FormFaceDescriptor[] =>
        [...list].sort((x, y) =>
          x.patternKey.localeCompare(y.patternKey)
          || quantizedKey(x.numeric, 1e-3).localeCompare(quantizedKey(y.numeric, 1e-3)));
      const mine = sortFaces(features.faces);
      const yours = sortFaces(theirs.faces);
      let faceDeviation = 0;
      for (let index = 0; index < mine.length; index += 1) {
        const a = mine[index]!;
        const b = yours[index]!;
        if (a.patternKey !== b.patternKey || a.numeric.length !== b.numeric.length) {
          return Number.POSITIVE_INFINITY;
        }
        a.numeric.forEach((value, k) => {
          faceDeviation = Math.max(faceDeviation, Math.abs(value - (b.numeric[k] ?? 0)));
        });
      }
      if (features.adjacency.length !== theirs.adjacency.length) {
        return Number.POSITIVE_INFINITY;
      }
      for (let index = 0; index < features.adjacency.length; index += 1) {
        const a = features.adjacency[index]!;
        const b = theirs.adjacency[index]!;
        if (a.key !== b.key) return Number.POSITIVE_INFINITY;
        faceDeviation = Math.max(faceDeviation, Math.abs(a.sharedEdge - b.sharedEdge));
      }
      const pairwiseDeviation = Math.max(
        ...features.pairwiseDistances.map((value, index) =>
          Math.abs(value - (theirs.pairwiseDistances[index] ?? 0))),
      );
      return Math.max(pairwiseDeviation, faceDeviation);
    },
  };
};

// ---------------------------------------------------------------------------
// Paper folding: folds + punches + holes under dihedral sheet transforms
// ---------------------------------------------------------------------------

interface CanonicalFold {
  readonly kind: string;
  readonly point: Vec2; // projection of origin onto the fold line, sheet-normalized
  readonly direction: Vec2; // unit, sign-canonical
  readonly movingSide: number;
  readonly extent?: readonly [number, number];
}

interface PaperFeatures {
  readonly folds: readonly CanonicalFold[];
  readonly punches: readonly Vec2[];
  readonly holes: readonly Vec2[];
}

const canonicalFold = (
  fold: Extract<AnyPatQuestion, { type: "paper-folding" }>["prompt"]["folds"][number],
  normalize: (point: Vec2) => Vec2,
  scale: number,
  transform: (point: Vec2) => Vec2,
  determinant: number,
): CanonicalFold => {
  const rawPoint = transform(normalize(fold.line.point));
  const directionPoint = transform(normalize([
    fold.line.point[0] + fold.line.unitDirection[0] * scale,
    fold.line.point[1] + fold.line.unitDirection[1] * scale,
  ]));
  let direction: Vec2 = [
    directionPoint[0] - rawPoint[0],
    directionPoint[1] - rawPoint[1],
  ];
  const length = Math.hypot(direction[0], direction[1]) || 1;
  direction = [direction[0] / length, direction[1] / length];
  let movingSide = fold.movingSide * determinant;
  let extent: [number, number] | undefined = fold.extent === undefined
    ? undefined
    : [fold.extent.min / scale, fold.extent.max / scale];
  // Extent is measured along the direction from line.point; re-base it when
  // the direction sign flips (below) and when the point slides to the
  // origin projection. The transform is an isometry, so parameters along
  // the line are preserved up to the direction sign.
  const flip = direction[0] < -1e-12
    || (Math.abs(direction[0]) <= 1e-12 && direction[1] < 0);
  if (flip) {
    direction = [-direction[0], -direction[1]];
    movingSide = -movingSide;
    if (extent !== undefined) extent = [-extent[1], -extent[0]];
  }
  const along = rawPoint[0] * direction[0] + rawPoint[1] * direction[1];
  const point: Vec2 = [
    rawPoint[0] - along * direction[0],
    rawPoint[1] - along * direction[1],
  ];
  if (extent !== undefined) {
    // Parameter of a line point x: t = (x - rawPoint)·direction (+ flip).
    // With the canonical point, t' = t + (rawPoint - point)·direction
    // = t + along. But `along` was computed with the post-flip direction
    // while extent was already flip-adjusted, so the shift applies as-is.
    extent = [extent[0] + along, extent[1] + along];
  }
  return {
    kind: fold.kind ?? "full",
    point,
    direction,
    movingSide,
    ...(extent === undefined ? {} : { extent }),
  };
};

const DIHEDRAL: ReadonlyArray<{ transform: (point: Vec2) => Vec2; determinant: number }> = [
  { transform: ([x, y]) => [x, y], determinant: 1 },
  { transform: ([x, y]) => [-y, x], determinant: 1 },
  { transform: ([x, y]) => [-x, -y], determinant: 1 },
  { transform: ([x, y]) => [y, -x], determinant: 1 },
  { transform: ([x, y]) => [-x, y], determinant: -1 },
  { transform: ([x, y]) => [x, -y], determinant: -1 },
  { transform: ([x, y]) => [y, x], determinant: -1 },
  { transform: ([x, y]) => [-y, -x], determinant: -1 },
];

const paperFeaturesFor = (
  question: Extract<AnyPatQuestion, { type: "paper-folding" }>,
  transform: (point: Vec2) => Vec2,
  determinant: number,
): PaperFeatures => {
  const correct = question.choices[question.correctChoiceIndex];
  const holes = correct?.holes ?? [];
  // Normalize by the bounding box of holes + punches + fold-line points:
  // its center and max extent are equivariant under dihedral transforms,
  // translation and uniform scale, unlike a raw max-coordinate sheet size.
  const referencePoints = [
    ...holes,
    ...question.prompt.punches,
    ...question.prompt.folds.map(({ line }) => line.point),
  ];
  const minX = Math.min(...referencePoints.map(([x]) => x));
  const maxX = Math.max(...referencePoints.map(([x]) => x));
  const minY = Math.min(...referencePoints.map(([, y]) => y));
  const maxY = Math.max(...referencePoints.map(([, y]) => y));
  const scale = Math.max(maxX - minX, maxY - minY) || 1;
  const center: Vec2 = [(minX + maxX) / 2, (minY + maxY) / 2];
  const normalize = (point: Vec2): Vec2 => [
    (point[0] - center[0]) / scale,
    (point[1] - center[1]) / scale,
  ];
  const normalizePoint = (point: Vec2): Vec2 => transform(normalize(point));
  return {
    folds: question.prompt.folds.map((fold) =>
      canonicalFold(fold, normalize, scale, transform, determinant)),
    punches: question.prompt.punches.map(normalizePoint),
    holes: holes.map(normalizePoint),
  };
};

const paperDetailKey = (features: PaperFeatures): string => {
  const foldKey = features.folds.map((fold) => [
    fold.kind,
    quantizedKey(fold.point, 1e-4),
    quantizedKey(fold.direction, 1e-4),
    fold.movingSide,
    fold.extent === undefined ? "" : quantizedKey(fold.extent, 1e-4),
  ].join(":")).join(";");
  const pointSetKey = (points: readonly Vec2[]): string =>
    points.map((point) => quantizedKey(point, 1e-4)).sort().join(";");
  return `${foldKey}#${pointSetKey(features.punches)}#${pointSetKey(features.holes)}`;
};

const paperDistance = (a: PaperFeatures, b: PaperFeatures): number => {
  if (a.folds.length !== b.folds.length
    || a.punches.length !== b.punches.length
    || a.holes.length !== b.holes.length) {
    return Number.POSITIVE_INFINITY;
  }
  let worst = 0;
  for (let index = 0; index < a.folds.length; index += 1) {
    const foldA = a.folds[index]!;
    const foldB = b.folds[index]!;
    if (foldA.kind !== foldB.kind || foldA.movingSide !== foldB.movingSide) {
      return Number.POSITIVE_INFINITY;
    }
    worst = Math.max(
      worst,
      pointDistance2(foldA.point, foldB.point),
      pointDistance2(foldA.direction, foldB.direction),
    );
    if ((foldA.extent === undefined) !== (foldB.extent === undefined)) {
      return Number.POSITIVE_INFINITY;
    }
    if (foldA.extent !== undefined && foldB.extent !== undefined) {
      worst = Math.max(
        worst,
        Math.abs(foldA.extent[0] - foldB.extent[0]),
        Math.abs(foldA.extent[1] - foldB.extent[1]),
      );
    }
  }
  worst = Math.max(
    worst,
    greedyMatchMaxDistance(
      a.punches as unknown as number[][],
      b.punches as unknown as number[][],
      pointDistance2,
    ),
    greedyMatchMaxDistance(
      a.holes as unknown as number[][],
      b.holes as unknown as number[][],
      pointDistance2,
    ),
  );
  return worst;
};

const paperProfile = (
  question: Extract<AnyPatQuestion, { type: "paper-folding" }>,
): SemanticProfile => {
  const variants = DIHEDRAL.map(({ transform, determinant }) =>
    paperFeaturesFor(question, transform, determinant));
  const canonicalKey = `paper|${variants.map(paperDetailKey).sort()[0] ?? ""}`;
  const base = variants[0]!;
  const centroid: Vec2 = base.holes.length === 0
    ? [0, 0]
    : [
      base.holes.reduce((sum, [x]) => sum + x, 0) / base.holes.length,
      base.holes.reduce((sum, [, y]) => sum + y, 0) / base.holes.length,
    ];
  // Bucket dims must be dihedral-invariant: use centroid radius + hole spread.
  const centroidRadius = Math.hypot(centroid[0], centroid[1]);
  const holeSpread = base.holes.length === 0
    ? 0
    : Math.max(...base.holes.map((hole) => pointDistance2(hole, centroid)));
  return {
    type: "paper-folding",
    canonicalKey,
    discreteKey: `paper|${base.folds.map(({ kind }) => kind).join(",")}`
      + `|p=${base.punches.length}|h=${base.holes.length}`,
    bucketDims: [centroidRadius, holeSpread],
    bucketWidths: [0.1, 0.1],
    threshold: NEAR_DUPLICATE_THRESHOLDS.paperRelative,
    features: variants,
    distanceTo(other) {
      const theirs = other.features as PaperFeatures[];
      // Compare in the presented orientation against every dihedral variant
      // of the other question (variants[0] is the identity transform).
      return Math.min(...theirs.map((variant) => paperDistance(base, variant)));
    },
  };
};

// ---------------------------------------------------------------------------
// TFE: given views + correct missing view, segment sets normalized
// ---------------------------------------------------------------------------

type Segment = readonly [Vec2, Vec2];

interface TfeFeatures {
  readonly missingView: string;
  readonly views: ReadonlyMap<string, { visible: Segment[]; hidden: Segment[] }>;
}

const normalizeViewSegments = (
  view: { visible: readonly { a: Vec2; b: Vec2 }[]; hidden: readonly { a: Vec2; b: Vec2 }[]; bounds: { min: Vec2; max: Vec2 } },
): { visible: Segment[]; hidden: Segment[] } => {
  const width = view.bounds.max[0] - view.bounds.min[0];
  const height = view.bounds.max[1] - view.bounds.min[1];
  const scale = Math.max(width, height) || 1;
  const normalize = (point: Vec2): Vec2 => [
    (point[0] - view.bounds.min[0]) / scale,
    (point[1] - view.bounds.min[1]) / scale,
  ];
  const segments = (list: readonly { a: Vec2; b: Vec2 }[]): Segment[] =>
    list.map(({ a, b }) => [normalize(a), normalize(b)] as const);
  return { visible: segments(view.visible), hidden: segments(view.hidden) };
};

const segmentDistance = (a: Segment, b: Segment): number => Math.min(
  Math.max(pointDistance2(a[0], b[0]), pointDistance2(a[1], b[1])),
  Math.max(pointDistance2(a[0], b[1]), pointDistance2(a[1], b[0])),
);

const tfeProfile = (
  question: Extract<AnyPatQuestion, { type: "view-recognition" }>,
): SemanticProfile => {
  const views = new Map<string, { visible: Segment[]; hidden: Segment[] }>();
  for (const diagram of question.prompt.givenViews) {
    views.set(diagram.name, normalizeViewSegments(diagram.view));
  }
  const correct = question.choices[question.correctChoiceIndex];
  if (correct !== undefined) {
    views.set(question.prompt.missingView, normalizeViewSegments(correct.view));
  }
  const segmentSetKey = (segments: readonly Segment[]): string => segments
    .map(([a, b]) => {
      const ka = quantizedKey(a, 1e-4);
      const kb = quantizedKey(b, 1e-4);
      return ka < kb ? `${ka}-${kb}` : `${kb}-${ka}`;
    })
    .sort()
    .join(";");
  const viewKey = [...views.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, view]) => `${name}:${segmentSetKey(view.visible)}/${segmentSetKey(view.hidden)}`)
    .join("#");
  const totalSegments = [...views.values()]
    .reduce((sum, view) => sum + view.visible.length + view.hidden.length, 0);
  const missing = views.get(question.prompt.missingView);
  const missingAspect = (() => {
    if (missing === undefined) return 0;
    const points = [...missing.visible, ...missing.hidden].flat();
    if (points.length === 0) return 0;
    const width = Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x));
    const height = Math.max(...points.map(([, y]) => y)) - Math.min(...points.map(([, y]) => y));
    return Math.max(width, height) > 0 ? Math.min(width, height) / Math.max(width, height) : 0;
  })();
  const features: TfeFeatures = { missingView: question.prompt.missingView, views };
  return {
    type: "view-recognition",
    canonicalKey: `tfe|missing=${question.prompt.missingView}|${viewKey}`,
    discreteKey: `tfe|missing=${question.prompt.missingView}`,
    bucketDims: [totalSegments, missingAspect],
    bucketWidths: [8, 0.1],
    threshold: NEAR_DUPLICATE_THRESHOLDS.tfeRelative,
    features,
    distanceTo(other) {
      const theirs = other.features as TfeFeatures;
      if (theirs.missingView !== features.missingView) return Number.POSITIVE_INFINITY;
      let worst = 0;
      for (const [name, view] of features.views) {
        const otherView = theirs.views.get(name);
        if (otherView === undefined) return Number.POSITIVE_INFINITY;
        for (const kind of ["visible", "hidden"] as const) {
          const mine = view[kind];
          const yours = otherView[kind];
          if (mine.length !== yours.length) return Number.POSITIVE_INFINITY;
          worst = Math.max(worst, greedyMatchMaxDistance(
            mine as unknown as number[][],
            yours as unknown as number[][],
            (x, y) => segmentDistance(x as unknown as Segment, y as unknown as Segment),
          ));
        }
      }
      return worst;
    },
  };
};

// ---------------------------------------------------------------------------
// Profile extraction + detector
// ---------------------------------------------------------------------------

export const extractSemanticProfile = (question: AnyPatQuestion): SemanticProfile => {
  switch (question.type) {
    case "angle": return angleProfile(question);
    case "aperture": return apertureProfile(question);
    case "cube-counting": return cubeProfile(question);
    case "form-development": return formProfile(question);
    case "paper-folding": return paperProfile(question);
    case "view-recognition": return tfeProfile(question);
    default: return question satisfies never;
  }
};

/** Presentation-invariant canonical key; equal keys = semantically identical. */
export const questionSemanticKey = (question: AnyPatQuestion): string =>
  extractSemanticProfile(question).canonicalKey;

/** Semantic distance between two questions (∞ across types / incomparable). */
export const semanticDistance = (a: AnyPatQuestion, b: AnyPatQuestion): number => {
  if (a.type !== b.type) return Number.POSITIVE_INFINITY;
  return extractSemanticProfile(a).distanceTo(extractSemanticProfile(b));
};

export interface DuplicateDetectorOptions {
  /**
   * Reject near-duplicates as well as exact ones. Default true (batch 6
   * behavior); false restores the legacy exact-only acceptance while still
   * reporting near status from `check`/`acceptDetailed`.
   */
  readonly rejectNearDuplicates?: boolean;
  /** Per-type threshold overrides, in the units of NEAR_DUPLICATE_THRESHOLDS. */
  readonly thresholds?: Partial<Record<keyof NearDuplicateThresholds, number>>;
  /**
   * Multiplier (0..1) applied to every per-type near-duplicate threshold
   * that has no explicit override. Default 1 (the calibrated thresholds).
   * Lower values relax near-duplicate rejection — fewer pairs count as
   * near — which is the escape hatch for large low-difficulty batches
   * whose unique-question space saturates (Paper/Cube d1). 0 disables
   * near status entirely (exact-only detection). Values outside 0..1 are
   * rejected by batch config validation; the detector clamps defensively.
   */
  readonly thresholdScale?: number;
}

const THRESHOLD_KEY_BY_TYPE: Record<AnyPatQuestion["type"], keyof NearDuplicateThresholds> = {
  angle: "angleDegrees",
  aperture: "apertureRelative",
  "cube-counting": "cubeSymmetricDifference",
  "form-development": "formRelative",
  "paper-folding": "paperRelative",
  "view-recognition": "tfeRelative",
};

interface IndexedEntry {
  readonly questionId: string;
  readonly profile: SemanticProfile;
}

/**
 * Duplicate detector with semantic exact + near matching.
 *
 * `existing` seeds the index with questions accepted by previous batches
 * (cross-batch dedup): every existing question is indexed, even if two of
 * them duplicate each other. `accept` keeps the legacy boolean contract
 * (true = accepted as new); `acceptDetailed`/`check` distinguish
 * exact / near / new for batch statistics.
 */
export class QuestionDuplicateDetector {
  readonly #exact = new Map<string, IndexedEntry>();
  readonly #buckets = new Map<string, IndexedEntry[]>();
  readonly #rejectNear: boolean;
  readonly #thresholdOverrides: Partial<Record<keyof NearDuplicateThresholds, number>>;
  readonly #thresholdScale: number;
  #size = 0;
  #accepted = 0;
  #exactRejected = 0;
  #nearRejected = 0;

  public constructor(
    existing: readonly AnyPatQuestion[] = [],
    options: DuplicateDetectorOptions = {},
  ) {
    this.#rejectNear = options.rejectNearDuplicates ?? true;
    this.#thresholdOverrides = options.thresholds ?? {};
    const scale = options.thresholdScale ?? 1;
    this.#thresholdScale = Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : 1;
    existing.forEach((question) => this.#index(question));
  }

  #bucketCell(profile: SemanticProfile, offsets: readonly number[]): string {
    const cells = profile.bucketDims.map((dim, index) =>
      Math.floor(dim / (profile.bucketWidths[index] ?? 1)) + (offsets[index] ?? 0));
    return `${profile.discreteKey}|${cells.join(",")}`;
  }

  #index(question: AnyPatQuestion, profile = extractSemanticProfile(question)): void {
    const entry: IndexedEntry = { questionId: question.id, profile };
    if (!this.#exact.has(profile.canonicalKey)) {
      this.#exact.set(profile.canonicalKey, entry);
    }
    const bucketKey = this.#bucketCell(profile, profile.bucketDims.map(() => 0));
    const bucket = this.#buckets.get(bucketKey);
    if (bucket === undefined) this.#buckets.set(bucketKey, [entry]);
    else bucket.push(entry);
    this.#size += 1;
  }

  #thresholdFor(profile: SemanticProfile): number {
    return this.#thresholdOverrides[THRESHOLD_KEY_BY_TYPE[profile.type]]
      ?? profile.threshold * this.#thresholdScale;
  }

  /** Non-mutating duplicate check. */
  public check(question: AnyPatQuestion): DuplicateCheckResult {
    const profile = extractSemanticProfile(question);
    const exact = this.#exact.get(profile.canonicalKey);
    if (exact !== undefined) {
      return {
        status: "exact",
        semanticKey: profile.canonicalKey,
        distance: 0,
        matchedQuestionId: exact.questionId,
        candidatesCompared: 1,
      };
    }
    // Probe neighboring bucket cells: a near-duplicate's continuous
    // invariants differ by far less than one cell width, so it sits in the
    // same or an adjacent cell in every dimension.
    const offsetsList: number[][] = [[]];
    for (let dim = 0; dim < profile.bucketDims.length; dim += 1) {
      const next: number[][] = [];
      for (const offsets of offsetsList) {
        for (const offset of [-1, 0, 1]) next.push([...offsets, offset]);
      }
      offsetsList.length = 0;
      offsetsList.push(...next);
    }
    const candidates = new Set<IndexedEntry>();
    for (const offsets of offsetsList) {
      const bucket = this.#buckets.get(this.#bucketCell(profile, offsets));
      bucket?.forEach((entry) => candidates.add(entry));
    }
    let bestDistance = Number.POSITIVE_INFINITY;
    let bestEntry: IndexedEntry | undefined;
    for (const entry of candidates) {
      const distance = profile.distanceTo(entry.profile);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestEntry = entry;
      }
    }
    const threshold = this.#thresholdFor(profile);
    // A zero threshold disables near status outright (even a distance-0
    // mirror image is "new"), so --near-threshold 0 is exact-only.
    const status: DuplicateStatus = threshold > 0 && bestDistance <= threshold
      ? "near"
      : "new";
    return {
      status,
      semanticKey: profile.canonicalKey,
      distance: bestDistance,
      ...(bestEntry === undefined ? {} : { matchedQuestionId: bestEntry.questionId }),
      candidatesCompared: candidates.size,
    };
  }

  /**
   * Check and, when accepted as new (or near with rejectNearDuplicates
   * disabled), index the question. Returns the detailed result.
   */
  public acceptDetailed(question: AnyPatQuestion): DuplicateCheckResult {
    const result = this.check(question);
    if (result.status === "exact") {
      this.#exactRejected += 1;
      return result;
    }
    if (result.status === "near" && this.#rejectNear) {
      this.#nearRejected += 1;
      return result;
    }
    this.#index(question);
    this.#accepted += 1;
    return result;
  }

  /** Legacy boolean contract: true when the question was accepted as new. */
  public accept(question: AnyPatQuestion): boolean {
    const result = this.acceptDetailed(question);
    return result.status === "new" || (result.status === "near" && !this.#rejectNear);
  }

  /** Number of indexed questions (existing + accepted). */
  public get size(): number {
    return this.#size;
  }

  /** Acceptance statistics for batch reporting (existing seeds not counted). */
  public get stats(): {
    readonly accepted: number;
    readonly exactRejected: number;
    readonly nearRejected: number;
  } {
    return {
      accepted: this.#accepted,
      exactRejected: this.#exactRejected,
      nearRejected: this.#nearRejected,
    };
  }
}
