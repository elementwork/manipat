import type { OrthographicView } from "@manipat/geometry";
import { svgDocument, svgLine } from "@manipat/svg";

export type TfeViewBox = readonly [number, number, number, number];

/**
 * Display-scale contract for one TFE question (audit P0-4):
 *
 * - Given views and all four choices use model units as SVG user units:
 *   `data-display-scale="1"` means 1 SVG unit = 1 model unit, with no
 *   per-figure renormalization, so width/depth/height correspondence between
 *   views is directly comparable on the page (Research §6.3).
 * - Every SVG in the question shares the identical square viewBox, computed
 *   once from the given views and all choices together.
 * - A layout (exam HTML) preserves the true relative scale iff it renders
 *   all SVGs of the question at the same CSS width (height follows from the
 *   shared aspect ratio).
 */
export const TFE_DISPLAY_SCALE = 1;

/** Parses the root viewBox of a rendered SVG; null when absent/malformed. */
export const parseSvgViewBox = (svg: string): TfeViewBox | null => {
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

export const sharedTfeViewBox = (
  views: readonly OrthographicView[],
  padding = 8,
): TfeViewBox => {
  const extent = views.reduce((maximum, view) => Math.max(
    maximum,
    Math.abs(view.bounds.min[0]),
    Math.abs(view.bounds.min[1]),
    Math.abs(view.bounds.max[0]),
    Math.abs(view.bounds.max[1]),
  ), 0) + padding;
  return [-extent, -extent, extent * 2, extent * 2];
};

export const renderTfeView = (
  view: OrthographicView,
  viewBox: TfeViewBox,
  title: string,
): string => svgDocument({
  viewBox,
  title,
  description: "Orthographic view with solid visible edges and dashed hidden edges",
  attributes: { "data-display-scale": TFE_DISPLAY_SCALE },
  children: [
    ...view.hidden.map(({ a, b }, index) => svgLine([a[0], -a[1]], [b[0], -b[1]], {
      class: "hidden-edge",
      "data-edge-id": `hidden-${index}`,
      stroke: "black",
      "stroke-dasharray": "4 3",
      "stroke-linecap": "round",
      "stroke-width": 1.2,
    })),
    ...view.visible.map(({ a, b }, index) => svgLine([a[0], -a[1]], [b[0], -b[1]], {
      class: "visible-edge",
      "data-edge-id": `visible-${index}`,
      stroke: "black",
      "stroke-linecap": "round",
      "stroke-width": 1.5,
    })),
  ],
});
