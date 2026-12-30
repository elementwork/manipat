import { EPS, type Vec2 } from "@manipat/core";
import type {
  FoldInstruction,
  FoldKind,
  FoldLine,
  FoldState,
  PaperLayer,
  Punch,
} from "./types.js";

const roundGrid = (value: number): number => Math.round(value * 2) / 2;

export const foldKindOf = (fold: FoldInstruction): FoldKind => fold.kind ?? "full";

export const signedDistanceFromFold = (point: Vec2, line: FoldLine): number => {
  const relative: Vec2 = [point[0] - line.point[0], point[1] - line.point[1]];
  return line.unitDirection[0] * relative[1] - line.unitDirection[1] * relative[0];
};

/** Projection of `point` onto the fold line, along `unitDirection` from `line.point`. */
export const projectionOnFold = (point: Vec2, line: FoldLine): number =>
  (point[0] - line.point[0]) * line.unitDirection[0]
  + (point[1] - line.point[1]) * line.unitDirection[1];

export const reflectPoint = (point: Vec2, line: FoldLine): Vec2 => {
  const relative: Vec2 = [point[0] - line.point[0], point[1] - line.point[1]];
  const projection = relative[0] * line.unitDirection[0] + relative[1] * line.unitDirection[1];
  const projected: Vec2 = [
    line.point[0] + projection * line.unitDirection[0],
    line.point[1] + projection * line.unitDirection[1],
  ];
  return [
    roundGrid(projected[0] * 2 - point[0]),
    roundGrid(projected[1] * 2 - point[1]),
  ];
};

/**
 * Whether a point is on the moving side of the fold and inside its crease
 * segment. Layer movement tests cell centers; the extent test is what makes
 * a partial fold fold only part of the sheet even though its line, extended,
 * would cut more of it.
 */
export const pointMovesUnderFold = (point: Vec2, fold: FoldInstruction): boolean => {
  const distance = signedDistanceFromFold(point, fold.line);
  if (Math.abs(distance) <= EPS.point || Math.sign(distance) !== fold.movingSide) return false;
  if (fold.extent === undefined) return true;
  const projection = projectionOnFold(point, fold.line);
  return projection >= fold.extent.min - EPS.point
    && projection <= fold.extent.max + EPS.point;
};

const tilePolygon = ([x, y]: Vec2): readonly Vec2[] => [
  [x - 0.5, y - 0.5], [x + 0.5, y - 0.5],
  [x + 0.5, y + 0.5], [x - 0.5, y + 0.5],
];

export const createInitialFoldState = (): FoldState => ({
  layers: Array.from({ length: 16 }, (_, index): PaperLayer => {
    const center: Vec2 = [index % 4 + 0.5, Math.floor(index / 4) + 0.5];
    return {
      id: `layer-${index}`,
      polygon: tilePolygon(center),
      currentCenter: center,
      sourceCenter: center,
      transformHistory: [],
      depthOrder: index,
      sourceLayerId: `layer-${index}`,
    };
  }),
  punches: [],
  folds: [],
});

const centerKey = ([x, y]: Vec2): number => Math.round(x * 2) * 16 + Math.round(y * 2);

/**
 * Apply one fold to the layer stack.
 *
 * - full / partial: every layer whose center is on the moving side (and,
 *   for a partial fold, inside the crease segment) reflects across the line.
 * - peel-back: only the topmost layer at each position reflects, and only
 *   where at least one layer stays underneath — the flap is peeled back
 *   without disturbing the stack below it, and single-layer regions (where
 *   no flap covers the sheet) do not move at all.
 *
 * Depth order is rebuilt bottom-to-top after each fold: stationary layers
 * keep their relative order at the bottom, moving layers land on top with
 * their relative order reversed (the flap's top surface ends up facing the
 * stationary stack, its underside outermost).
 */
