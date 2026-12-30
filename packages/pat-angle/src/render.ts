import type { Vec2 } from "@manipat/core";
import { svgDocument, svgPolyline, svgText } from "@manipat/svg";
import type { AngleItem } from "./types.js";

/** Render printable DAT-style angle discrimination line art. */
export const renderAnglePrompt = (items: readonly AngleItem[]): string => {
  // Fit each pair by a single similarity transform, with a reserved label row.
  const rendered = items.map((item, index) => {
    const x = 102.5 + index * 205;
    const points = [item.vertex, item.rayA, item.rayB];
    const xs = points.map(p => p[0]);
    const ys = points.map(p => p[1]);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    const scale = Math.min(4, 180 / w, 184 / h);
    const fit = ([u, v]: Vec2): Vec2 => [
      x + (u - Math.min(...xs) - w / 2) * scale,
      102 + (v - Math.min(...ys) - h / 2) * scale,
    ];
    return { item, center: fit(item.vertex), a: fit(item.rayA), b: fit(item.rayB), x };
  });
  return svgDocument({
    viewBox: [0, 0, 820, 230],
    title: "Angle discrimination question",
    description: "Rank the four labeled angles from smallest to largest",
    children: rendered.flatMap(({ item, center, a, b, x }) => [
      svgPolyline([a, center, b], {
        fill: "none",
        stroke: "#231f20",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "stroke-width": 2,
      }),
      svgText([x, 222], String(item.id), {
        "font-family": "ArialMT, Arial, sans-serif",
        "text-anchor": "middle",
        "font-size": 20,
      }),
    ]),
  });
};
