import type { Vec2, Vec3 } from "@manipat/core";
import type { FacePattern } from "./types.js";

/**
 * Independent fold-reconstruction solver for Form Development.
 *
 * Inputs are presentation geometry only: the flat net (face polygons,
 * hinge connections, and printed face markings) and each choice's
 * presented solid vertices plus its drawn faces with their markings.
 * Face ids are used solely as node identity inside the net; no stored
 * answer information is read, and the presented solid's face topology is
 * not assumed from the prompt — it is reconstructed by the search below
 * and, when drawn faces are supplied, must match them.
 *
 * Fold convention (fixed; locked by the asymmetric oracle tests):
 * - The net is drawn with x to the right and y down the screen. The viewer
 *   sees the printed side of the paper. In viewer coordinates
 *   (u = x, v = -y, w toward the viewer, right-handed) every net polygon is
 *   normalized to counter-clockwise order as seen from the printed side.
 * - The net is folded into the screen, away from the viewer, so the printed
 *   side becomes the exterior of the solid and the solid interior lies on
 *   the unprinted side of every face. Folding out of the screen instead
 *   would produce the mirror solid with the printed side inside; that is
 *   rejected. Individual hinges may still be mountain folds where the
 *   closed solid is concave there — the global printed-side-out rule, not
 *   a per-hinge valley rule, is the convention.
 * - A choice is presented by its vertices plus two presentation transforms
 *   that the renderer also applies: a mirror across the x = 0 plane when
 *   chirality is "mirrored", then a quarter-turn rotation about the
 *   vertical (z) axis. The solver applies exactly those transforms to get
 *   the presented solid, then judges that solid.
 *
 * Decision semantics: a choice is foldable from the net iff the net faces
 * can be assigned ordered cycles of presented vertices such that
 * 1. each cycle's full pairwise-distance matrix equals its net face's
 *    (face size and shape, with cyclic order preserved as seen from the
 *    printed/exterior side — a mirrored asymmetric face cannot match);
 * 2. every net hinge — listed connections plus any coincident crease
 *    segment in the drawing — joins the corresponding shared edge of the
 *    two assigned cycles, traversed in opposite directions (adjacency and
 *    hinge-edge identity, not just face shapes);
 * 3. the assigned cycles form a closed, consistently oriented surface:
 *    every edge occurs exactly twice in opposite directions, boundary
 *    edges of the net glue only to boundary edges, every presented vertex
 *    is used, V - E + F = 2, and the signed volume is positive (exterior
 *    side out; an inside-out or mirror assembly has negative volume or
 *    fails condition 1/2);
 * 4. faces sharing no vertex do not pass through each other;
 * 5. markings match in face-local coordinates: under the assignment, each
 *    net face's marking must equal the marking drawn on the corresponding
 *    presented face — same kind and label, and the direction anchor (a
 *    vertex or edge of the face itself) must land on the same vertex/edge
 *    of the folded face. A marking rotated to another corner, swapped
 *    onto a different face (so faces that are opposite in the net appear
 *    adjacent, or vice versa), or mirrored with the solid therefore
 *    fails, even when the bare solid geometry folds.
 * Unfolding such a surface along the hinge tree reproduces the net with
 * the printed side facing the viewer, and folding that net into the
 * screen reproduces the choice, so the conditions are also sufficient.
 * The successful assignment is returned as the reconstructed folded
 * adjacency, opposite-face (antiparallel-normal) pairs, nonadjacent
 * pairs, per-face outward normals, and vertex cycles.
 *
 * Chirality: an achiral solid's mirror image is genuinely foldable from
 * the same unmarked net (it is the same solid rotated), so it is
 * accepted when no markings break the symmetry. With directional
 * markings the mirror arrangement generally cannot match condition 5, so
 * a mirror distractor is rejected exactly when the markings make the
 * arrangement chiral — which the generator verifies per candidate
 * instead of assuming.
 *
 * Boundary: when a choice supplies no drawn faces, it is identified by
 * its vertex set alone (legacy unmarked choices); a marked net judged
 * against such a choice is rejected, because the markings cannot be
 * verified. If some other embedded solid with the same vertices and
 * congruent faces existed, vertex data alone could not distinguish it
 * from the drawn solid.
 */

export interface PresentedFormNetFace {
  readonly faceId: string;
  readonly polygon: readonly Vec2[];
  /** Printed marking; its anchor indexes into the stored polygon order. */
  readonly pattern?: FacePattern | undefined;
}

export interface PresentedFormNet {
  readonly faces: readonly PresentedFormNetFace[];
  readonly connections: readonly {
    readonly faceA: string;
    readonly faceB: string;
  }[];
}

/** One drawn face of a choice: ordered vertex cycle plus its marking. */
export interface PresentedFormChoiceFace {
  readonly vertexIds: readonly number[];
  /** Printed marking; its anchor indexes into the stored cycle order. */
  readonly pattern?: FacePattern | undefined;
}

