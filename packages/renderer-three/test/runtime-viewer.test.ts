import { LineDashedMaterial, Scene, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  createFrontCamera,
  createInteractiveRuntimeViewer,
  createVoxelInstancedRender,
} from "../src/index.js";

describe("interactive runtime foundations", () => {
  it("fails clearly when mounted outside a browser WebGL environment", () => {
    expect(() => createInteractiveRuntimeViewer(
      {} as HTMLElement,
      new Scene(),
      createFrontCamera(),
    )).toThrow(/browser DOM\/WebGL environment/);
  });

  it("supports voxel highlighting plus surface, edge, and hidden-line controls", () => {
    using voxels = createVoxelInstancedRender([[0, 0, 0], [1, 0, 0], [0, 1, 0]]);
    voxels.setHighlighted([1]);
    expect(voxels.mesh.instanceColor).not.toBeNull();
    voxels.clearHighlight();
    expect(() => voxels.setHighlighted([3])).toThrow(RangeError);

    expect(voxels.edges.visible).toBe(true);
    expect(voxels.hiddenEdges.visible).toBe(false);
    expect(voxels.depthOccluder.visible).toBe(false);
    voxels.setGhosted(true);
    expect(voxels.mesh.material).toMatchObject({ transparent: true, opacity: 0.18 });
    expect(voxels.hiddenEdges.visible).toBe(true);
    expect(voxels.hiddenEdges.material).toBeInstanceOf(LineDashedMaterial);
    expect(voxels.depthOccluder.visible).toBe(true);

    voxels.setSurfaceVisible(false);
    expect(voxels.mesh.visible).toBe(false);
    voxels.setEdgesVisible(false);
    expect(voxels.edges.visible).toBe(false);
    expect(voxels.hiddenEdges.visible).toBe(false);
    expect(voxels.depthOccluder.visible).toBe(false);
    voxels.setEdgesVisible(true);
    expect(voxels.hiddenEdges.visible).toBe(true);
  });
});

describe("pictorial presentation camera pose", () => {
  it("matches the printed pictorial frame for every spin and inversion", async () => {
    const { createPictorialCamera, pictorialCameraPose } =
      await import("../src/index.js");
    // Generator frame (spin 0): viewDirection (1,1,-1)/sqrt3,
    // imageRight (1,-1,0)/sqrt2, imageUp (1,1,2)/sqrt6; spin rotates the
    // frame about +Z, inversion negates imageRight/imageUp.
    const rotate = ([x, y, z]: readonly number[], spin: number): number[] => {
      switch (spin) {
        case 90: return [-y!, x!, z!];
        case 180: return [-x!, -y!, z!];
        case 270: return [y!, -x!, z!];
        default: return [x!, y!, z!];
      }
    };
    for (const spin of [0, 90, 180, 270] as const) {
      for (const inverted of [false, true]) {
        const sign = inverted ? -1 : 1;
        const expectedRight = rotate([1, -1, 0], spin).map((v) => sign * v / Math.sqrt(2));
        const expectedUp = rotate([1, 1, 2], spin).map((v) => sign * v / Math.sqrt(6));
        const expectedDirection = rotate([-1, -1, 1], spin).map((v) => v / Math.sqrt(3));
        const pose = pictorialCameraPose({ spin, inverted });
        pose.direction.forEach((value, index) =>
          expect(value).toBeCloseTo(expectedDirection[index]!, 10));
        const camera = createPictorialCamera({ spin, inverted });
        camera.updateMatrixWorld(true);
        const right = new Vector3(1, 0, 0).transformDirection(camera.matrixWorld);
        const up = new Vector3(0, 1, 0).transformDirection(camera.matrixWorld);
        [right.x, right.y, right.z].forEach((value, index) =>
          expect(value).toBeCloseTo(expectedRight[index]!, 10));
        [up.x, up.y, up.z].forEach((value, index) =>
          expect(value).toBeCloseTo(expectedUp[index]!, 10));
      }
    }
  });

  it("places the front preset on the canonical -Y side", async () => {
    const { directionForPreset, upForPreset } = await import("../src/index.js");
    expect(directionForPreset("front").toArray()).toEqual([0, -1, 0]);
    expect(upForPreset("front").toArray()).toEqual([0, 0, 1]);
  });
});
