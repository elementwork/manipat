import type { Vec2, Vec3 } from "@manipat/core";
import {
  svgDocument,
  svgPolygon,
  svgText,
  type SvgElement,
} from "@manipat/svg";
import { faceCentroid, faceInradius, faceOutwardNormal } from "./patterns.js";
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

/**
 * Face-local pattern rendering (batch 4).
 *
 * Every marking is drawn from a face-local frame — origin at the face
 * centroid, `axis` pointing from the centroid toward the pattern's anchor
 * vertex/edge, `perp` the in-plane perpendicular (normal × axis on the
 * folded solid; the matching screen rotation on the net), oriented so
 * axis x perp is positive in screen coordinates and label glyphs read
 * correctly from the printed side. Pattern artwork is defined once in local (s, t) model
 * coordinates and mapped through the frame: on the net the frame is a
 * rigid screen basis, on a folded choice it is the isometric projection
 * of the 3D frame, so the marking foreshortens and rotates exactly with
 * its face. No pattern geometry is ever defined in screen space, which
 * was the pre-batch-4 defect that made marking direction meaningless.
 */
interface FaceLocalFrame {
  readonly origin: Vec2;
  /** Screen vector per model unit along the anchor direction. */
  readonly axis: Vec2;
  /** Screen vector per model unit along normal × axis. */
  readonly perp: Vec2;
  readonly inradius: number;
  readonly circumradius: number;
  readonly anchorDistance: number;
}

const localPoint = (frame: FaceLocalFrame, s: number, t: number): Vec2 => [
  frame.origin[0] + s * frame.axis[0] + t * frame.perp[0],
  frame.origin[1] + s * frame.axis[1] + t * frame.perp[1],
];

const signedArea2 = (polygon: readonly Vec2[]): number =>
  polygon.reduce((sum, [x1, y1], index) => {
    const [x2, y2] = polygon[(index + 1) % polygon.length] ?? [x1, y1];
    return sum + x1 * y2 - x2 * y1;
  }, 0) / 2;

/**
 * Sutherland–Hodgman clip of a (possibly concave) subject polygon against
 * a convex clip polygon. Pattern regions are convex in face-local
 * coordinates and stay convex under the frame's affine map, so shading
 * and stripes are clipped to the true face outline even on concave faces.
 */
export const clipPolygonToConvex = (
  subject: readonly Vec2[],
  clip: readonly Vec2[],
): readonly Vec2[] => {
  if (subject.length === 0 || clip.length < 3) return [];
  const orientation = signedArea2(clip) >= 0 ? 1 : -1;
  let output: Vec2[] = [...subject];
  for (let edge = 0; edge < clip.length && output.length > 0; edge += 1) {
    const a = clip[edge]!;
    const b = clip[(edge + 1) % clip.length]!;
    const side = (point: Vec2): number =>
      orientation * ((b[0] - a[0]) * (point[1] - a[1])
        - (b[1] - a[1]) * (point[0] - a[0]));
    const input = output;
    output = [];
    for (let index = 0; index < input.length; index += 1) {
      const current = input[index]!;
      const previous = input[(index + input.length - 1) % input.length]!;
      const currentSide = side(current);
      const previousSide = side(previous);
      const currentInside = currentSide >= -1e-12;
      const previousInside = previousSide >= -1e-12;
      if (currentInside !== previousInside) {
        const fraction = previousSide / (previousSide - currentSide);
        output.push([
          previous[0] + (current[0] - previous[0]) * fraction,
          previous[1] + (current[1] - previous[1]) * fraction,
        ]);
      }
      if (currentInside) output.push(current);
    }
  }
  return output;
};

/** Intersection area of a subject polygon with a convex polygon. */
export const polygonIntersectionArea = (
  subject: readonly Vec2[],
  convex: readonly Vec2[],
): number => Math.abs(signedArea2(clipPolygonToConvex(subject, convex)));

const PATTERN_FILL = "#111111";
const SHADED_FILL = "#6f6f6f";

