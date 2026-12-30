import type { Vec2, Vec3 } from "@manipat/core";
import { svgCircle, svgDocument, svgLine, svgPolygon, type SvgElement } from "@manipat/svg";
import type {
  FacePattern,
  FormDevelopmentChoice,
  LogicalPolyhedron,
  PolyhedronNet,
} from "./types.js";

export type FormViewBox = readonly [number, number, number, number];

/**
 * Display-scale contract for one Form Development question (audit P0-4 /
 * §2.6): the net and all four folded choices share one model-unit-to-display
 * scale.
 *
 * - Net polygons are drawn in model units; folded choices use a true
 *   isometric projection (each principal axis projects to unit length), also
 *   in model units. `data-display-scale="1"` means 1 SVG unit = 1 model unit
 *   on every figure, with no per-figure renormalization.
 * - Every SVG gets a square viewBox of the identical size; only the origin
 *   (translation) differs, centering each figure. The size is driven by the
 *   largest figure (usually the net), so choices are not blown up to fill
 *   their cell — a uniformly scaled wrong solid stays visibly wrong-sized.
 * - A layout (exam HTML) preserves the true relative scale iff it renders
 *   all SVGs of the question at the same CSS width (height follows from the
 *   shared aspect ratio).
 */
export const FORM_DISPLAY_SCALE = 1;

/** Parses the root viewBox of a rendered SVG; null when absent/malformed. */
export const parseSvgViewBox = (svg: string): FormViewBox | null => {
  const match = /viewBox="([^"]+)"/u.exec(svg);
  if (match?.[1] === undefined) return null;
  const values = match[1].trim().split(/\s+/u).map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return null;
  return [values[0]!, values[1]!, values[2]!, values[3]!];
};

/** Parses the declared model-unit-to-SVG-unit scale; null when absent. */
export const parseSvgDisplayScale = (svg: string): number | null => {
  const match = /data-display-scale="([^"]+)"/u.exec(svg);
  if (match?.[1] === undefined) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
};

const centerOf = (polygon: readonly Vec2[]): Vec2 => [
  polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
  polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
];

const extentOf = (polygon: readonly Vec2[]): number => {
  const xs = polygon.map(([x]) => x);
  const ys = polygon.map(([, y]) => y);
  return Math.max(0.12, Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 0.22);
};

const patternElements = (polygon: readonly Vec2[], pattern: FacePattern | undefined): readonly SvgElement[] => {
  if (pattern === undefined) return [];
  const center = centerOf(polygon);
  const extent = extentOf(polygon);
  if (pattern.kind === "dot") {
    return [svgCircle(center, extent * 0.32, { fill: "black", stroke: "black", "stroke-width": 0.025 })];
  }
  if (pattern.kind === "triangle") {
    const angle = pattern.rotationQuarterTurns * Math.PI / 2 - Math.PI / 2;
    const points = Array.from({ length: 3 }, (_, index): Vec2 => {
      const theta = angle + index * (Math.PI * 2 / 3);
      return [center[0] + Math.cos(theta) * extent, center[1] + Math.sin(theta) * extent];
    });
    return [svgPolygon(points, { fill: "black", stroke: "black", "stroke-width": 0.025, "stroke-linejoin": "round" })];
  }
  const theta = pattern.rotationQuarterTurns * Math.PI / 2;
  const dx = Math.cos(theta) * extent;
  const dy = Math.sin(theta) * extent;
  return [svgLine([center[0] - dx, center[1] - dy], [center[0] + dx, center[1] + dy], {
    stroke: "black",
    "stroke-linecap": "round",
    "stroke-width": 0.09,
  })];
};

interface Bounds2D {
  readonly min: Vec2;
  readonly max: Vec2;
}

const boundsOfPoints = (points: readonly Vec2[]): Bounds2D => ({
  min: [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y))],
  max: [Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))],
});

/** All net polygon points in model units, as drawn. */
export const netDisplayPoints = (net: PolyhedronNet): readonly Vec2[] =>
  net.faces.flatMap(({ polygon }) => polygon);