export interface PresentedFormChoice {
  readonly vertices?: readonly Vec3[] | undefined;
  /**
   * Drawn faces with markings. When supplied, the folding assignment must
   * reproduce exactly these faces and markings; when omitted, the choice
   * is judged by vertex geometry alone and a marked net is rejected.
   */
  readonly presentedFaces?: readonly PresentedFormChoiceFace[] | undefined;
  readonly chirality: "original" | "mirrored";
  readonly viewQuarterTurns?: 0 | 1 | 2 | 3 | undefined;
}

export interface PresentedFormQuestion {
  readonly prompt: { readonly net: PresentedFormNet };
  readonly choices: readonly PresentedFormChoice[];
}

export type FormFoldRejection =
  | "malformed-net"
  | "malformed-choice"
  | "vertex-count-mismatch"
  | "no-congruent-face"
  | "no-closed-gluing"
  | "pattern-mismatch";

export interface FoldedFaceCorrespondence {
  readonly netFaceId: string;
  /** Presented-vertex indices in exterior counter-clockwise order. */
  readonly choiceVertexCycle: readonly number[];
  readonly outwardNormal: Vec3;
}

export interface FormFoldAnalysis {
  readonly foldable: boolean;
  readonly reason: "foldable" | FormFoldRejection;
  readonly correspondence: readonly FoldedFaceCorrespondence[];
  /** Net face-id pairs sharing an edge after folding. */
  readonly adjacentPairs: readonly (readonly [string, string])[];
  /** Net face-id pairs whose outward normals are antiparallel. */
  readonly oppositePairs: readonly (readonly [string, string])[];
  /** Net face-id pairs sharing no edge after folding. */
  readonly nonadjacentPairs: readonly (readonly [string, string])[];
}

export interface NetFoldSolver {
  readonly validNet: boolean;
  readonly analyze: (choice: PresentedFormChoice) => FormFoldAnalysis;
}

const rejected = (reason: FormFoldRejection): FormFoldAnalysis => ({
  foldable: false,
  reason,
  correspondence: [],
  adjacentPairs: [],
  oppositePairs: [],
  nonadjacentPairs: [],
});

const distance2 = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const distance3 = (a: Vec3, b: Vec3): number =>
  Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const subtract3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface NetFaceModel {
  readonly id: string;
  /** Polygon in viewer coordinates (u = x, v = -y), counter-clockwise. */
  readonly polygon: readonly Vec2[];
  readonly distances: readonly (readonly number[])[];
  /** Per edge position: hinged neighbour face index, or null if boundary. */
  readonly hingeNeighbour: readonly (number | null)[];
  readonly pattern: FacePattern | undefined;
  /**
   * Maps a normalized polygon position back to the stored polygon index,
   * so a marking anchor (stored order) can be followed through the
   * winding normalization into the folding assignment.
   */
  readonly storedIndexByPosition: readonly number[];
}

interface NetModel {
  readonly faces: readonly NetFaceModel[];
  /** Face indices in hinge-tree order, parents before children. */
  readonly order: readonly number[];
  readonly parent: readonly ({
    readonly face: number;
    readonly edgeInFace: number;
    readonly edgeInParent: number;
  } | null)[];
  readonly expectedVertexCount: number;
  readonly tolerance: number;
}