const patternElements = (
  polygon: readonly Vec2[],
  pattern: FacePattern | undefined,
  frame: FaceLocalFrame,
): readonly SvgElement[] => {
  if (pattern === undefined) return [];
  const reach = frame.circumradius * 1.25 + 0.01;
  const clippedRegion = (
    corners: readonly (readonly [number, number])[],
    fill: string,
  ): readonly SvgElement[] => {
    const region = corners.map(([s, t]) => localPoint(frame, s, t));
    const clipped = clipPolygonToConvex(polygon, region);
    if (clipped.length < 3) return [];
    return [svgPolygon(clipped, { fill, stroke: "none" })];
  };
  switch (pattern.kind) {
    case "shaded":
      return [svgPolygon(polygon, { fill: SHADED_FILL, stroke: "none" })];
    case "half-shaded":
    case "diagonal-shaded":
      // The half of the face on the anchor side of the centroid. Anchored
      // to an edge this is a rectangular half; anchored to a vertex, the
      // triangular half split by the diagonal through the centroid.
      return clippedRegion(
        [[0, -reach], [reach, -reach], [reach, reach], [0, reach]],
        PATTERN_FILL,
      );
    case "stripes": {
      // Graded bands perpendicular to the anchor axis, widening toward
      // the anchor so the direction is readable from the image alone.
      const r = frame.inradius;
      const bands: readonly (readonly [number, number])[] = [
        [0.52 * r, 0.78 * r],
        [0.12 * r, 0.32 * r],
        [-0.24 * r, -0.06 * r],
        [-0.58 * r, -0.46 * r],
      ];
      return bands.flatMap(([from, to]) => clippedRegion(
        [[from, -reach], [to, -reach], [to, reach], [from, reach]],
        PATTERN_FILL,
      ));
    }
    case "dot": {
      const centerS = frame.anchorDistance * 0.45;
      const radius = Math.max(0.05, frame.inradius * 0.2);
      const points = Array.from({ length: 24 }, (_, index): Vec2 => {
        const theta = index * Math.PI * 2 / 24;
        return localPoint(
          frame,
          centerS + Math.cos(theta) * radius,
          Math.sin(theta) * radius,
        );
      });
      return [svgPolygon(points, { fill: PATTERN_FILL, stroke: "none" })];
    }
    case "label": {
      // Glyph top toward the anchor: text x maps to +perp (reading
      // direction), text y maps to -axis (down the glyph). Both frame
      // constructions keep axis x perp positive in screen coordinates,
      // so the matrix determinant is positive and the glyph is
      // affine-foreshortened with its face, never mirrored on a
      // correctly folded solid.
      const [axisX, axisY] = frame.axis;
      const [perpX, perpY] = frame.perp;
      const matrix = [
        perpX, perpY, -axisX, -axisY, frame.origin[0], frame.origin[1],
      ].join(" ");
      return [svgText([0, 0], pattern.label ?? "?", {
        fill: PATTERN_FILL,
        "font-family": "sans-serif",
        "font-size": Math.max(0.14, frame.inradius * 1.45),
        "font-weight": "bold",
        "text-anchor": "middle",
        "dominant-baseline": "central",
        transform: `matrix(${matrix})`,
      })];
    }
    default:
      return pattern.kind satisfies never;
  }
};

const centroid2 = (polygon: readonly Vec2[]): Vec2 => [
  polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length,
  polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length,
];

const inradius2 = (polygon: readonly Vec2[], center: Vec2): number =>
  Math.min(...polygon.map((a, index) => {
    const b = polygon[(index + 1) % polygon.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length <= 1e-12) return Number.POSITIVE_INFINITY;
    return Math.abs((b[0] - a[0]) * (center[1] - a[1])
      - (b[1] - a[1]) * (center[0] - a[0])) / length;
  }));

