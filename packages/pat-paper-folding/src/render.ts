import type { Vec2 } from "@manipat/core";
import { svgCircle, svgDocument, svgLine, svgPath, svgPolygon } from "@manipat/svg";
import { foldKindOf } from "./fold.js";
import type { FoldInstruction } from "./types.js";

const ORIGINAL_SQUARE: readonly Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
const PUNCH_RADIUS = 0.16;

const gridLines = () => Array.from({ length: 5 }, (_, index) => [
  svgLine([index, 0], [index, 4], { stroke: "#999", "stroke-width": 0.04 }),
  svgLine([0, index], [4, index], { stroke: "#999", "stroke-width": 0.04 }),
]).flat();

const reflectPoint = (pt: Vec2, linePoint: Vec2, lineDir: Vec2): Vec2 => {
  const dx = pt[0] - linePoint[0];
  const dy = pt[1] - linePoint[1];
  const proj = dx * lineDir[0] + dy * lineDir[1];
  const perpX = dx - proj * lineDir[0];
  const perpY = dy - proj * lineDir[1];
  return [pt[0] - 2 * perpX, pt[1] - 2 * perpY];
};

const clipPolygon = (
  polygon: readonly Vec2[],
  linePoint: Vec2,
  lineDir: Vec2,
  keepPositive: boolean,
): Vec2[] => {
  if (polygon.length < 3) return [];
  const result: Vec2[] = [];
  const normal: Vec2 = [-lineDir[1], lineDir[0]];
  const side = (pt: Vec2): number => {
    const d = (pt[0] - linePoint[0]) * normal[0] + (pt[1] - linePoint[1]) * normal[1];
    return keepPositive ? d : -d;
  };
  for (let i = 0; i < polygon.length; i += 1) {
    const curr = polygon[i]!;
    const next = polygon[(i + 1) % polygon.length]!;
    const currSide = side(curr);
    const nextSide = side(next);
    if (currSide >= -1e-9) {
      result.push(curr);
      if (nextSide < -1e-9) {
        const t = currSide / (currSide - nextSide);
        result.push([curr[0] + t * (next[0] - curr[0]), curr[1] + t * (next[1] - curr[1])]);
      }
    } else if (nextSide >= -1e-9) {
      const t = currSide / (currSide - nextSide);
      result.push([curr[0] + t * (next[0] - curr[0]), curr[1] + t * (next[1] - curr[1])]);
    }
  }
  return result;
};

const polygonArea = (polygon: readonly Vec2[]): number => Math.abs(polygon.reduce((sum, point, index) => {
  const next = polygon[(index + 1) % polygon.length];
  return next === undefined ? sum : sum + point[0] * next[1] - next[0] * point[1];
}, 0) / 2);

const usable = (polygon: readonly Vec2[]): boolean =>
  polygon.length >= 3 && polygonArea(polygon) > 1e-6;

export interface PaperVisualPanel {
  readonly polygon: readonly Vec2[];
  /**
   * Stack rank of this piece: pieces created by the most recent fold carry
   * the highest rank (the flap on top of the stack). A peel-back fold moves
   * only the highest-rank pieces, mirroring the top-layer cell semantics.
   */
  readonly depth: number;
}

export interface PaperVisualFoldTransition {
  readonly foldId: string;
  readonly line: {
    readonly point: Vec2;
    readonly unitDirection: Vec2;
  };
  readonly stationaryPolygons: readonly (readonly Vec2[])[];
  /** Moving polygons are recorded before reflection so the browser can animate the hinge. */
  readonly movingPolygons: readonly (readonly Vec2[])[];
}

/**
 * Clip a polygon to the fold's moving region: the moving side of the line,
 * intersected with the crease-segment slab when the fold has an extent
 * (partial fold). With `invert`, clip to the complement decomposition
 * instead: the stationary side, plus the moving side outside the segment.
 */