const centeredSquareViewBox = (bounds: Bounds2D, size: number): FormViewBox => {
  const centerX = (bounds.min[0] + bounds.max[0]) / 2;
  const centerY = (bounds.min[1] + bounds.max[1]) / 2;
  return [centerX - size / 2, centerY - size / 2, size, size];
};

export const renderNet = (
  net: PolyhedronNet,
  patterns: Readonly<Record<string, FacePattern>>,
  viewBox?: FormViewBox,
): string => {
  const points = netDisplayPoints(net);
  const bounds = boundsOfPoints(points);
  const fallbackSize = Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
  ) + 0.4;
  return svgDocument({
    viewBox: viewBox ?? centeredSquareViewBox(bounds, fallbackSize),
    title: "Polyhedron net",
    description: "Flat pattern to fold into a three-dimensional form",
    attributes: { "data-display-scale": FORM_DISPLAY_SCALE },
    children: net.faces.flatMap(({ faceId, polygon }) => [
      svgPolygon(polygon, {
        fill: "white",
        stroke: "black",
        "stroke-linejoin": "round",
        "stroke-width": 0.045,
        "data-face-id": faceId,
      }),
      ...patternElements(polygon, patterns[faceId]),
    ]),
  });
};

const transformPoint = ([x, y, z]: Vec3, chirality: FormDevelopmentChoice["chirality"]): Vec3 =>
  chirality === "mirrored" ? [-x, y, z] : [x, y, z];

const rotateForView = ([x, y, z]: Vec3, quarterTurns: 0 | 1 | 2 | 3): Vec3 => {
  switch (quarterTurns) {
    case 0: return [x, y, z];
    case 1: return [-y, x, z];
    case 2: return [-x, -y, z];
    case 3: return [y, -x, z];
    default: return quarterTurns satisfies never;
  }
};

/** The projection's null/view axis is [1,1,1], so depth is x+y+z. */
const project = ([x, y, z]: Vec3): Vec2 => [
  (x - y) * Math.sqrt(3) / 2,
  (x + y) * 0.5 - z,
];

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const negate = ([x, y, z]: Vec3): Vec3 => [-x, -y, -z];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const center3 = (vertices: readonly Vec3[]): Vec3 => [
  vertices.reduce((sum, [x]) => sum + x, 0) / vertices.length,
  vertices.reduce((sum, [, y]) => sum + y, 0) / vertices.length,
  vertices.reduce((sum, [, , z]) => sum + z, 0) / vertices.length,
];

const faceNormal = (vertices: readonly Vec3[]): Vec3 | undefined => {
  const a = vertices[0];
  const b = vertices[1];
  const c = vertices[2];
  if (a === undefined || b === undefined || c === undefined) return undefined;
  return cross(subtract(b, a), subtract(c, a));
};

const outwardFaceNormal = (
  vertices: readonly Vec3[],
  solidCenter: Vec3,
): Vec3 | undefined => {
  const normal = faceNormal(vertices);
  if (normal === undefined) return undefined;
  const faceCenter = center3(vertices);
  return dot(normal, subtract(faceCenter, solidCenter)) >= 0 ? normal : negate(normal);
};

// Camera sits in the +X,+Y,+Z octant looking toward the origin.
const CAMERA_VECTOR: Vec3 = [1, 1, 1];

interface VisibleFace {
  readonly faceId: string;
  readonly polygon: readonly Vec2[];
  readonly depth: number;
}

/**
 * Camera-facing opaque faces in painter order. Face orientation is derived
 * from the solid centroid rather than vertex winding because legacy and
 * generated prism families do not all use the same winding.
 */
