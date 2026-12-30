import type { CanonicalMesh } from "@manipat/geometry";
import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  createFrontCamera,
  createIsometricOrthographicCamera,
  manifoldMeshToBufferGeometry,
} from "../src/index.js";

const triangle: CanonicalMesh = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  vertexCount: 3,
  triangleCount: 1,
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
};

describe("Three.js renderer foundations", () => {
  it("converts canonical mesh buffers and computes bounds", () => {
    const geometry = manifoldMeshToBufferGeometry(triangle);
    expect(geometry.getAttribute("position").count).toBe(3);
    expect(geometry.getIndex()?.count).toBe(3);
    expect(geometry.boundingBox?.max.toArray()).toEqual([1, 1, 0]);
    geometry.dispose();
  });

  it("creates canonical orthographic cameras", () => {
    // FRONT_FRAME camera is on the front (-Y) side looking toward +Y, so
    // screen-right is +X and screen-up is +Z, matching the SVG front view.
    // (This assertion previously locked in the mirrored +Y camera of the
    // left-handed FRONT frame, audit P0-2.)
    const front = createFrontCamera({ distance: 100 });
    expect(front.position.toArray()).toEqual([0, -100, 0]);
    expect(new Vector3(10, 0, 0).project(front).x).toBeGreaterThan(0);
    expect(new Vector3(-10, 0, 0).project(front).x).toBeLessThan(0);
    expect(new Vector3(0, 0, 10).project(front).y).toBeGreaterThan(0);

    const isometric = createIsometricOrthographicCamera({ distance: 90 });
    expect(isometric.position.length()).toBeCloseTo(90);
    expect(isometric.position.x).toBeLessThan(0);
    expect(isometric.position.y).toBeLessThan(0);
    expect(isometric.position.z).toBeGreaterThan(0);
    expect(isometric.isOrthographicCamera).toBe(true);
  });
});