const buildNetModel = (net: PresentedFormNet): NetModel | null => {
  const faceCount = net.faces.length;
  if (faceCount < 4) return null;
  const ids = net.faces.map(({ faceId }) => faceId);
  if (new Set(ids).size !== faceCount) return null;
  if (net.connections.length !== faceCount - 1) return null;

  const allPoints = net.faces.flatMap(({ polygon }) => polygon);
  if (allPoints.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return null;
  const xs = allPoints.map(([x]) => x);
  const ys = allPoints.map(([, y]) => y);
  const scale = Math.hypot(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
  if (!(scale > 0)) return null;
  const tolerance = scale * 1e-6;

  const polygons: Vec2[][] = [];
  const storedIndexMaps: number[][] = [];
  for (const { polygon, pattern } of net.faces) {
    if (pattern !== undefined) {
      if (pattern.anchorVertex !== undefined
        && (pattern.anchorVertex < 0 || pattern.anchorVertex >= polygon.length)) return null;
      if (pattern.anchorEdge !== undefined
        && (pattern.anchorEdge < 0 || pattern.anchorEdge >= polygon.length)) return null;
    }
    if (polygon.length < 3) return null;
    // Viewer coordinates: u right, v up; printed side faces the viewer.
    const viewer = polygon.map(([x, y]): Vec2 => [x, -y]);
    let signedArea = 0;
    for (let index = 0; index < viewer.length; index += 1) {
      const [x1, y1] = viewer[index]!;
      const [x2, y2] = viewer[(index + 1) % viewer.length]!;
      signedArea += x1 * y2 - x2 * y1;
    }
    if (Math.abs(signedArea) <= tolerance * tolerance) return null;
    const ordered = signedArea > 0 ? viewer : [...viewer].reverse();
    storedIndexMaps.push(signedArea > 0
      ? viewer.map((_, index) => index)
      : viewer.map((_, index) => viewer.length - 1 - index));
    for (let index = 0; index < ordered.length; index += 1) {
      if (distance2(ordered[index]!, ordered[(index + 1) % ordered.length]!) <= tolerance) {
        return null;
      }
    }
    polygons.push(ordered);
  }

  const indexById = new Map(ids.map((id, index) => [id, index]));
  const connectionKeys = new Set<string>();
  const connections: Array<readonly [number, number]> = [];
  for (const { faceA, faceB } of net.connections) {
    const a = indexById.get(faceA);
    const b = indexById.get(faceB);
    if (a === undefined || b === undefined || a === b) return null;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (connectionKeys.has(key)) return null;
    connectionKeys.add(key);
    connections.push([a, b]);
  }

  // Coincident edge segments between face pairs: each hinge connection must
  // share exactly one segment. A coincident segment between faces with no
  // listed connection is still a joined crease in the drawing (it arises
  // when two solid-adjacent faces lie flat against each other in the net,
  // e.g. coplanar neighbours in a fan layout), so it is treated as a hinge
  // constraint too: those edges must glue to each other when folded, never
  // to other boundary edges.
  const hingeNeighbour: Array<Array<number | null>> = polygons.map(
    (polygon) => polygon.map(() => null),
  );
  const hingeEdgeOf = new Map<string, readonly [number, number]>();
  for (let first = 0; first < faceCount; first += 1) {
    for (let second = first + 1; second < faceCount; second += 1) {
      const firstPolygon = polygons[first]!;
      const secondPolygon = polygons[second]!;
      const coincident: Array<readonly [number, number]> = [];
      for (let edgeFirst = 0; edgeFirst < firstPolygon.length; edgeFirst += 1) {
        const a = firstPolygon[edgeFirst]!;
        const b = firstPolygon[(edgeFirst + 1) % firstPolygon.length]!;
        for (let edgeSecond = 0; edgeSecond < secondPolygon.length; edgeSecond += 1) {
          const c = secondPolygon[edgeSecond]!;
          const d = secondPolygon[(edgeSecond + 1) % secondPolygon.length]!;
          if (distance2(a, d) <= tolerance && distance2(b, c) <= tolerance) {
            coincident.push([edgeFirst, edgeSecond]);
          }
        }
      }
      const connected = connectionKeys.has(`${first}:${second}`);
      if (coincident.length > 1) return null;
      if (connected && coincident.length !== 1) return null;
      if (coincident.length === 1) {
        const [edgeFirst, edgeSecond] = coincident[0]!;
        if (hingeNeighbour[first]![edgeFirst] !== null) return null;
        if (hingeNeighbour[second]![edgeSecond] !== null) return null;
        hingeNeighbour[first]![edgeFirst] = second;
        hingeNeighbour[second]![edgeSecond] = first;
        hingeEdgeOf.set(`${first}:${second}`, [edgeFirst, edgeSecond]);
      }
    }
  }

  // Hinge-tree order from the largest face (most constrained root).
  const faceArea = polygons.map((polygon) => Math.abs(polygon.reduce(
    (sum, [x1, y1], index) => {
      const [x2, y2] = polygon[(index + 1) % polygon.length]!;
      return sum + x1 * y2 - x2 * y1;
    },
    0,
  )) / 2);
  let root = 0;
  for (let index = 1; index < faceCount; index += 1) {
    const candidate = polygons[index]!.length;
    const current = polygons[root]!.length;
    if (candidate > current
      || (candidate === current && faceArea[index]! > faceArea[root]!)) {
      root = index;
    }
  }
  const neighbours = new Map<number, number[]>();
  for (const [a, b] of connections) {
    neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
    neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
  }
  const order: number[] = [];
  const parent: NetModel["parent"][number][] = polygons.map(() => null);
  const visited = new Set<number>([root]);
  const queue = [root];
  while (queue.length > 0) {
    const face = queue.shift()!;
    order.push(face);
    for (const neighbour of neighbours.get(face) ?? []) {
      if (visited.has(neighbour)) continue;
      visited.add(neighbour);
      const key = face < neighbour ? `${face}:${neighbour}` : `${neighbour}:${face}`;
      const [edgeLow, edgeHigh] = hingeEdgeOf.get(key)!;
      parent[neighbour] = face < neighbour
        ? { face, edgeInFace: edgeHigh, edgeInParent: edgeLow }
        : { face, edgeInFace: edgeLow, edgeInParent: edgeHigh };
      queue.push(neighbour);
    }
  }
  if (order.length !== faceCount) return null;

  const edgeSlotCount = polygons.reduce((sum, polygon) => sum + polygon.length, 0);
  if (edgeSlotCount % 2 !== 0) return null;
  const expectedVertexCount = edgeSlotCount / 2 - faceCount + 2;
  if (expectedVertexCount < 4) return null;

  return {
    faces: polygons.map((polygon, index) => ({
      id: ids[index]!,
      polygon,
      distances: polygon.map((point) => polygon.map((other) => distance2(point, other))),
      hingeNeighbour: hingeNeighbour[index]!,
      pattern: net.faces[index]!.pattern,
      storedIndexByPosition: storedIndexMaps[index]!,
    })),
    order,
    parent,
    expectedVertexCount,
    tolerance,
  };
};

const presentedVertices = (choice: PresentedFormChoice): readonly Vec3[] | null => {
  if (choice.vertices === undefined) return null;
  const mirrored = choice.vertices.map(([x, y, z]): Vec3 =>
    choice.chirality === "mirrored" ? [-x, y, z] : [x, y, z]);
  const turns = choice.viewQuarterTurns ?? 0;
  return mirrored.map(([x, y, z]): Vec3 => {
    switch (turns) {
      case 0: return [x, y, z];
      case 1: return [-y, x, z];
      case 2: return [-x, -y, z];
      case 3: return [y, -x, z];
      default: return turns satisfies never;
    }
  });
};

interface EdgeUsage {
  readonly face: number;
  readonly edgePosition: number;
  readonly from: number;
  readonly to: number;
}

/** Strict interior intersection of two face polygons sharing no vertex. */
const faceInteriorsIntersect = (
  first: readonly Vec3[],
  second: readonly Vec3[],
  epsilon: number,
): boolean => {
  const newell = (polygon: readonly Vec3[]): Vec3 => {
    let normal: Vec3 = [0, 0, 0];
    for (let index = 0; index < polygon.length; index += 1) {
      const a = polygon[index]!;
      const b = polygon[(index + 1) % polygon.length]!;
      normal = [
        normal[0] + (a[1] - b[1]) * (a[2] + b[2]),
        normal[1] + (a[2] - b[2]) * (a[0] + b[0]),
        normal[2] + (a[0] - b[0]) * (a[1] + b[1]),
      ];
    }
    return normal;
  };
  const unit = (vector: Vec3): Vec3 | null => {
    const length = Math.hypot(...vector);
    return length <= epsilon ? null : [
      vector[0] / length,
      vector[1] / length,
      vector[2] / length,
    ];
  };
  const pointInPolygon = (point: Vec3, polygon: readonly Vec3[], normal: Vec3): boolean => {
    // Project onto the coordinate plane most facing the normal.
    const magnitudes = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])];
    const axis = magnitudes.indexOf(Math.max(...magnitudes));
    const project = (value: Vec3): Vec2 => axis === 0
      ? [value[1], value[2]]
      : axis === 1 ? [value[0], value[2]] : [value[0], value[1]];
    const target = project(point);
    const projected = polygon.map(project);
    for (let index = 0; index < projected.length; index += 1) {
      const a = projected[index]!;
      const b = projected[(index + 1) % projected.length]!;
      const edge: Vec2 = [b[0] - a[0], b[1] - a[1]];
      const edgeLength = Math.hypot(...edge);
      if (edgeLength <= epsilon) continue;
      const along = ((target[0] - a[0]) * edge[0] + (target[1] - a[1]) * edge[1]) / edgeLength;
      const clamped = Math.max(0, Math.min(edgeLength, along));
      const closest: Vec2 = [
        a[0] + edge[0] / edgeLength * clamped,
        a[1] + edge[1] / edgeLength * clamped,
      ];
      if (distance2(target, closest) <= epsilon) return false;
    }
    let inside = false;
    for (let index = 0, previous = projected.length - 1;
      index < projected.length;
      previous = index, index += 1) {
      const a = projected[index]!;
      const b = projected[previous]!;
      if ((a[1] > target[1]) !== (b[1] > target[1])
        && target[0] < (b[0] - a[0]) * (target[1] - a[1]) / (b[1] - a[1]) + a[0]) {
        inside = !inside;
      }
    }
    return inside;
  };
  const segmentPierces = (
    segment: readonly [Vec3, Vec3],
    polygon: readonly Vec3[],
    normal: Vec3,
  ): boolean => {
    const origin = polygon[0]!;
    const start = dot3(normal, subtract3(segment[0], origin));
    const end = dot3(normal, subtract3(segment[1], origin));
    if (start * end >= -epsilon * epsilon) return false;
    const fraction = start / (start - end);
    if (fraction <= 1e-9 || fraction >= 1 - 1e-9) return false;
    const point: Vec3 = [
      segment[0][0] + (segment[1][0] - segment[0][0]) * fraction,
      segment[0][1] + (segment[1][1] - segment[0][1]) * fraction,
      segment[0][2] + (segment[1][2] - segment[0][2]) * fraction,
    ];
    return pointInPolygon(point, polygon, normal);
  };

  const firstNormal = unit(newell(first));
  const secondNormal = unit(newell(second));
  if (firstNormal === null || secondNormal === null) return true;
  const edgesOf = (polygon: readonly Vec3[]): Array<readonly [Vec3, Vec3]> =>
    polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]!] as const);
  if (edgesOf(first).some((edge) => segmentPierces(edge, second, secondNormal))) return true;
  if (edgesOf(second).some((edge) => segmentPierces(edge, first, firstNormal))) return true;
  // Coplanar overlap: a vertex of either strictly inside the other.
  const coplanar = first.every((point) =>
    Math.abs(dot3(secondNormal, subtract3(point, second[0]!))) <= epsilon);
  if (coplanar) {
    if (first.some((point) => pointInPolygon(point, second, secondNormal))) return true;
    if (second.some((point) => pointInPolygon(point, first, firstNormal))) return true;
  }
  return false;
};

