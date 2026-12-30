import { describe, expect, it } from "vitest";
import {
  FRONT_FRAME,
  RIGHT_END_FRAME,
  TOP_FRAME,
  createManifoldKernel,
  createOrthographicView,
  createPictorialFaces,
  measureLogicalEdgeVisibility,
  type ProjectionFrame,
} from "../src/index.js";

const cross = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): readonly [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

describe("canonical projection frames", () => {
  it("are all right-handed: imageRight x imageUp = -viewDirection", () => {
    // Regression (audit P0-2): the old FRONT frame (viewDirection [0,-1,0],
    // imageRight [1,0,0]) was left-handed, computing visibility from the
    // back while drawing +X to the right.
    for (const frame of [FRONT_FRAME, TOP_FRAME, RIGHT_END_FRAME]) {
      // `+ 0` normalizes -0 so toEqual does not fail on signed zero.
      expect(cross(frame.imageRight, frame.imageUp)).toEqual([
        -frame.viewDirection[0] + 0,
        -frame.viewDirection[1] + 0,
        -frame.viewDirection[2] + 0,
      ]);
    }
    // Front camera sits on the -Y side and looks toward +Y (back).
    expect(FRONT_FRAME.viewDirection).toEqual([0, 1, 0]);
    expect(FRONT_FRAME.imageRight).toEqual([1, 0, 0]);
    expect(FRONT_FRAME.imageUp).toEqual([0, 0, 1]);
  });

  it("draws a front pocket solid on the left and a back pocket dashed on the right", async () => {
    // Known-answer asymmetric solid, hand-derived expectations:
    // - body 60 (X) x 40 (Y) x 40 (Z), centered at the origin, so the front
    //   face is y=-20 and the back face is y=+20;
    // - front pocket: 16x16 opening in the front face at x in [-22,-6]
    //   (left), z in [-2,14] (upper);
    // - back pocket: 16x16 opening in the back face at x in [6,22]
    //   (right), z in [-14,2] (lower).
    // From the front (-Y), the front pocket edges are visible (solid) at
    // their true left/upper position and the back pocket edges are hidden
    // (dashed) at their true right/lower position. The old left-handed
    // frame swapped the solid/dashed assignment.
    const kernel = await createManifoldKernel();
    using body = kernel.cube([60, 40, 40], true);
    using frontCutterBase = kernel.cube([16, 20, 16], true);
    using frontCutter = kernel.translate(frontCutterBase, [-14, -20, 6]);
    using afterFront = kernel.difference(body, frontCutter);
    using backCutterBase = kernel.cube([16, 20, 16], true);
    using backCutter = kernel.translate(backCutterBase, [14, 20, -6]);
    using solid = kernel.difference(afterFront, backCutter);

    const view = createOrthographicView(kernel.getMesh(solid), FRONT_FRAME, {
      subdivisions: 6,
      visibilityRule: "midpoint",
    });

    const hasSegment = (
      segments: typeof view.visible,
      ax: number,
      ay: number,
      bx: number,
      by: number,
    ): boolean => segments.some(({ a, b }) =>
      (Math.abs(a[0] - ax) < 1e-4 && Math.abs(a[1] - ay) < 1e-4
        && Math.abs(b[0] - bx) < 1e-4 && Math.abs(b[1] - by) < 1e-4)
      || (Math.abs(a[0] - bx) < 1e-4 && Math.abs(a[1] - by) < 1e-4
        && Math.abs(b[0] - ax) < 1e-4 && Math.abs(b[1] - ay) < 1e-4));

    // Front pocket rectangle (left/upper): solid, not dashed.
    for (const [ax, ay, bx, by] of [
      [-22, -2, -22, 14],
      [-6, -2, -6, 14],
      [-22, 14, -6, 14],
      [-22, -2, -6, -2],
    ] as const) {
      expect(hasSegment(view.visible, ax, ay, bx, by), `visible ${ax},${ay}-${bx},${by}`).toBe(true);
      expect(hasSegment(view.hidden, ax, ay, bx, by), `hidden ${ax},${ay}-${bx},${by}`).toBe(false);
    }
    // Back pocket rectangle (right/lower): dashed, not solid.
    for (const [ax, ay, bx, by] of [
      [6, -14, 6, 2],
      [22, -14, 22, 2],
      [6, 2, 22, 2],
      [6, -14, 22, -14],
    ] as const) {
      expect(hasSegment(view.hidden, ax, ay, bx, by), `hidden ${ax},${ay}-${bx},${by}`).toBe(true);
      expect(hasSegment(view.visible, ax, ay, bx, by), `visible ${ax},${ay}-${bx},${by}`).toBe(false);
    }
    // Outer silhouette at true left/right extent.
    expect(view.bounds).toEqual({ min: [-30, -20], max: [30, 20] });
  });

  it("shades pictorial faces and measures edge visibility from the camera side", async () => {
    const kernel = await createManifoldKernel();
    using cube = kernel.cube([40, 30, 20], true);
    const mesh = kernel.getMesh(cube);
    const isometric: ProjectionFrame = {
      viewDirection: [1 / Math.sqrt(3), 1 / Math.sqrt(3), -1 / Math.sqrt(3)],
      imageRight: [1 / Math.sqrt(2), -1 / Math.sqrt(2), 0],
      imageUp: [1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)],
    };

    const pictorial = createPictorialFaces(mesh, isometric);
    expect(pictorial.faces.length).toBeGreaterThan(0);
    // Top (+Z), -X and -Y faces are front-facing and shade differently, so
    // the drawing cannot Necker-reverse like a pure wireframe.
    const shades = new Set(pictorial.faces.map(({ shade }) => shade.toFixed(3)));
    expect(shades.size).toBeGreaterThanOrEqual(3);
    expect(pictorial.projectedArea).toBeGreaterThan(0);
    // Painter order: far faces first.
    const depths = pictorial.faces.map(({ depth }) => depth);
    expect(depths).toEqual([...depths].sort((a, b) => b - a));

    const edges = measureLogicalEdgeVisibility(mesh, isometric);
    expect(edges).toHaveLength(12);
    // The far corner edges are hidden; the near corner edges are visible.
    expect(edges.some(({ visibleFraction }) => visibleFraction === 0)).toBe(true);
    expect(edges.some(({ visibleFraction }) => visibleFraction === 1)).toBe(true);
  });
});
