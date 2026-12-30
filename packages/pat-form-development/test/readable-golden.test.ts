import type { Vec2 } from "@manipat/core";
import { describe, expect, it } from "vitest";
import golden from "../../../fixtures/readable-golden.json";
import {
  CUBE,
  buildPresentedFaces,
  createNet,
  createNetFoldSolver,
  type PolyhedronNet,
  type PresentedFormNet,
} from "../src/index.js";

/**
 * Readable golden + invalid-net negatives (batch 6). Adjacency/opposite
 * expectations are hand-derived in fixtures/readable-golden.json.
 */
const pairKey = ([a, b]: readonly [string, string]): string => [a, b].sort().join("|");

describe("readable golden: cube net adjacency", () => {
  it("matches hand-derived opposite pairs and adjacency count", () => {
    const net = createNet(CUBE, 0);
    const solver = createNetFoldSolver(net);
    expect(solver.validNet).toBe(true);
    const analysis = solver.analyze({
      vertices: CUBE.vertices,
      presentedFaces: buildPresentedFaces(CUBE, {}),
      chirality: "original",
    });
    expect(analysis.foldable).toBe(true);
    expect(analysis.oppositePairs.map(pairKey).sort())
      .toEqual(golden.formCubeAdjacency.oppositePairs.map(
        (pair) => pairKey(pair as readonly [string, string]),
      ).sort());
    expect(analysis.adjacentPairs).toHaveLength(golden.formCubeAdjacency.adjacentPairCount);
  });
});

const square = (x: number, y: number): Vec2[] => [
  [x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1],
];

const gridNet = (cells: ReadonlyArray<readonly [number, number]>): PresentedFormNet => {
  const faces = cells.map(([x, y], index) => ({
    faceId: `f${index}`,
    polygon: square(x, y),
  }));
  const connections: Array<{ faceA: string; faceB: string }> = [];
  cells.forEach(([x, y], index) => {
    cells.forEach(([otherX, otherY], other) => {
      if (other > index && Math.abs(x - otherX) + Math.abs(y - otherY) === 1) {
        connections.push({ faceA: `f${index}`, faceB: `f${other}` });
      }
    });
  });
  return { faces, connections };
};

describe("invalid net negatives", () => {
  it("rejects the straight strip of six squares (not a cube net)", () => {
    const net = gridNet([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]);
    const solver = createNetFoldSolver(net);
    // Structurally a tree of squares, but folding it overlaps faces: it
    // must not be foldable into the cube.
    const analysis = solver.analyze({
      vertices: CUBE.vertices,
      presentedFaces: buildPresentedFaces(CUBE, {}),
      chirality: "original",
    });
    expect(analysis.foldable).toBe(false);
  });

  it("rejects the 2x3 rectangle (not a cube net)", () => {
    const net = gridNet([[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]]);
    expect(createNetFoldSolver(net).validNet).toBe(false);
  });

  it("rejects a disconnected net", () => {
    const net = createNet(CUBE, 0);
    const disconnected: PolyhedronNet = {
      ...net,
      connections: net.connections.slice(1),
    };
    expect(createNetFoldSolver(disconnected).validNet).toBe(false);
  });

  it("rejects duplicate face ids", () => {
    const net = createNet(CUBE, 0);
    const duplicated: PolyhedronNet = {
      ...net,
      faces: net.faces.map((face, index) =>
        index === 1 ? { ...face, faceId: net.faces[0]!.faceId } : face),
    };
    expect(createNetFoldSolver(duplicated).validNet).toBe(false);
  });

  it("rejects a connection cycle beyond a spanning tree", () => {
    const net = createNet(CUBE, 0);
    const connected = new Set(net.connections.map(
      ({ faceA, faceB }) => pairKey([faceA, faceB]),
    ));
    const ids = net.faces.map(({ faceId }) => faceId);
    let extra: { faceA: string; faceB: string } | undefined;
    for (const faceA of ids) {
      for (const faceB of ids) {
        if (faceA < faceB && !connected.has(pairKey([faceA, faceB]))) {
          extra = { faceA, faceB };
        }
      }
    }
    expect(extra).toBeDefined();
    const cyclic: PolyhedronNet = {
      ...net,
      connections: [...net.connections, extra!],
    };
    expect(createNetFoldSolver(cyclic).validNet).toBe(false);
  });
});