const analyzeWithModel = (model: NetModel, choice: PresentedFormChoice): FormFoldAnalysis => {
  const vertices = presentedVertices(choice);
  if (vertices === null) return rejected("malformed-choice");
  if (vertices.length !== model.expectedVertexCount) {
    return rejected("vertex-count-mismatch");
  }
  if (vertices.some((vertex) => vertex.some((value) => !Number.isFinite(value)))) {
    return rejected("malformed-choice");
  }
  const tolerance = model.tolerance;
  const vertexDistances = vertices.map((vertex) =>
    vertices.map((other) => distance3(vertex, other)));
  for (let first = 0; first < vertices.length; first += 1) {
    for (let second = first + 1; second < vertices.length; second += 1) {
      if (vertexDistances[first]![second]! <= tolerance) return rejected("malformed-choice");
    }
  }
  // Drawn-face / marking scope: a marked net can only be judged against a
  // choice that presents its drawn faces and markings, and markings drawn
  // on the choice but absent from the net are themselves a mismatch.
  const netPatterned = model.faces.some(({ pattern }) => pattern !== undefined);
  const presentedFaces = choice.presentedFaces;
  if (presentedFaces === undefined) {
    if (netPatterned) return rejected("pattern-mismatch");
  } else {
    if (presentedFaces.length !== model.faces.length) {
      return rejected("malformed-choice");
    }
    if (!netPatterned && presentedFaces.some(({ pattern }) => pattern !== undefined)) {
      return rejected("pattern-mismatch");
    }
    for (const face of presentedFaces) {
      if (face.vertexIds.length < 3
        || new Set(face.vertexIds).size !== face.vertexIds.length
        || face.vertexIds.some((id) =>
          !Number.isInteger(id) || id < 0 || id >= vertices.length)) {
        return rejected("malformed-choice");
      }
      const pattern = face.pattern;
      if (pattern !== undefined) {
        if (pattern.anchorVertex !== undefined
          && (pattern.anchorVertex < 0
            || pattern.anchorVertex >= face.vertexIds.length)) {
          return rejected("malformed-choice");
        }
        if (pattern.anchorEdge !== undefined
          && (pattern.anchorEdge < 0
            || pattern.anchorEdge >= face.vertexIds.length)) {
          return rejected("malformed-choice");
        }
      }
    }
  }
  // Maps every rotation of a drawn face's cycle to that face, so an
  // assignment cycle can be matched to the drawn face it reproduces.
  const presentedByCycle = new Map<string, number>();
  if (presentedFaces !== undefined) {
    for (let index = 0; index < presentedFaces.length; index += 1) {
      const cycle = presentedFaces[index]!.vertexIds;
      // A drawn face's stored cycle direction is not visible in the
      // drawing and flips under the mirror presentation transform, so
      // both directions identify the same presented face. Marking
      // anchors are still compared by vertex identity, which is what
      // carries orientation and chirality.
      for (const directed of [cycle, [...cycle].reverse()]) {
        for (let shift = 0; shift < directed.length; shift += 1) {
          const key = directed.map((_, position) =>
            directed[(shift + position) % directed.length]).join(",");
          const existing = presentedByCycle.get(key);
          if (existing !== undefined && existing !== index) {
            return rejected("malformed-choice");
          }
          presentedByCycle.set(key, index);
        }
      }
    }
  }
  const presentedIndexFor = (cycle: readonly number[]): number | undefined =>
    presentedFaces === undefined
      ? undefined
      : presentedByCycle.get(cycle.join(","));
  const assignmentPresented: Array<number | null> = model.faces.map(() => null);
  const usedPresented = new Set<number>();
  let sawPatternMismatch = false;

  const sortedVertexDistances = vertexDistances.map((row) => [...row].sort((a, b) => a - b));

  // A presented vertex can only take a net-face position when every distance
  // from that position to its face mates occurs among the vertex's distances
  // to all presented vertices.
  const allowedByFace = model.faces.map((face) => face.distances.map((row) => {
    const needed = [...row].sort((a, b) => a - b);
    return vertices.flatMap((_, vertex) => {
      const available = sortedVertexDistances[vertex]!;
      let cursor = 0;
      for (const distance of needed) {
        while (cursor < available.length
          && available[cursor]! < distance - tolerance) cursor += 1;
        if (cursor >= available.length
          || Math.abs(available[cursor]! - distance) > tolerance) return [];
        cursor += 1;
      }
      return [vertex];
    });
  }));

  const cycleCache = new Map<string, readonly (readonly number[])[]>();
  const candidateCycles = (
    faceIndex: number,
    fixed: ReadonlyMap<number, number>,
  ): readonly (readonly number[])[] => {
    const cacheKey = `${faceIndex}|${[...fixed.entries()]
      .sort(([a], [b]) => a - b)
      .map(([position, vertex]) => `${position}=${vertex}`)
      .join(",")}`;
    const cached = cycleCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const face = model.faces[faceIndex]!;
    const size = face.polygon.length;
    const chosen: Array<number | null> = Array.from({ length: size }, () => null);
    const used = new Set<number>();
    let feasible = true;
    for (const [position, vertex] of fixed) {
      if (used.has(vertex) || !allowedByFace[faceIndex]![position]!.includes(vertex)) {
        feasible = false;
        break;
      }
      chosen[position] = vertex;
      used.add(vertex);
    }
    for (const [position, vertex] of fixed) {
      for (const [otherPosition, otherVertex] of fixed) {
        if (Math.abs(vertexDistances[vertex]![otherVertex]!
          - face.distances[position]![otherPosition]!) > tolerance) feasible = false;
      }
    }

    const cycles: number[][] = [];
    const search = (placed: number): void => {
      if (!feasible) return;
      if (placed === size) {
        cycles.push(chosen.map((vertex) => vertex!));
        return;
      }
      // Branch on the position with the fewest feasible vertices.
      let bestPosition = -1;
      let bestOptions: number[] = [];
      for (let position = 0; position < size; position += 1) {
        if (chosen[position] !== null) continue;
        const options = allowedByFace[faceIndex]![position]!.filter((vertex) => {
          if (used.has(vertex)) return false;
          for (let other = 0; other < size; other += 1) {
            const otherVertex = chosen[other];
            if (otherVertex === null || otherVertex === undefined) continue;
            if (Math.abs(vertexDistances[vertex]![otherVertex]!
              - face.distances[position]![other]!) > tolerance) return false;
          }
          return true;
        });
        if (options.length === 0) return;
        if (bestPosition === -1 || options.length < bestOptions.length) {
          bestPosition = position;
          bestOptions = options;
          if (options.length === 1) break;
        }
      }
      for (const vertex of bestOptions) {
        chosen[bestPosition] = vertex;
        used.add(vertex);
        search(placed + 1);
        chosen[bestPosition] = null;
        used.delete(vertex);
      }
    };
    if (feasible) search(fixed.size);
    cycleCache.set(cacheKey, cycles);
    return cycles;
  };

  const assignment: Array<readonly number[] | null> = model.faces.map(() => null);
  const edgeUsages = new Map<string, EdgeUsage[]>();
  const edgeKey = (from: number, to: number): string =>
    from < to ? `${from}:${to}` : `${to}:${from}`;

  const compatibleWithUsages = (faceIndex: number, cycle: readonly number[]): boolean => {
    const face = model.faces[faceIndex]!;
    for (let position = 0; position < cycle.length; position += 1) {
      const from = cycle[position]!;
      const to = cycle[(position + 1) % cycle.length]!;
      const existing = edgeUsages.get(edgeKey(from, to)) ?? [];
      if (existing.length >= 2) return false;
      if (existing.length === 1) {
        const other = existing[0]!;
        if (other.from !== to || other.to !== from) return false;
        const hinge = face.hingeNeighbour[position]!;
        const otherHinge = model.faces[other.face]!.hingeNeighbour[other.edgePosition]!;
        const hingePair = hinge === other.face && otherHinge === faceIndex;
        const boundaryPair = hinge === null && otherHinge === null;
        if (!hingePair && !boundaryPair) return false;
      }
    }
    return true;
  };

  const applyAssignment = (faceIndex: number, cycle: readonly number[]): void => {
    assignment[faceIndex] = cycle;
    for (let position = 0; position < cycle.length; position += 1) {
      const from = cycle[position]!;
      const to = cycle[(position + 1) % cycle.length]!;
      const key = edgeKey(from, to);
      edgeUsages.set(key, [
        ...(edgeUsages.get(key) ?? []),
        { face: faceIndex, edgePosition: position, from, to },
      ]);
    }
  };

  const undoAssignment = (faceIndex: number, cycle: readonly number[]): void => {
    assignment[faceIndex] = null;
    for (let position = 0; position < cycle.length; position += 1) {
      const from = cycle[position]!;
      const to = cycle[(position + 1) % cycle.length]!;
      const key = edgeKey(from, to);
      const remaining = (edgeUsages.get(key) ?? [])
        .filter((usage) => usage.face !== faceIndex);
      if (remaining.length === 0) edgeUsages.delete(key);
      else edgeUsages.set(key, remaining);
    }
  };

  const completeAnalysis = (): FormFoldAnalysis | null => {
    const cycles = assignment.map((cycle) => cycle!);
    for (const usages of edgeUsages.values()) {
      if (usages.length !== 2) return null;
    }
    const usedVertices = new Set(cycles.flatMap((cycle) => [...cycle]));
    if (usedVertices.size !== vertices.length) return null;

    let signedVolume = 0;
    const normals: Vec3[] = [];
    for (const cycle of cycles) {
      const points = cycle.map((vertex) => vertices[vertex]!);
      for (let index = 1; index + 1 < points.length; index += 1) {
        signedVolume += dot3(points[0]!, cross3(points[index]!, points[index + 1]!)) / 6;
      }
      let normal: Vec3 = [0, 0, 0];
      for (let index = 0; index < points.length; index += 1) {
        const a = points[index]!;
        const b = points[(index + 1) % points.length]!;
        normal = [
          normal[0] + (a[1] - b[1]) * (a[2] + b[2]),
          normal[1] + (a[2] - b[2]) * (a[0] + b[0]),
          normal[2] + (a[0] - b[0]) * (a[1] + b[1]),
        ];
      }
      const length = Math.hypot(...normal);
      if (length <= tolerance * tolerance) return null;
      normals.push([normal[0] / length, normal[1] / length, normal[2] / length]);
    }
    // Printed side out means outward normals and positive signed volume.
    if (signedVolume <= tolerance * tolerance * tolerance) return null;

    for (let first = 0; first < cycles.length; first += 1) {
      for (let second = first + 1; second < cycles.length; second += 1) {
        const shared = cycles[first]!.some((vertex) => cycles[second]!.includes(vertex));
        if (shared) continue;
        const firstPoints = cycles[first]!.map((vertex) => vertices[vertex]!);
        const secondPoints = cycles[second]!.map((vertex) => vertices[vertex]!);
        if (faceInteriorsIntersect(firstPoints, secondPoints, tolerance)) return null;
      }
    }

    // Marking identity, orientation, and chirality in face-local
    // coordinates: the net marking's anchor vertex/edge, followed through
    // the assignment, must be the drawn marking's anchor vertex/edge.
    if (presentedFaces !== undefined) {
      for (let faceIndex = 0; faceIndex < model.faces.length; faceIndex += 1) {
        const netPattern = model.faces[faceIndex]!.pattern;
        const presented = presentedFaces[assignmentPresented[faceIndex]!]!;
        const choicePattern = presented.pattern;
        if (netPattern === undefined && choicePattern === undefined) continue;
        if (netPattern === undefined || choicePattern === undefined
          || netPattern.kind !== choicePattern.kind
          || netPattern.label !== choicePattern.label) {
          sawPatternMismatch = true;
          return null;
        }
        const cycle = cycles[faceIndex]!;
        const storedIndexByPosition = model.faces[faceIndex]!.storedIndexByPosition;
        const assignedVertexForStored = (storedIndex: number): number => {
          const position = storedIndexByPosition.indexOf(storedIndex);
          return cycle[position]!;
        };
        if (netPattern.anchorVertex !== undefined
          || choicePattern.anchorVertex !== undefined) {
          if (netPattern.anchorVertex === undefined
            || choicePattern.anchorVertex === undefined
            || assignedVertexForStored(netPattern.anchorVertex)
              !== presented.vertexIds[choicePattern.anchorVertex]) {
            sawPatternMismatch = true;
            return null;
          }
        }
        if (netPattern.anchorEdge !== undefined
          || choicePattern.anchorEdge !== undefined) {
          if (netPattern.anchorEdge === undefined
            || choicePattern.anchorEdge === undefined) {
            sawPatternMismatch = true;
            return null;
          }
          const size = cycle.length;
          const netPair = [
            assignedVertexForStored(netPattern.anchorEdge),
            assignedVertexForStored((netPattern.anchorEdge + 1) % size),
          ].sort((a, b) => a - b).join(",");
          const presentedSize = presented.vertexIds.length;
          const choicePair = [
            presented.vertexIds[choicePattern.anchorEdge]!,
            presented.vertexIds[(choicePattern.anchorEdge + 1) % presentedSize]!,
          ].sort((a, b) => a - b).join(",");
          if (netPair !== choicePair) {
            sawPatternMismatch = true;
            return null;
          }
        }
      }
    }

    const adjacent = new Set<string>();
    for (const usages of edgeUsages.values()) {
      const [first, second] = usages;
      if (first === undefined || second === undefined) return null;
      const low = Math.min(first.face, second.face);
      const high = Math.max(first.face, second.face);
      adjacent.add(`${low}:${high}`);
    }
    const adjacentPairs: Array<readonly [string, string]> = [];
    const oppositePairs: Array<readonly [string, string]> = [];
    const nonadjacentPairs: Array<readonly [string, string]> = [];
    for (let first = 0; first < model.faces.length; first += 1) {
      for (let second = first + 1; second < model.faces.length; second += 1) {
        const pair = [model.faces[first]!.id, model.faces[second]!.id] as const;
        if (adjacent.has(`${first}:${second}`)) adjacentPairs.push(pair);
        else nonadjacentPairs.push(pair);
        if (dot3(normals[first]!, normals[second]!) < -(1 - 1e-6)) {
          oppositePairs.push(pair);
        }
      }
    }
    return {
      foldable: true,
      reason: "foldable",
      correspondence: model.faces.map((face, index) => ({
        netFaceId: face.id,
        choiceVertexCycle: cycles[index]!,
        outwardNormal: normals[index]!,
      })),
      adjacentPairs,
      oppositePairs,
      nonadjacentPairs,
    };
  };

  let rootCandidateCount = -1;
  const searchAssignment = (orderPosition: number): FormFoldAnalysis | null => {
    if (orderPosition === model.order.length) return completeAnalysis();
    const faceIndex = model.order[orderPosition]!;
    const parent = model.parent[faceIndex]!;
    const fixed = new Map<number, number>();
    if (parent !== null) {
      const parentCycle = assignment[parent.face]!;
      const parentSize = parentCycle.length;
      const from = parentCycle[parent.edgeInParent]!;
      const to = parentCycle[(parent.edgeInParent + 1) % parentSize]!;
      const size = model.faces[faceIndex]!.polygon.length;
      // The hinge edge is traversed in opposite directions by its two faces.
      fixed.set(parent.edgeInFace, to);
      fixed.set((parent.edgeInFace + 1) % size, from);
    }
    const candidates = candidateCycles(faceIndex, fixed);
    if (orderPosition === 0) rootCandidateCount = candidates.length;
    for (const cycle of candidates) {
      if (!compatibleWithUsages(faceIndex, cycle)) continue;
      // When drawn faces are supplied, the assignment must reproduce them
      // exactly: each assigned cycle is one drawn face, used once. This is
      // what makes a wrong-adjacency drawing (faces glued differently
      // than the net) un-foldable rather than merely unlabelled.
      let presentedIndex: number | undefined;
      if (presentedFaces !== undefined) {
        presentedIndex = presentedIndexFor(cycle);
        if (presentedIndex === undefined || usedPresented.has(presentedIndex)) continue;
        // Early marking prune: kind/label/anchor identity is already
        // decided by this assignment, so a mismatch cannot be repaired
        // by assigning the remaining faces. (completeAnalysis re-checks
        // as a backstop.)
        const netPattern = model.faces[faceIndex]!.pattern;
        const presented = presentedFaces[presentedIndex]!;
        const choicePattern = presented.pattern;
        let patternOk = true;
        if (netPattern === undefined || choicePattern === undefined) {
          patternOk = netPattern === undefined && choicePattern === undefined;
        } else if (netPattern.kind !== choicePattern.kind
          || netPattern.label !== choicePattern.label) {
          patternOk = false;
        } else {
          const storedIndexByPosition = model.faces[faceIndex]!.storedIndexByPosition;
          const assignedVertexForStored = (storedIndex: number): number =>
            cycle[storedIndexByPosition.indexOf(storedIndex)]!;
          if (netPattern.anchorVertex !== undefined
            || choicePattern.anchorVertex !== undefined) {
            patternOk = netPattern.anchorVertex !== undefined
              && choicePattern.anchorVertex !== undefined
              && assignedVertexForStored(netPattern.anchorVertex)
                === presented.vertexIds[choicePattern.anchorVertex];
          }
          if (patternOk && (netPattern.anchorEdge !== undefined
            || choicePattern.anchorEdge !== undefined)) {
            if (netPattern.anchorEdge === undefined
              || choicePattern.anchorEdge === undefined) {
              patternOk = false;
            } else {
              const size = cycle.length;
              const netPair = [
                assignedVertexForStored(netPattern.anchorEdge),
                assignedVertexForStored((netPattern.anchorEdge + 1) % size),
              ].sort((a, b) => a - b).join(",");
              const presentedSize = presented.vertexIds.length;
              const choicePair = [
                presented.vertexIds[choicePattern.anchorEdge]!,
                presented.vertexIds[(choicePattern.anchorEdge + 1) % presentedSize]!,
              ].sort((a, b) => a - b).join(",");
              patternOk = netPair === choicePair;
            }
          }
        }
        if (!patternOk) {
          sawPatternMismatch = true;
          continue;
        }
        assignmentPresented[faceIndex] = presentedIndex;
        usedPresented.add(presentedIndex);
      }
      applyAssignment(faceIndex, cycle);
      const result = searchAssignment(orderPosition + 1);
      if (result !== null) return result;
      undoAssignment(faceIndex, cycle);
      if (presentedIndex !== undefined) {
        assignmentPresented[faceIndex] = null;
        usedPresented.delete(presentedIndex);
      }
    }
    return null;
  };

  const result = searchAssignment(0);
  if (result !== null) return result;
  if (sawPatternMismatch) return rejected("pattern-mismatch");
  return rejected(rootCandidateCount === 0 ? "no-congruent-face" : "no-closed-gluing");
};

