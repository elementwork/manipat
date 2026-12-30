import type { Segment2 } from "@manipat/core";
import type { TfePresentedView, TfeViewName } from "./types.js";

/**
 * Exact orthogonal-solid consistency check for TFE drawings.
 *
 * When every segment in the two given views and the choice is
 * axis-aligned, the solid (if one exists) is an orthogonal polyhedron:
 * a union of cells of the coordinate grid formed by all segment endpoint
 * coordinates (coordinates within the solver tolerance of each other are
 * merged, since clip artifacts produce near-duplicate planes). This
 * module decides, by SAT, whether a cell assignment exists whose three
 * orthographic drawings match the presented ones exactly:
 *
 * - Variables: one boolean per grid cell (filled / empty).
 * - A grid edge (along one axis, at fixed coordinates on the other two)
 *   exists iff the four cells around it are not in a no-edge pattern
 *   (0 filled, 4 filled, or 2 side-adjacent filled = flat face).
 * - For every atomic grid segment in every view (between consecutive
 *   grid coordinates along a grid line), the predicted status is:
 *   visible iff some edge projecting there has no occluding material in
 *   front of it (material on both sides of the edge line in a front
 *   column, which is what blocks the viewing ray through the edge
 *   midpoint); hidden iff no visible edge projects there but some
 *   occluded edge does; none iff no edge projects there.
 *   The drawn status of an atomic segment is read at its midpoint, so a
 *   drawn segment that starts or ends inside the atomic interval (clip
 *   artifacts) still counts for the interval it mostly covers.
 * - Atomic intervals shorter than 1 model unit only require that an edge
 *   exists there, without constraining visible vs hidden: at that scale
 *   the drawn status is below reliable line resolution (the projection
 *   code's visibility sampling also produces status artifacts on such
 *   slivers). Longer intervals constrain status exactly.
 *
 * "inconsistent" therefore means no orthogonal solid realizes the three
 * drawings under exact visible/hidden semantics. Note the generator's
 * own visibility computation samples edge midpoints over subdivisions,
 * so it occasionally draws a segment whose status is wrong on part of
 * its length; such questions are rejected by this check, which is the
 * desired quality gate (a student applying exact DAT conventions would
 * find the drawing contradictory).
 *
 * Returns "unknown" when the check does not apply (diagonal/curved
 * segments present, grid too large) or the SAT search exceeds its time
 * budget; the solver then relies on the correspondence checks only.
 */

type Axis = 0 | 1 | 2;

const VIEW_AXES: Readonly<Record<TfeViewName, {
  readonly u: Axis;
  readonly v: Axis;
  readonly depth: Axis;
  readonly near: 1 | -1;
}>> = {
  front: { u: 0, v: 2, depth: 1, near: -1 },
  top: { u: 0, v: 1, depth: 2, near: 1 },
  end: { u: 1, v: 2, depth: 0, near: 1 },
};

const COORDINATE_MERGE_TOLERANCE = 0.01;
const THIN_INTERVAL_RELAXATION = 1;
const MAX_CELLS = 2500;
const SAT_TIME_BUDGET_MS = 2000;

interface TaggedSegment extends Segment2 {
  readonly status: "visible" | "hidden";
}

const taggedSegments = (diagram: TfePresentedView): readonly TaggedSegment[] => [
  ...diagram.view.visible.map((segment) => ({ ...segment, status: "visible" as const })),
  ...diagram.view.hidden.map((segment) => ({ ...segment, status: "hidden" as const })),
];

type SatResult = boolean | null;

