import type { Vec2 } from "@manipat/core";
import { svgDocument, svgPolyline, svgText } from "@manipat/svg";
import type { AngleItem } from "./types.js";

/**
 * Prompt layout, in model units. The four vertices sit in a single row of
 * 108-unit cells (centres 108 apart) and ray lengths are at most 48, so each
 * angle's rendered bounding box stays inside its own cell with at least
 * 108 / 2 - 48 = 6 model units of horizontal clearance from the cell edge.
 * Adjacent bounding boxes are therefore disjoint and rays of different angles
 * cannot cross, for every rotation and ray length the generator can emit.
 * The previous layout (centres 164 render units apart, rays up to 154 render
 * units long) let neighbouring angles overlap and cross.
 */
export const ANGLE_ITEM_CENTERS: readonly Vec2[] = [
  [54, 54],
  [162, 54],
  [270, 54],
  [378, 54],
];

/** Uniform model-to-render scale; a uniform scale preserves every angle. */
export const ANGLE_RENDER_SCALE = 1.9;

/** Fixed viewBox (820.8 x 216 render units) so prompt size never drifts. */
export const ANGLE_PROMPT_VIEW_BOX: readonly [number, number, number, number] = [
  0,
  0,
  432 * ANGLE_RENDER_SCALE,
  216,
];

const LABEL_Y = 210;

export interface RenderedAngleItem {
  readonly item: AngleItem;
  readonly vertex: Vec2;
  readonly rayA: Vec2;
  readonly rayB: Vec2;
  readonly bounds: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
}

const scalePoint = ([x, y]: Vec2): Vec2 => [x * ANGLE_RENDER_SCALE, y * ANGLE_RENDER_SCALE];

/** The exact render-space geometry that `renderAnglePrompt` draws. */
export const renderedAngleItems = (
  items: readonly AngleItem[],
): readonly RenderedAngleItem[] => items.map((item) => {
  const vertex = scalePoint(item.vertex);
  const rayA = scalePoint(item.rayA);
  const rayB = scalePoint(item.rayB);
  const points = [vertex, rayA, rayB];
  return {
    item,
    vertex,
    rayA,
    rayB,
    bounds: {
      minX: Math.min(...points.map(([x]) => x)),
      minY: Math.min(...points.map(([, y]) => y)),
      maxX: Math.max(...points.map(([x]) => x)),
      maxY: Math.max(...points.map(([, y]) => y)),
    },
  };
});

const orientation = (a: Vec2, b: Vec2, c: Vec2): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

const onSegment = (a: Vec2, b: Vec2, point: Vec2): boolean =>
  point[0] >= Math.min(a[0], b[0]) && point[0] <= Math.max(a[0], b[0])
  && point[1] >= Math.min(a[1], b[1]) && point[1] <= Math.max(a[1], b[1]);

/** True when the closed segments share any point, including touching. */
export const segmentsIntersect = (
  firstStart: Vec2,
  firstEnd: Vec2,
  secondStart: Vec2,
  secondEnd: Vec2,
): boolean => {
  const epsilon = 1e-9;
  const d1 = orientation(secondStart, secondEnd, firstStart);
  const d2 = orientation(secondStart, secondEnd, firstEnd);
  const d3 = orientation(firstStart, firstEnd, secondStart);
  const d4 = orientation(firstStart, firstEnd, secondEnd);
  if (((d1 > epsilon && d2 < -epsilon) || (d1 < -epsilon && d2 > epsilon))
    && ((d3 > epsilon && d4 < -epsilon) || (d3 < -epsilon && d4 > epsilon))) {
    return true;
  }
  return (Math.abs(d1) <= epsilon && onSegment(secondStart, secondEnd, firstStart))
    || (Math.abs(d2) <= epsilon && onSegment(secondStart, secondEnd, firstEnd))
    || (Math.abs(d3) <= epsilon && onSegment(firstStart, firstEnd, secondStart))
    || (Math.abs(d4) <= epsilon && onSegment(firstStart, firstEnd, secondEnd));
};

const boundsOverlap = (
  first: RenderedAngleItem["bounds"],
  second: RenderedAngleItem["bounds"],
): boolean => first.minX < second.maxX && second.minX < first.maxX
  && first.minY < second.maxY && second.minY < first.maxY;

/**
 * Layout isolation guarantee: every angle lies inside the prompt viewBox, no
 * two angles' bounding boxes overlap, and no ray segment of one angle
 * intersects a ray segment of another.
 */
export const angleLayoutIsIsolated = (items: readonly AngleItem[]): boolean => {
  const rendered = renderedAngleItems(items);
  const [viewMinX, viewMinY, viewWidth, viewHeight] = ANGLE_PROMPT_VIEW_BOX;
  if (rendered.some(({ bounds }) => bounds.minX < viewMinX
    || bounds.minY < viewMinY
    || bounds.maxX > viewMinX + viewWidth
    || bounds.maxY > viewMinY + viewHeight)) {
    return false;
  }
  for (let index = 0; index < rendered.length; index += 1) {
    for (let other = index + 1; other < rendered.length; other += 1) {
      const first = rendered[index]!;
      const second = rendered[other]!;
      if (boundsOverlap(first.bounds, second.bounds)) return false;
      const firstSegments: readonly (readonly [Vec2, Vec2])[] = [
        [first.vertex, first.rayA],
        [first.vertex, first.rayB],
      ];
      const secondSegments: readonly (readonly [Vec2, Vec2])[] = [
        [second.vertex, second.rayA],
        [second.vertex, second.rayB],
      ];
      for (const [firstStart, firstEnd] of firstSegments) {
        for (const [secondStart, secondEnd] of secondSegments) {
          if (segmentsIntersect(firstStart, firstEnd, secondStart, secondEnd)) return false;
        }
      }
    }
  }
  return true;
};

/** Render printable DAT-style angle discrimination line art. */
export const renderAnglePrompt = (items: readonly AngleItem[]): string => {
  const rendered = renderedAngleItems(items);
  return svgDocument({
    viewBox: [...ANGLE_PROMPT_VIEW_BOX],
    title: "Angle discrimination question",
    description: "Rank the four labeled angles from smallest to largest",
    children: rendered.flatMap(({ item, vertex, rayA, rayB }) => [
      svgPolyline([rayA, vertex, rayB], {
        fill: "none",
        stroke: "#231f20",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "stroke-width": 2,
      }),
      svgText([vertex[0], LABEL_Y], String(item.id), {
        "font-family": "ArialMT, Arial, sans-serif",
        "font-size": 17,
        "text-anchor": "middle",
      }),
    ]),
  });
};