/**
 * Builds a reusable solver for one presented net. Building validates the
 * net presentation itself: hinge connections form a tree and each shares
 * exactly one coincident edge segment; any further coincident segment is
 * treated as an additional joined crease.
 */
export const createNetFoldSolver = (net: PresentedFormNet): NetFoldSolver => {
  const model = buildNetModel(net);
  return {
    validNet: model !== null,
    analyze: (choice) => model === null
      ? rejected("malformed-net")
      : analyzeWithModel(model, choice),
  };
};

export const analyzeChoiceFoldability = (
  net: PresentedFormNet,
  choice: PresentedFormChoice,
): FormFoldAnalysis => createNetFoldSolver(net).analyze(choice);

/** Indices of the choices that can be folded from the presented net. */
export const solveFormDevelopmentQuestion = (
  question: PresentedFormQuestion,
): readonly number[] => {
  const solver = createNetFoldSolver(question.prompt.net);
  return question.choices.flatMap((choice, index) =>
    solver.analyze({
      vertices: choice.vertices,
      // Only the drawn cycle and marking are presentation; any face
      // identity a caller attached is deliberately not forwarded.
      presentedFaces: choice.presentedFaces?.map(({ vertexIds, pattern }) => ({
        vertexIds,
        pattern,
      })),
      chirality: choice.chirality,
      viewQuarterTurns: choice.viewQuarterTurns,
    }).foldable ? [index] : []);
};