export const applyFold = (state: FoldState, instruction: FoldInstruction): FoldState => {
  const peelBack = foldKindOf(instruction) === "peel-back";
  const stackSizes = new Map<number, number>();
  const topDepth = new Map<number, number>();
  for (const layer of state.layers) {
    const key = centerKey(layer.currentCenter);
    stackSizes.set(key, (stackSizes.get(key) ?? 0) + 1);
    topDepth.set(key, Math.max(topDepth.get(key) ?? -Infinity, layer.depthOrder));
  }
  const moves = state.layers.map((layer): boolean => {
    if (!pointMovesUnderFold(layer.currentCenter, instruction)) return false;
    if (!peelBack) return true;
    const key = centerKey(layer.currentCenter);
    return (stackSizes.get(key) ?? 0) >= 2 && layer.depthOrder === topDepth.get(key);
  });

  // Bottom-to-top order after the fold, as indices into state.layers.
  const byDepth = state.layers
    .map((_, index) => index)
    .sort((a, b) => state.layers[a]!.depthOrder - state.layers[b]!.depthOrder);
  const stationaryOrder = byDepth.filter((index) => !moves[index]);
  const movingOrder = byDepth.filter((index) => moves[index]).reverse();
  const depthOf = new Map<number, number>();
  [...stationaryOrder, ...movingOrder].forEach((index, depth) => depthOf.set(index, depth));

  return {
    ...state,
    folds: [...state.folds, instruction],
    layers: state.layers.map((layer, index): PaperLayer => {
      const moved = moves[index]!;
      const currentCenter = moved
        ? reflectPoint(layer.currentCenter, instruction.line)
        : layer.currentCenter;
      return {
        ...layer,
        polygon: tilePolygon(currentCenter),
        currentCenter,
        transformHistory: [...layer.transformHistory, { foldId: instruction.id, reflected: moved }],
        depthOrder: depthOf.get(index)!,
      };
    }),
  };
};

/**
 * Layers pierced by a punch centered at `point`: every layer whose unit tile
 * contains the point. An interior punch at a cell center pierces exactly that
 * cell's stack. A punch centered on a fold line / folded edge (half-hole)
 * sits on tile boundaries and pierces the stacks of the tiles it touches on
 * the paper side; the mirror-completion in `unfoldPunches` turns those into
 * complete holes.
 */
export const layersPiercedByPunch = (
  state: FoldState,
  point: Vec2,
): readonly PaperLayer[] => state.layers.filter(({ currentCenter }) =>
  Math.abs(point[0] - currentCenter[0]) <= 0.5 + EPS.point
  && Math.abs(point[1] - currentCenter[1]) <= 0.5 + EPS.point);

/** True when the punch is centered exactly on one of the fold lines. */
export const punchOnFoldLine = (
  folds: readonly FoldInstruction[],
  point: Vec2,
): boolean => folds.some(({ line }) =>
  Math.abs(signedDistanceFromFold(point, line)) <= EPS.point);

export const punchState = (state: FoldState, points: readonly Vec2[]): FoldState => {
  const punches: Punch[] = points.map((point, index) => {
    const layers = layersPiercedByPunch(state, point);
    if (layers.length === 0) throw new RangeError("Punch does not intersect folded paper");
    return {
      id: `punch-${index}`,
      point,
      sourceLayerIds: layers.map(({ sourceLayerId }) => sourceLayerId).sort(),
      halfHole: punchOnFoldLine(state.folds, point),
    };
  });
  return { ...state, punches };
};

/**
 * Unfolded hole centers for the punched state.
 *
 * Each pierced layer contributes the punch point carried back through that
 * layer's own fold history (reflecting across every fold that moved it, in
 * reverse order). For an interior punch this is the layer's source center.
 * For a half-hole punch centered on a fold line, the stationary layer and
 * the folded-over layer both carry the point back to the same place on the
 * crease — the two punched half-circles mirror-complete into exactly one
 * complete round hole, never a pair and never a half-hole.
 */
export const unfoldPunches = (state: FoldState): readonly Vec2[] => {
  const holes = new Map<number, Vec2>();
  for (const punch of state.punches) {
    const pierced = new Set(punch.sourceLayerIds);
    for (const layer of state.layers) {
      if (!pierced.has(layer.sourceLayerId)) continue;
      let point = punch.point;
      for (let index = state.folds.length - 1; index >= 0; index -= 1) {
        if (layer.transformHistory[index]?.reflected === true) {
          point = reflectPoint(point, state.folds[index]!.line);
        }
      }
      holes.set(centerKey(point), point);
    }
  }
  return [...holes.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
};