const clipToMovingRegion = (
  polygon: readonly Vec2[],
  fold: FoldInstruction,
): Vec2[] => {
  const { point, unitDirection } = fold.line;
  let result = clipPolygon(polygon, point, unitDirection, fold.movingSide === 1);
  if (fold.extent !== undefined && result.length >= 3) {
    // Slab boundaries are perpendicular to the crease at extent.min/max.
    const slabDir: Vec2 = [unitDirection[1], -unitDirection[0]];
    const minPoint: Vec2 = [
      point[0] + fold.extent.min * unitDirection[0],
      point[1] + fold.extent.min * unitDirection[1],
    ];
    const maxPoint: Vec2 = [
      point[0] + fold.extent.max * unitDirection[0],
      point[1] + fold.extent.max * unitDirection[1],
    ];
    result = clipPolygon(result, minPoint, slabDir, true);
    result = clipPolygon(result, maxPoint, slabDir, false);
  }
  return result;
};

const clipToStationaryRegion = (
  polygon: readonly Vec2[],
  fold: FoldInstruction,
): readonly Vec2[][] => {
  const { point, unitDirection } = fold.line;
  const pieces: Vec2[][] = [
    clipPolygon(polygon, point, unitDirection, fold.movingSide !== 1),
  ];
  if (fold.extent !== undefined) {
    const movingSide = clipPolygon(polygon, point, unitDirection, fold.movingSide === 1);
    const slabDir: Vec2 = [unitDirection[1], -unitDirection[0]];
    const minPoint: Vec2 = [
      point[0] + fold.extent.min * unitDirection[0],
      point[1] + fold.extent.min * unitDirection[1],
    ];
    const maxPoint: Vec2 = [
      point[0] + fold.extent.max * unitDirection[0],
      point[1] + fold.extent.max * unitDirection[1],
    ];
    pieces.push(clipPolygon(movingSide, minPoint, slabDir, false));
    pieces.push(clipPolygon(movingSide, maxPoint, slabDir, true));
  }
  return pieces.filter(usable);
};

const splitVisualFold = (
  panels: readonly PaperVisualPanel[],
  fold: FoldInstruction,
  foldIndex: number,
): {
  readonly stationary: readonly PaperVisualPanel[];
  readonly moving: readonly PaperVisualPanel[];
} => {
  const peelBack = foldKindOf(fold) === "peel-back";
  const topDepth = Math.max(...panels.map(({ depth }) => depth));
  const stationary: PaperVisualPanel[] = [];
  const moving: PaperVisualPanel[] = [];
  for (const panel of panels) {
    // Peel-back moves only the flap on top of the stack (highest rank, and
    // only once an earlier fold has created a flap); every other piece —
    // including the layers directly underneath the flap — stays put.
    const eligible = !peelBack || (foldIndex > 0 && panel.depth === topDepth);
    if (!eligible) {
      stationary.push(panel);
      continue;
    }
    for (const piece of clipToStationaryRegion(panel.polygon, fold)) {
      stationary.push({ polygon: piece, depth: panel.depth });
    }
    const movingPolygon = clipToMovingRegion(panel.polygon, fold);
    if (usable(movingPolygon)) moving.push({ polygon: movingPolygon, depth: panel.depth });
  }
  return { stationary, moving };
};

/** Apply one visual fold while preserving panel boundaries and layer order. */
const applyVisualFold = (
  panels: readonly PaperVisualPanel[],
  fold: FoldInstruction,
  foldIndex: number,
): readonly PaperVisualPanel[] => {
  const { stationary, moving } = splitVisualFold(panels, fold, foldIndex);
  const topDepth = Math.max(...panels.map(({ depth }) => depth));
  const reflected = moving.map(({ polygon }): PaperVisualPanel => ({
    polygon: polygon.map((point) => reflectPoint(point, fold.line.point, fold.line.unitDirection)),
    depth: topDepth + 1,
  }));
  // Keep every layer piece (identical polygons included): a later peel-back
  // needs the piece underneath the flap to still be there. Drawing order is
  // bottom-to-top so the flap outline stays visible.
  return [...stationary, ...reflected.reverse()]
    .sort((a, b) => a.depth - b.depth);
};

