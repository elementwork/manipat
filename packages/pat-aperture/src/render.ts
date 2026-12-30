import type { Vec2 } from "@manipat/core";
import type {
  CanonicalSection2D,
  OrthographicView,
  PictorialFaces,
} from "@manipat/geometry";
import { svgDocument, svgLine, svgPolygon } from "@manipat/svg";

export type ApertureViewBox = readonly [number, number, number, number];

/**
 * Display-scale contract for one Aperture question (audit P0-4):
 *
 * - Every SVG in the question (pictorial prompt and all five choices) uses
 *   model units as SVG user units: `data-display-scale="1"` means
 *   1 SVG unit = 1 model unit, with no per-figure renormalization.
 * - Every SVG shares the identical square viewBox (same origin and size),
 *   computed once from the pictorial and all choice bounds.
 * - A layout (exam HTML) therefore preserves the true relative scale iff it
 *   renders all SVGs of the question at the same CSS width (height follows
 *   from the shared aspect ratio). Rendering the prompt larger than the
 *   choices would reintroduce the scale mismatch this contract removes.
 */
export const APERTURE_DISPLAY_SCALE = 1;

const displayScaleAttributes = {
  "data-display-scale": APERTURE_DISPLAY_SCALE,
} as const;

/** Parses the root viewBox of a rendered SVG; null when absent/malformed. */
export const parseSvgViewBox = (svg: string): ApertureViewBox | null => {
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

interface Bounds2D {
  readonly min: Vec2;
  readonly max: Vec2;
}

/**
 * One square viewBox covering the pictorial and every choice silhouette, so
 * prompt and choices share a single model-unit-to-display scale.
 */
export const sharedApertureViewBox = (
  sections: readonly CanonicalSection2D[],
  extraBounds: readonly Bounds2D[] = [],
  padding = 8,
): ApertureViewBox => {
  const extentOf = (bounds: Bounds2D): number => Math.max(
    Math.abs(bounds.min[0]),
    Math.abs(bounds.min[1]),
    Math.abs(bounds.max[0]),
    Math.abs(bounds.max[1]),
  );
  const maximum = Math.max(
    0,
    ...sections.map((section) => extentOf(section.bounds)),
    ...extraBounds.map(extentOf),
  ) + padding;
  return [-maximum, -maximum, maximum * 2, maximum * 2];
};

export const renderApertureChoice = (
  section: CanonicalSection2D,
  viewBox: ApertureViewBox,
  label: string,
): string => {
  // One outline per disjoint component; a multi-component silhouette is a
  // multi-block opening and every block must be drawn (audit P0-9).
  const outlines = section.polygons.map((polygon, index) => {
    const displayPolygon = polygon.map(([x, y]): Vec2 => [x, -y]);
    return svgPolygon(displayPolygon, {
      class: "aperture-outline",
      "data-component-index": index,
      fill: "white",
      stroke: "black",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": 1.5,
    });
  });

  return svgDocument({
    viewBox,
    title: `Aperture choice ${label}`,
    description: "Exact-scale opening silhouette",
    attributes: displayScaleAttributes,
    children: outlines,
  });
};

const shadeFill = (shade: number): string => {
  const gray = Math.round(255 - Math.max(0, Math.min(1, shade)) * 150);
  return `rgb(${gray},${gray},${gray})`;
};

export interface AperturePictorialRenderOptions {
  /** Shaded front-facing faces; omit only for legacy wireframe previews. */
  readonly faces?: PictorialFaces;
  /** Shared question viewBox; defaults to the pictorial's own extent. */
  readonly viewBox?: ApertureViewBox;
}

/**
 * Pictorial prompt: Lambertian-shaded faces (painter's order) under the
 * visible-edge line art, removing the pure-wireframe Necker ambiguity
 * (audit P0-3). Coordinates stay in model units at the shared display scale.
 */
export const renderAperturePictorial = (
  view: OrthographicView,
  options: AperturePictorialRenderOptions = {},
): string => {
  const extent = Math.max(
    Math.abs(view.bounds.min[0]), Math.abs(view.bounds.min[1]),
    Math.abs(view.bounds.max[0]), Math.abs(view.bounds.max[1]),
  ) + 8;
  const viewBox = options.viewBox ?? [-extent, -extent, extent * 2, extent * 2];
  const shadedFaces = (options.faces?.faces ?? []).map((face) => {
    const fill = shadeFill(face.shade);
    return svgPolygon(face.polygon.map(([x, y]): Vec2 => [x, -y]), {
      class: "pictorial-face",
      "data-face-id": face.faceId,
      fill,
      stroke: fill,
      "stroke-linejoin": "round",
      "stroke-width": 0.75,
    });
  });
  return svgDocument({
    viewBox,
    title: "Aperture object",
    description: "Shaded isometric drawing of the object to pass through an opening",
    attributes: displayScaleAttributes,
    children: [
      ...shadedFaces,
      ...view.visible.map(({ a, b }, index) => svgLine([a[0], -a[1]], [b[0], -b[1]], {
        "data-edge-id": `visible-${index}`,
        stroke: "black",
        "stroke-linecap": "round",
        "stroke-width": 1.5,
      })),
    ],
  });
};
