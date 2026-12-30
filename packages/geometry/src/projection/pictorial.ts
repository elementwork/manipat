import { dot3, type Vec2, type Vec3 } from "@manipat/core";
import type { CanonicalMesh } from "../kernel/types.js";
import { extractLogicalTopology } from "../topology/logical-edges.js";
import type { ProjectionFrame } from "./frames.js";

export interface PictorialFace {
  readonly faceId: string;
  /** Projected triangle in model units (imageRight/imageUp coordinates). */
  readonly polygon: readonly Vec2[];
  readonly normal: Vec3;
  /**
   * Lambertian shade in [0, 1]: 1 is fully lit. Renderers map this to a gray
   * fill so adjacent faces read as distinct planes instead of a Necker-
   * ambiguous wireframe (audit P0-3; Spec §16.2 minimal shading).
   */
  readonly shade: number;
  /** Mean depth along viewDirection; larger is farther from the camera. */
  readonly depth: number;
}

export interface PictorialFaces {
  /** Front-facing triangles sorted far-to-near for painter's-algorithm fill. */
  readonly faces: readonly PictorialFace[];
  readonly bounds: { readonly min: Vec2; readonly max: Vec2 };
  /** Total projected area of front-facing triangles, in square model units. */
  readonly projectedArea: number;
}

/**
 * Fixed light direction (pointing from the surface toward the light), chosen
 * up-left of the canonical pictorial camera at (-1,-1,+1) so the three
 * principal visible orientations (+Z top, -X, -Y) receive clearly different
 * shades and curved facets shade as a gradient.
 */
const LIGHT_DIRECTION: Vec3 = (() => {
  const raw: Vec3 = [-0.45, -0.3, 0.84];
  const length = Math.hypot(raw[0], raw[1], raw[2]);
  return [raw[0] / length, raw[1] / length, raw[2] / length];
})();

const AMBIENT = 0.22;

const meshVertex = (mesh: CanonicalMesh, index: number): Vec3 => {
  const offset = index * 3;
  return [mesh.positions[offset] ?? 0, mesh.positions[offset + 1] ?? 0, mesh.positions[offset + 2] ?? 0];
};

const projectPoint = (point: Vec3, frame: ProjectionFrame): Vec2 => [
  dot3(point, frame.imageRight),
  dot3(point, frame.imageUp),
];

/**
 * Builds shaded pictorial face triangles for a mesh in the given frame.
 *
 * Only front-facing logical faces (normal toward the camera, i.e.
 * dot(normal, viewDirection) < 0) are emitted, one polygon per mesh triangle
 * so concave faces fill correctly. Sorting far-to-near lets a plain SVG
 * painter's algorithm approximate occlusion; the visible-edge line art is
 * drawn on top by the caller. This is presentation geometry only — solvers
 * must never derive correctness from it.
 */
export const createPictorialFaces = (
  mesh: CanonicalMesh,
  frame: ProjectionFrame,
): PictorialFaces => {
  const topology = extractLogicalTopology(mesh);
  const faces: PictorialFace[] = [];
  let projectedArea = 0;
  for (const face of topology.faces) {
    // Back-facing and exactly edge-on faces contribute no visible surface.
    if (dot3(face.normal, frame.viewDirection) >= -1e-9) continue;
    const diffuse = Math.max(0, dot3(face.normal, LIGHT_DIRECTION));
    const shade = AMBIENT + (1 - AMBIENT) * diffuse;
    for (const triangleId of face.triangleIds) {
      const offset = triangleId * 3;
      const ai = mesh.indices[offset];
      const bi = mesh.indices[offset + 1];
      const ci = mesh.indices[offset + 2];
      if (ai === undefined || bi === undefined || ci === undefined) continue;
      const vertices = [meshVertex(mesh, ai), meshVertex(mesh, bi), meshVertex(mesh, ci)];
      const polygon = vertices.map((vertex) => projectPoint(vertex, frame));
      const [p0, p1, p2] = polygon;
      if (p0 === undefined || p1 === undefined || p2 === undefined) continue;
      const area = Math.abs(
        (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]),
      ) / 2;
      if (area <= 1e-9) continue;
      projectedArea += area;
      const depth = vertices.reduce(
        (sum, vertex) => sum + dot3(vertex, frame.viewDirection),
        0,
      ) / vertices.length;
      faces.push({ faceId: face.id, polygon, normal: face.normal, shade, depth });
    }
  }
  faces.sort((a, b) => b.depth - a.depth);
  const points = faces.flatMap(({ polygon }) => polygon);
  const bounds = points.length === 0
    ? { min: [0, 0] as Vec2, max: [0, 0] as Vec2 }
    : {
      min: [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y))] as Vec2,
      max: [Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))] as Vec2,
    };
  return { faces, bounds, projectedArea };
};