/**
 * Return deterministic panel geometry for every forward fold. This is a visual
 * projection of the canonical fold program, not a separate folding solver.
 */
export const buildPaperVisualFoldTransitions = (
  folds: readonly FoldInstruction[],
): readonly PaperVisualFoldTransition[] => {
  let panels: readonly PaperVisualPanel[] = [{ polygon: ORIGINAL_SQUARE, depth: 0 }];
  const result: PaperVisualFoldTransition[] = [];
  folds.forEach((fold, foldIndex) => {
    const { stationary, moving } = splitVisualFold(panels, fold, foldIndex);
    result.push({
      foldId: fold.id,
      line: { point: fold.line.point, unitDirection: fold.line.unitDirection },
      stationaryPolygons: stationary.map(({ polygon }) => polygon),
      movingPolygons: moving.map(({ polygon }) => polygon),
    });
    panels = applyVisualFold(panels, fold, foldIndex);
  });
  return result;
};

const visualPanelCache = new WeakMap<
  readonly FoldInstruction[],
  Map<number, readonly PaperVisualPanel[]>
>();

/** Compute the folded-paper panel stack after N completed folds. */
export const computeVisualPanels = (
  folds: readonly FoldInstruction[],
  completedFoldCount: number,
): readonly PaperVisualPanel[] => {
  const cached = visualPanelCache.get(folds)?.get(completedFoldCount);
  if (cached !== undefined) return cached;
  let panels: readonly PaperVisualPanel[] = [{ polygon: ORIGINAL_SQUARE, depth: 0 }];
  for (let index = 0; index < completedFoldCount; index += 1) {
    const fold = folds[index];
    if (fold !== undefined) panels = applyVisualFold(panels, fold, index);
  }
  const byCount = visualPanelCache.get(folds)
    ?? new Map<number, readonly PaperVisualPanel[]>();
  byCount.set(completedFoldCount, panels);
  visualPanelCache.set(folds, byCount);
  return panels;
};

const pointOnSegment = (point: Vec2, a: Vec2, b: Vec2): boolean => {
  const cross = (point[0] - a[0]) * (b[1] - a[1]) - (point[1] - a[1]) * (b[0] - a[0]);
  if (Math.abs(cross) > 1e-9) return false;
  const dot = (point[0] - a[0]) * (point[0] - b[0])
    + (point[1] - a[1]) * (point[1] - b[1]);
  return dot <= 1e-9;
};

const pointOnPolygonBoundary = (point: Vec2, polygon: readonly Vec2[]): boolean =>
  polygon.some((vertex, index) =>
    pointOnSegment(point, vertex, polygon[(index + 1) % polygon.length]!));