/** Anchor point (vertex or edge midpoint) of a pattern on a 2D polygon. */
const anchorPoint2 = (
  polygon: readonly Vec2[],
  pattern: FacePattern | undefined,
): Vec2 | undefined => {
  if (pattern?.anchorVertex !== undefined) return polygon[pattern.anchorVertex];
  if (pattern?.anchorEdge !== undefined) {
    const a = polygon[pattern.anchorEdge];
    const b = polygon[(pattern.anchorEdge + 1) % polygon.length];
    if (a === undefined || b === undefined) return undefined;
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  return undefined;
};

/**
 * Net face frame. Perp is the axis rotated counter-clockwise in screen
 * coordinates, matching the folded-choice frame's handedness
 * (axis x perp positive in screen coordinates) so label glyphs read
 * correctly on both figures. All other pattern artwork is symmetric in
 * the perp direction.
 */
const netFaceFrame = (
  polygon: readonly Vec2[],
  pattern: FacePattern | undefined,
): FaceLocalFrame => {
  const origin = centroid2(polygon);
  const anchor = anchorPoint2(polygon, pattern);
  const rawAxis: Vec2 = anchor === undefined
    ? [1, 0]
    : [anchor[0] - origin[0], anchor[1] - origin[1]];
  const anchorDistance = Math.hypot(...rawAxis);
  const axis: Vec2 = anchorDistance <= 1e-12
    ? [1, 0]
    : [rawAxis[0] / anchorDistance, rawAxis[1] / anchorDistance];
  return {
    origin,
    axis,
    perp: [-axis[1], axis[0]],
    inradius: inradius2(polygon, origin),
    circumradius: Math.max(
      ...polygon.map((point) => Math.hypot(point[0] - origin[0], point[1] - origin[1])),
    ),
    anchorDistance,
  };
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
    children: net.faces.flatMap((face) => {
      const pattern = patterns[face.faceId] ?? face.pattern;
      return [
        svgPolygon(face.polygon, {
          fill: "white",
          stroke: "none",
          "data-face-id": face.faceId,
        }),
        ...patternElements(face.polygon, pattern, netFaceFrame(face.polygon, pattern)),
        svgPolygon(face.polygon, {
          fill: "none",
          stroke: "black",
          "stroke-linejoin": "round",
          "stroke-width": 0.045,
        }),
      ];
    }),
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

// Camera sits in the +X,+Y,+Z octant looking toward the origin.
const CAMERA_VECTOR: Vec3 = [1, 1, 1];

export interface VisibleChoiceFace {
  readonly faceId: string;
  readonly polygon: readonly Vec2[];
  readonly depth: number;
  readonly pattern: FacePattern | undefined;
  readonly frame: FaceLocalFrame;
}

interface ChoiceFaceGeometry {
  readonly faceId: string;
  readonly vertexIds: readonly number[];
  readonly pattern: FacePattern | undefined;
  /** Outward normal before presentation transforms, when known exactly. */
  readonly sourceNormal: Vec3 | undefined;
}

const choiceFaceGeometries = (
  polyhedron: LogicalPolyhedron,
  choice: Omit<FormDevelopmentChoice, "svg">,
  sourceVertices: readonly Vec3[],
): readonly ChoiceFaceGeometry[] => {
  if (choice.presentedFaces !== undefined) {
    return choice.presentedFaces.map((face) => ({
      faceId: face.faceId,
      vertexIds: face.vertexIds,
      pattern: face.pattern,
      sourceNormal: faceOutwardNormal(sourceVertices, face.vertexIds),
    }));
  }
  // Legacy choices: prompt topology, markings keyed by face id with
  // anchors indexing into the stored face order.
  return polyhedron.faces.map((face) => ({
    faceId: face.id,
    vertexIds: face.vertexIds,
    pattern: choice.patterns[face.id],
    sourceNormal: undefined,
  }));
};

/**
 * Camera-facing opaque faces in painter order, with face-local pattern
 * frames. When the choice presents its drawn faces, outward normals are
 * transformed exactly from the oriented cycles (correct for concave
 * solids); legacy choices fall back to the centroid heuristic.
 */
export const choiceVisibleFaces = (
  polyhedron: LogicalPolyhedron,
  choice: Omit<FormDevelopmentChoice, "svg">,
): readonly VisibleChoiceFace[] => {
  const sourceVertices = choice.vertices !== undefined && choice.vertices.length === polyhedron.vertices.length
    ? choice.vertices
    : polyhedron.vertices;
  const quarterTurns = choice.viewQuarterTurns ?? 0;
  const present = (vertex: Vec3): Vec3 =>
    rotateForView(transformPoint(vertex, choice.chirality), quarterTurns);
  const transformed = sourceVertices.map(present);
  const solidCenter = center3(transformed);

  return choiceFaceGeometries(polyhedron, choice, sourceVertices).flatMap((face) => {
    const vertices = face.vertexIds.map((id): Vec3 => transformed[id] ?? [0, 0, 0]);
    if (vertices.length < 3) return [];
    let normal: Vec3;
    if (face.sourceNormal !== undefined) {
      normal = present(face.sourceNormal);
      // present() also rotates the vector; the mirror step reflects it,
      // which is exactly how an outward normal transforms.
    } else {
      const a = vertices[0]!;
      const b = vertices[1]!;
      const c = vertices[2]!;
      const raw = cross(subtract(b, a), subtract(c, a));
      normal = dot(raw, subtract(center3(vertices), solidCenter)) >= 0
        ? raw
        : negate(raw);
    }
    if (dot(normal, CAMERA_VECTOR) <= 1e-9) return [];
    const polygon = vertices.map(project);
    const depth = vertices.reduce((sum, [x, y, z]) => sum + x + y + z, 0) / vertices.length;

    const centroid = faceCentroid(transformed, face.vertexIds);
    const anchorVertexId = face.pattern?.anchorVertex !== undefined
      ? face.vertexIds[face.pattern.anchorVertex]
      : undefined;
    const anchorEdgeIds = face.pattern?.anchorEdge !== undefined
      ? [
        face.vertexIds[face.pattern.anchorEdge],
        face.vertexIds[(face.pattern.anchorEdge + 1) % face.vertexIds.length],
      ] as const
      : undefined;
    let anchorPoint: Vec3 | undefined;
    if (anchorVertexId !== undefined) anchorPoint = transformed[anchorVertexId];
    else if (anchorEdgeIds?.[0] !== undefined && anchorEdgeIds[1] !== undefined) {
      const a = transformed[anchorEdgeIds[0]]!;
      const b = transformed[anchorEdgeIds[1]]!;
      anchorPoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    }
    const unitNormalLength = Math.hypot(...normal);
    const unitNormal: Vec3 = unitNormalLength <= 1e-12
      ? [0, 0, 1]
      : [normal[0] / unitNormalLength, normal[1] / unitNormalLength, normal[2] / unitNormalLength];
    const rawAxis = anchorPoint === undefined
      ? cross(unitNormal, [0, 0, 1])
      : subtract(anchorPoint, centroid);
    const anchorDistance = Math.hypot(...rawAxis);
    const axis3: Vec3 = anchorDistance <= 1e-12
      ? [1, 0, 0]
      : [rawAxis[0] / anchorDistance, rawAxis[1] / anchorDistance, rawAxis[2] / anchorDistance];
    const perp3 = cross(unitNormal, axis3);
    const origin = project(centroid);
    const axisEnd = project([
      centroid[0] + axis3[0],
      centroid[1] + axis3[1],
      centroid[2] + axis3[2],
    ]);
    const perpEnd = project([
      centroid[0] + perp3[0],
      centroid[1] + perp3[1],
      centroid[2] + perp3[2],
    ]);
    const frame: FaceLocalFrame = {
      origin,
      axis: [axisEnd[0] - origin[0], axisEnd[1] - origin[1]],
      perp: [perpEnd[0] - origin[0], perpEnd[1] - origin[1]],
      inradius: faceInradius(transformed, face.vertexIds),
      circumradius: Math.max(
        ...vertices.map((vertex) => Math.hypot(...subtract(vertex, centroid))),
      ),
      anchorDistance,
    };
    return [{ faceId: face.faceId, polygon, depth, pattern: face.pattern, frame }];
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
): readonly Vec2[] => choiceVisibleFaces(polyhedron, choice)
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
  const visibleFaces = choiceVisibleFaces(polyhedron, choice);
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
    children: visibleFaces.flatMap(({ faceId, polygon, pattern, frame }) => [
      svgPolygon(polygon, {
        fill: "white",
        stroke: "none",
        "data-face-id": faceId,
      }),
      ...patternElements(polygon, pattern, frame),
      svgPolygon(polygon, {
        fill: "none",
        stroke: "black",
        "stroke-linejoin": "round",
        "stroke-width": 0.05,
      }),
    ]),
  });
};