/** Watched-literal DPLL. Clauses are arrays of nonzero literals. */
const solveSat = (
  numVars: number,
  clauses: readonly (readonly number[])[],
  branchVars: readonly number[],
  timeBudgetMs: number,
): SatResult => {
  const assignment = new Int8Array(numVars + 1);
  const trail: number[] = [];
  const watchers = new Map<number, number[]>();
  const watchPositions = clauses.map((clause) => [0, Math.min(1, clause.length - 1)] as [number, number]);
  const literalValue = (literal: number): number => {
    const value = assignment[Math.abs(literal)] ?? 0;
    return value === 0 ? 0 : (literal > 0 ? value : -value);
  };
  const addWatcher = (literal: number, clauseIndex: number): void => {
    const list = watchers.get(literal);
    if (list === undefined) watchers.set(literal, [clauseIndex]);
    else list.push(clauseIndex);
  };
  clauses.forEach((clause, clauseIndex) => {
    if (clause.length === 1) {
      addWatcher(clause[0]!, clauseIndex);
    } else {
      addWatcher(clause[watchPositions[clauseIndex]![0]]!, clauseIndex);
      addWatcher(clause[watchPositions[clauseIndex]![1]]!, clauseIndex);
    }
  });
  const start = Date.now();
  let nodes = 0;

  const propagate = (queue: number[]): boolean => {
    while (queue.length > 0) {
      const literal = queue.pop()!;
      const list = watchers.get(-literal);
      if (list === undefined) continue;
      const keep: number[] = [];
      for (let index = 0; index < list.length; index += 1) {
        const clauseIndex = list[index]!;
        const clause = clauses[clauseIndex]!;
        if (clause.length === 1) {
          if (literalValue(clause[0]!) === -1) {
            watchers.set(-literal, keep.concat(list.slice(index)));
            return false;
          }
          keep.push(clauseIndex);
          continue;
        }
        let [watch0, watch1] = watchPositions[clauseIndex]!;
        if (clause[watch0] === -literal) {
          const swap = watch0;
          watch0 = watch1;
          watch1 = swap;
          watchPositions[clauseIndex] = [watch0, watch1];
        }
        if (clause[watch1] !== -literal || literalValue(clause[watch0]!) === 1) {
          keep.push(clauseIndex);
          continue;
        }
        let replacement = -1;
        for (let i = 0; i < clause.length; i += 1) {
          if (i === watch0 || i === watch1) continue;
          if (literalValue(clause[i]!) !== -1) {
            replacement = i;
            break;
          }
        }
        if (replacement >= 0) {
          watchPositions[clauseIndex] = [watch0, replacement];
          addWatcher(clause[replacement]!, clauseIndex);
          continue;
        }
        keep.push(clauseIndex);
        const value = literalValue(clause[watch0]!);
        if (value === -1) {
          watchers.set(-literal, keep.concat(list.slice(index + 1)));
          return false;
        }
        if (value === 0) {
          const unit = clause[watch0]!;
          assignment[Math.abs(unit)] = unit > 0 ? 1 : -1;
          trail.push(unit);
          queue.push(unit);
        }
      }
      watchers.set(-literal, keep);
    }
    return true;
  };

  const undo = (mark: number): void => {
    while (trail.length > mark) {
      assignment[Math.abs(trail.pop()!)] = 0;
    }
  };

  const initialQueue: number[] = [];
  for (const clause of clauses) {
    if (clause.length !== 1) continue;
    const value = literalValue(clause[0]!);
    if (value === -1) return false;
    if (value === 0) {
      assignment[Math.abs(clause[0]!)] = clause[0]! > 0 ? 1 : -1;
      trail.push(clause[0]!);
      initialQueue.push(clause[0]!);
    }
  }
  if (!propagate(initialQueue)) return false;

  const search = (): boolean => {
    nodes += 1;
    if ((nodes & 1023) === 0 && Date.now() - start > timeBudgetMs) {
      throw new Error("sat-timeout");
    }
    let variable = 0;
    for (const candidate of branchVars) {
      if (assignment[candidate] === 0) {
        variable = candidate;
        break;
      }
    }
    if (variable === 0) {
      for (const clause of clauses) {
        if (!clause.some((literal) => literalValue(literal) === 1)) {
          const unassigned = clause.find((literal) => literalValue(literal) === 0);
          if (unassigned === undefined) return false;
          variable = Math.abs(unassigned);
          break;
        }
      }
      if (variable === 0) return true;
    }
    for (const value of [1, -1] as const) {
      const mark = trail.length;
      assignment[variable] = value;
      trail.push(value > 0 ? variable : -variable);
      if (propagate([value > 0 ? variable : -variable]) && search()) return true;
      undo(mark);
    }
    return false;
  };

  try {
    return search();
  } catch {
    return null;
  }
};