const pointStrictlyInPolygon = (point: Vec2, polygon: readonly Vec2[]): boolean => {
  if (pointOnPolygonBoundary(point, polygon)) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if ((yi > point[1]) !== (yj > point[1])
      && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

/**
 * Classify a punch against the fully folded footprint: `"half-hole"` when it
 * is centered exactly on a fold line that forms part of the folded edge (so
 * only a half-circle is punched while folded and unfolding mirror-completes
 * it), otherwise `"full"`.
 */
// Classification is called repeatedly for the same fold program (candidate
// search, rendering, validation); cache per fold-program array identity.
const classifyCache = new WeakMap<
  readonly FoldInstruction[],
  Map<string, "full" | "half-hole">
>();

export const classifyPunch = (
  folds: readonly FoldInstruction[],
  point: Vec2,
): "full" | "half-hole" => {
  const cacheKey = `${point[0]},${point[1]}`;
  const cached = classifyCache.get(folds)?.get(cacheKey);
  if (cached !== undefined) return cached;
  const result = classifyPunchUncached(folds, point);
  const byPoint = classifyCache.get(folds) ?? new Map<string, "full" | "half-hole">();
  byPoint.set(cacheKey, result);
  classifyCache.set(folds, byPoint);
  return result;
};

const classifyPunchUncached = (
  folds: readonly FoldInstruction[],
  point: Vec2,
): "full" | "half-hole" => {
  const containing = folds.filter(({ line }) => Math.abs(
    line.unitDirection[0] * (point[1] - line.point[1])
    - line.unitDirection[1] * (point[0] - line.point[0]),
  ) <= 1e-9);
  if (containing.length === 0) return "full";
  const panels = computeVisualPanels(folds, folds.length);
  const insideFootprint = (probe: Vec2): boolean => panels.some(({ polygon }) =>
    pointStrictlyInPolygon(probe, polygon) || pointOnPolygonBoundary(probe, polygon));
  // Half-hole exactly when paper lies on one side of the fold line at the
  // punch and not the other: the line forms part of the folded edge there.
  // Probing both sides (rather than testing panel edges) keeps a punch on
  // an interior crease — paper on both sides — classified as a full punch.
  return containing.some(({ line }) => {
    const normal: Vec2 = [-line.unitDirection[1], line.unitDirection[0]];
    const plus: Vec2 = [point[0] + normal[0] * 0.08, point[1] + normal[1] * 0.08];
    const minus: Vec2 = [point[0] - normal[0] * 0.08, point[1] - normal[1] * 0.08];
    return insideFootprint(plus) !== insideFootprint(minus);
  }) ? "half-hole" : "full";
};

/** Semicircle path for a half-hole punch, bulging into the folded paper. */
const halfHolePath = (
  folds: readonly FoldInstruction[],
  panels: readonly PaperVisualPanel[],
  point: Vec2,
): string => {
  const fold = folds.find(({ line }) => Math.abs(
    line.unitDirection[0] * (point[1] - line.point[1])
    - line.unitDirection[1] * (point[0] - line.point[0]),
  ) <= 1e-9);
  const direction = fold?.line.unitDirection ?? [0, 1] as Vec2;
  const normals: readonly Vec2[] = [
    [-direction[1], direction[0]],
    [direction[1], -direction[0]],
  ];
  const inward = normals.find((normal) => {
    const probe: Vec2 = [point[0] + normal[0] * 0.08, point[1] + normal[1] * 0.08];
    return panels.some(({ polygon }) =>
      pointStrictlyInPolygon(probe, polygon) || pointOnPolygonBoundary(probe, polygon));
  }) ?? normals[0]!;
  const start: Vec2 = [
    point[0] - direction[0] * PUNCH_RADIUS,
    point[1] - direction[1] * PUNCH_RADIUS,
  ];
  const end: Vec2 = [
    point[0] + direction[0] * PUNCH_RADIUS,
    point[1] + direction[1] * PUNCH_RADIUS,
  ];
  const cross = direction[0] * inward[1] - direction[1] * inward[0];
  const sweep = cross < 0 ? 1 : 0;
  const fmt = (value: number): string => value.toFixed(4);
  return `M ${fmt(start[0])} ${fmt(start[1])} `
    + `A ${PUNCH_RADIUS} ${PUNCH_RADIUS} 0 0 ${sweep} ${fmt(end[0])} ${fmt(end[1])} Z`;
};

export const renderHolePattern = (holes: readonly Vec2[], title: string): string => {
  const holeSet = new Set(holes.map(([x, y]) => `${x},${y}`));
  const circles: ReturnType<typeof svgCircle>[] = [];
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      const cx = col + 0.5;
      const cy = row + 0.5;
      if (!holeSet.has(`${cx},${cy}`)) {
        circles.push(svgCircle([cx, cy], PUNCH_RADIUS, {
          "data-hole": "none",
          fill: "none",
          stroke: "black",
          "stroke-width": 0.04,
        }));
      }
    }
  }
  // Every hole is a complete filled circle, including mirror-completed
  // half-hole results that land between grid centers. Choices never render
  // a half-circle.
  for (const hole of holes) {
    circles.push(svgCircle(hole, PUNCH_RADIUS, {
      "data-hole": "full",
      fill: "black",
      stroke: "black",
      "stroke-width": 0.04,
    }));
  }
  return svgDocument({
    viewBox: [-0.2, -0.2, 4.4, 4.4],
    title,
    children: [
      svgPolygon(ORIGINAL_SQUARE, {
        fill: "white",
        stroke: "black",
        "stroke-width": 0.08,
      }),
      ...gridLines(),
      ...circles,
    ],
  });
};