const visibleFacesFor = (
  polyhedron: LogicalPolyhedron,
  choice: Omit<FormDevelopmentChoice, "svg">,
): readonly VisibleFace[] => {
  const sourceVertices = choice.vertices !== undefined && choice.vertices.length === polyhedron.vertices.length
    ? choice.vertices
    : polyhedron.vertices;
  const quarterTurns = choice.viewQuarterTurns ?? 0;
  const transformed = sourceVertices.map((vertex) =>
    rotateForView(transformPoint(vertex, choice.chirality), quarterTurns));
  const solidCenter = center3(transformed);

  return polyhedron.faces.flatMap((face) => {
    const vertices = face.vertexIds.map((id): Vec3 => transformed[id] ?? [0, 0, 0]);
    if (vertices.length < 3) return [];
    const normal = outwardFaceNormal(vertices, solidCenter);
    if (normal === undefined || dot(normal, CAMERA_VECTOR) <= 1e-9) return [];
    const polygon = vertices.map(project);
    const depth = vertices.reduce((sum, [x, y, z]) => sum + x + y + z, 0) / vertices.length;
    return [{ faceId: face.id, polygon, depth }];
  }).sort((a, b) => a.depth - b.depth);
};

/**
 * Projected points of the choice's visible faces in model units, as drawn.
 * Exported so the validator can verify the serialized SVG extent against the
 * model instead of trusting the declared scale.
 */
export const foldedChoiceDisplayPoints = (
  polyhedron: LogicalPolyhedron,
  choice: Omit<FormDevelopmentChoice, "svg">,
): readonly Vec2[] => visibleFacesFor(polyhedron, choice)
  .flatMap(({ polygon }) => polygon);

export interface SharedFormViewBoxes {
  readonly net: FormViewBox;
  readonly choices: readonly FormViewBox[];
  /** Common square viewBox size (model units) shared by every figure. */
  readonly size: number;
}

/**
 * Same-size square viewBoxes for the net and every choice; only translation
 * differs between figures, never scale.
 */
export const sharedFormViewBoxes = (
  net: PolyhedronNet,
  polyhedron: LogicalPolyhedron,
  choices: readonly Omit<FormDevelopmentChoice, "svg">[],
  padding = 0.35,
): SharedFormViewBoxes => {
  const netBounds = boundsOfPoints(netDisplayPoints(net));
  const choiceBounds = choices.map((choice) =>
    boundsOfPoints(foldedChoiceDisplayPoints(polyhedron, choice)));
  const size = Math.max(
    netBounds.max[0] - netBounds.min[0],
    netBounds.max[1] - netBounds.min[1],
    ...choiceBounds.flatMap((bounds) => [
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
    ]),
  ) + padding * 2;
  return {
    net: centeredSquareViewBox(netBounds, size),
    choices: choiceBounds.map((bounds) => centeredSquareViewBox(bounds, size)),
    size,
  };
};

/**
 * Render only camera-facing opaque faces, then paint them from far to near.
 * Pass the shared viewBox from sharedFormViewBoxes so the choice is drawn at
 * the same scale as the net and the other choices.
 */
export const renderFoldedChoice = (
  polyhedron: LogicalPolyhedron,
  choice: Omit<FormDevelopmentChoice, "svg">,
  title: string,
  viewBox?: FormViewBox,
): string => {
  const visibleFaces = visibleFacesFor(polyhedron, choice);
  if (visibleFaces.length === 0) throw new Error("Form-development choice has no visible faces");
  const points = visibleFaces.flatMap(({ polygon }) => polygon);
  const bounds = boundsOfPoints(points);
  const fallbackSize = Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
  ) + 0.7;

  return svgDocument({
    viewBox: viewBox ?? centeredSquareViewBox(bounds, fallbackSize),
    title,
    description: "Closed folded solid rendered from camera-facing opaque faces",
    attributes: { "data-display-scale": FORM_DISPLAY_SCALE },
    children: visibleFaces.flatMap(({ faceId, polygon }) => [
      svgPolygon(polygon, {
        fill: "white",
        stroke: "black",
        "stroke-linejoin": "round",
        "stroke-width": 0.05,
        "data-face-id": faceId,
      }),
      ...patternElements(polygon, choice.patterns[faceId]),
    ]),
  });
};