export type OrthogonalSolidConsistency = "consistent" | "inconsistent" | "unknown";

export const checkOrthogonalSolidConsistency = (
  givenViews: readonly TfePresentedView[],
  missingView: TfeViewName,
  choice: TfePresentedView,
): OrthogonalSolidConsistency => {
  const diagrams: readonly TfePresentedView[] = [
    ...givenViews,
    { name: missingView, view: choice.view },
  ];
  for (const diagram of diagrams) {
    for (const segment of taggedSegments(diagram)) {
      const axisAligned = Math.abs(segment.a[0] - segment.b[0]) <= 1e-9
        || Math.abs(segment.a[1] - segment.b[1]) <= 1e-9;
      if (!axisAligned) return "unknown";
    }
  }
  const coordinateSets: Array<Set<number>> = [new Set(), new Set(), new Set()];
  for (const diagram of diagrams) {
    const { u, v } = VIEW_AXES[diagram.name];
    for (const segment of taggedSegments(diagram)) {
      for (const point of [segment.a, segment.b]) {
        coordinateSets[u]!.add(point[0]);
        coordinateSets[v]!.add(point[1]);
      }
    }
  }
  const coordinates = coordinateSets.map((set) => {
    const sorted = [...set].sort((a, b) => a - b);
    const merged: number[] = [];
    for (const value of sorted) {
      if (merged.length === 0 || value - merged[merged.length - 1]! > COORDINATE_MERGE_TOLERANCE) {
        merged.push(value);
      }
    }
    return merged;
  });
  const cellCounts = coordinates.map((axisCoordinates) => axisCoordinates.length - 1);
  if (cellCounts.some((count) => count <= 0)
    || cellCounts[0]! * cellCounts[1]! * cellCounts[2]! > MAX_CELLS) {
    return "unknown";
  }

  let numVars = 0;
  const clauses: number[][] = [];
  const newVar = (): number => {
    numVars += 1;
    return numVars;
  };
  const cellVars = new Map<string, number>();
  const cellVar = (i: number, j: number, k: number): number => {
    if (i < 0 || j < 0 || k < 0
      || i >= cellCounts[0]! || j >= cellCounts[1]! || k >= cellCounts[2]!) {
      return 0;
    }
    const key = `${i},${j},${k}`;
    let variable = cellVars.get(key);
    if (variable === undefined) {
      variable = newVar();
      cellVars.set(key, variable);
    }
    return variable;
  };
  for (let i = 0; i < cellCounts[0]!; i += 1) {
    for (let j = 0; j < cellCounts[1]!; j += 1) {
      for (let k = 0; k < cellCounts[2]!; k += 1) cellVar(i, j, k);
    }
  }
  const cellBranchVars = [...cellVars.values()];
  const trueVar = newVar();
  clauses.push([trueVar]);

  const andCache = new Map<string, number>();
  const andVar = (literals: readonly number[]): number => {
    const unique = [...new Set(literals.filter((literal) => literal !== trueVar))]
      .sort((a, b) => a - b);
    if (unique.some((literal) => literal === 0)) return 0;
    if (unique.length === 0) return trueVar;
    if (unique.length === 1) return unique[0]!;
    const key = unique.join(",");
    let variable = andCache.get(key);
    if (variable === undefined) {
      variable = newVar();
      andCache.set(key, variable);
      for (const literal of unique) clauses.push([-variable, literal]);
      clauses.push([variable, ...unique.map((literal) => -literal)]);
    }
    return variable;
  };
  const orCache = new Map<string, number>();
  const orVar = (literals: readonly number[]): number => {
    const unique = [...new Set(literals.filter((literal) => literal !== 0))]
      .sort((a, b) => a - b);
    if (unique.some((literal) => literal === trueVar)) return trueVar;
    if (unique.length === 0) return 0;
    if (unique.length === 1) return unique[0]!;
    const key = unique.join(",");
    let variable = orCache.get(key);
    if (variable === undefined) {
      variable = newVar();
      orCache.set(key, variable);
      for (const literal of unique) clauses.push([variable, -literal]);
      clauses.push([-variable, ...unique]);
    }
    return variable;
  };
  const notLiteral = (literal: number): number =>
    (literal === 0 ? trueVar : literal === trueVar ? 0 : -literal);

  const edgeCache = new Map<string, number>();
  const edgeVar = (axis: Axis, i: number, j: number, k: number): number => {
    const key = `${axis},${i},${j},${k}`;
    let variable = edgeCache.get(key);
    if (variable !== undefined) return variable;
    const cells = axis === 0
      ? [cellVar(i, j - 1, k - 1), cellVar(i, j, k - 1), cellVar(i, j - 1, k), cellVar(i, j, k)]
      : axis === 1
        ? [cellVar(i - 1, j, k - 1), cellVar(i, j, k - 1), cellVar(i - 1, j, k), cellVar(i, j, k)]
        : [cellVar(i - 1, j - 1, k), cellVar(i, j - 1, k), cellVar(i - 1, j, k), cellVar(i, j, k)];
    variable = newVar();
    edgeCache.set(key, variable);
    // No-edge patterns over the four cells around the edge, in the order
    // (-,-), (+,-), (-,+), (+,+) on the two perpendicular axes: empty,
    // full, and the four side-adjacent pairs (flat face).
    const noEdgePatterns = new Set([0, 15, 0b0011, 0b1100, 0b0101, 0b1010]);
    for (let mask = 0; mask < 16; mask += 1) {
      let conflict = false;
      const patternLiterals: number[] = [];
      for (let bit = 0; bit < 4; bit += 1) {
        const filled = (mask >> bit) & 1;
        const cell = cells[bit]!;
        if (cell === 0) {
          if (filled) conflict = true;
          continue;
        }
        patternLiterals.push(filled ? cell : -cell);
      }
      if (conflict) continue;
      clauses.push([
        noEdgePatterns.has(mask) ? -variable : variable,
        ...patternLiterals.map((literal) => -literal),
      ]);
    }
    return variable;
  };

  const atomicStatus = (
    diagram: TfePresentedView,
    axisU: Axis,
    intervalU: number,
    gridV: number,
  ): "visible" | "hidden" | "none" => {
    const axes = VIEW_AXES[diagram.name];
    const axisV = axes.u === axisU ? axes.v : axes.u;
    const midpoint = (coordinates[axisU]![intervalU]! + coordinates[axisU]![intervalU + 1]!) / 2;
    const vCoordinate = coordinates[axisV]![gridV]!;
    let status: "visible" | "hidden" | "none" = "none";
    for (const segment of taggedSegments(diagram)) {
      const u1 = axisU === axes.u ? segment.a[0] : segment.a[1];
      const u2 = axisU === axes.u ? segment.b[0] : segment.b[1];
      const v1 = axisU === axes.u ? segment.a[1] : segment.a[0];
      const v2 = axisU === axes.u ? segment.b[1] : segment.b[0];
      if (Math.abs(v1 - vCoordinate) > COORDINATE_MERGE_TOLERANCE
        || Math.abs(v2 - vCoordinate) > COORDINATE_MERGE_TOLERANCE) {
        continue;
      }
      if (Math.min(u1, u2) <= midpoint + 1e-9 && Math.max(u1, u2) >= midpoint - 1e-9) {
        if (segment.status === "visible") return "visible";
        status = "hidden";
      }
    }
    return status;
  };

  for (const diagram of diagrams) {
    const axes = VIEW_AXES[diagram.name];
    for (const axisU of [axes.u, axes.v] as const) {
      const axisV = axisU === axes.u ? axes.v : axes.u;
      for (let intervalU = 0; intervalU < cellCounts[axisU]!; intervalU += 1) {
        for (let gridV = 0; gridV <= cellCounts[axisV]!; gridV += 1) {
          const status = atomicStatus(diagram, axisU, intervalU, gridV);
          const intervalLength = coordinates[axisU]![intervalU + 1]!
            - coordinates[axisU]![intervalU]!;
          const thinRelaxation = intervalLength < THIN_INTERVAL_RELAXATION;
          // Occluder column at each depth interval: material on both
          // sides of the edge line in that front column.
          const columnLiterals: number[] = [];
          for (let depthInterval = 0; depthInterval < cellCounts[axes.depth]!; depthInterval += 1) {
            const first = [0, 0, 0];
            first[axisU] = intervalU;
            first[axisV] = gridV - 1;
            first[axes.depth] = depthInterval;
            const second = [0, 0, 0];
            second[axisU] = intervalU;
            second[axisV] = gridV;
            second[axes.depth] = depthInterval;
            columnLiterals.push(andVar([
              cellVar(first[0]!, first[1]!, first[2]!),
              cellVar(second[0]!, second[1]!, second[2]!),
            ]));
          }
          const occluderAtLevel: number[] = [];
          if (axes.near < 0) {
            let accumulated = 0;
            for (let level = 0; level <= cellCounts[axes.depth]!; level += 1) {
              occluderAtLevel.push(accumulated);
              if (level < cellCounts[axes.depth]!) {
                accumulated = orVar([accumulated, columnLiterals[level]!]);
              }
            }
          } else {
            const suffix: number[] = new Array(cellCounts[axes.depth]! + 1).fill(0);
            let accumulated = 0;
            for (let level = cellCounts[axes.depth]!; level >= 0; level -= 1) {
              suffix[level] = accumulated;
              if (level > 0) accumulated = orVar([accumulated, columnLiterals[level - 1]!]);
            }
            occluderAtLevel.push(...suffix);
          }
          const visibleLiterals: number[] = [];
          const hiddenLiterals: number[] = [];
          const edgeLiterals: number[] = [];
          for (let level = 0; level <= cellCounts[axes.depth]!; level += 1) {
            const indices = [0, 0, 0];
            indices[axisU] = intervalU;
            indices[axisV] = gridV;
            indices[axes.depth] = level;
            const edge = edgeVar(axisU, indices[0]!, indices[1]!, indices[2]!);
            edgeLiterals.push(edge);
            visibleLiterals.push(andVar([edge, notLiteral(occluderAtLevel[level]!)]));
            hiddenLiterals.push(andVar([edge, occluderAtLevel[level]!]));
          }
          if (status === "visible" && !thinRelaxation) {
            clauses.push(visibleLiterals.filter((literal) => literal !== 0));
          } else if (status === "hidden" && !thinRelaxation) {
            for (const literal of visibleLiterals) {
              if (literal !== 0) clauses.push([-literal]);
            }
            clauses.push(hiddenLiterals.filter((literal) => literal !== 0));
          } else if (status !== "none") {
            clauses.push(edgeLiterals);
          } else {
            for (const literal of edgeLiterals) clauses.push([-literal]);
          }
        }
      }
    }
  }

  const result = solveSat(numVars, clauses, cellBranchVars, SAT_TIME_BUDGET_MS);
  if (result === null) return "unknown";
  return result ? "consistent" : "inconsistent";
};