/**
 * Number of prompt panels for a fold program: the original unfolded sheet,
 * one panel after each fold, and a final punch panel.
 */
export const paperPanelCount = (folds: readonly FoldInstruction[]): number =>
  folds.length + 2;

/**
 * Render one panel of the scored fold sequence using the DAT/golden visual
 * grammar. Step semantics: step 0 is the original unfolded sheet, step k
 * (1..folds.length) is the sheet after fold k — labelled `peel-back` when
 * fold k peels the top flap back instead of folding the whole stack — and
 * step folds.length + 1 is the punch panel, where a half-hole punch on a
 * folded edge renders as a half-circle. Out-of-range steps clamp to the
 * nearest panel.
 */
export const renderFoldStep = (
  folds: readonly FoldInstruction[],
  punches: readonly Vec2[],
  step: number,
): string => {
  const punchFrame = step > folds.length;
  const completedFoldCount = Math.max(0, Math.min(folds.length, step));
  const panels = computeVisualPanels(folds, completedFoldCount);
  const completedFold = completedFoldCount > 0 ? folds[completedFoldCount - 1] : undefined;
  const completedKind = completedFold === undefined ? undefined : foldKindOf(completedFold);
  const halfHoleCount = punchFrame
    ? punches.filter((point) => classifyPunch(folds, point) === "half-hole").length
    : 0;

  const currentPaper = panels.map(({ polygon }, index) => svgPolygon(polygon, {
    "data-paper-panel": String(index),
    fill: "white",
    stroke: "black",
    "stroke-width": 0.08,
    "stroke-linejoin": "round",
  }));
  const punchMarks = punchFrame
    ? punches.map((point) => classifyPunch(folds, point) === "half-hole"
      ? svgPath(halfHolePath(folds, panels, point), {
        "data-punch-kind": "half-hole",
        fill: "white",
        stroke: "black",
        "stroke-width": 0.07,
      })
      : svgCircle(point, PUNCH_RADIUS, {
        "data-punch-kind": "full",
        fill: "white",
        stroke: "black",
        "stroke-width": 0.07,
      }))
    : [];

  return svgDocument({
    viewBox: [-0.2, -0.2, 4.4, 4.4],
    title: punchFrame
      ? "Paper folding punch"
      : completedFoldCount === 0
        ? "Paper folding original sheet"
        : completedKind === "peel-back"
          ? `Paper folding peel back ${completedFoldCount}`
          : `Paper folding fold ${completedFoldCount}`,
    attributes: {
      "data-panel-kind": punchFrame
        ? "punch"
        : completedFoldCount === 0
          ? "original"
          : completedKind === "peel-back" ? "peel-back" : "fold",
      "data-completed-fold-count": completedFoldCount,
      ...(completedKind === undefined || punchFrame
        ? {}
        : { "data-fold-kind": completedKind }),
      ...(punchFrame ? { "data-half-hole-count": halfHoleCount } : {}),
    },
    children: [
      svgPolygon(ORIGINAL_SQUARE, {
        "data-original-position": "true",
        fill: "none",
        stroke: "black",
        "stroke-dasharray": "0.18 0.14",
        "stroke-width": 0.06,
        "stroke-linejoin": "round",
      }),
      ...currentPaper,
      ...punchMarks,
    ],
  });
};
