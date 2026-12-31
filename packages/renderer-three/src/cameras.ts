import { OrthographicCamera, Vector3 } from "three";

export interface OrthographicCameraOptions {
  readonly viewSize?: number;
  readonly aspect?: number;
  readonly distance?: number;
  readonly near?: number;
  readonly far?: number;
}

const createCamera = (
  position: readonly [number, number, number],
  up: readonly [number, number, number],
  options: OrthographicCameraOptions = {},
): OrthographicCamera => {
  const {
    viewSize = 120,
    aspect = 1,
    distance = 200,
    near = 0.1,
    far = 1000,
  } = options;
  if (viewSize <= 0 || aspect <= 0 || distance <= 0 || near <= 0 || far <= near) {
    throw new RangeError("Camera dimensions and clipping planes must be positive");
  }
  const halfHeight = viewSize / 2;
  const halfWidth = halfHeight * aspect;
  const camera = new OrthographicCamera(
    -halfWidth,
    halfWidth,
    halfHeight,
    -halfHeight,
    near,
    far,
  );
  camera.position.copy(new Vector3(...position).normalize().multiplyScalar(distance));
  camera.up.set(...up);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
};

/**
 * Canonical FRONT_FRAME: camera on the front (-Y) side looking along +Y,
 * up = +Z, so screen-right is +X, matching the SVG front view. (Before
 * 2026-12-30 this camera sat at +Y, mirroring the printed front view.)
 */
export const createFrontCamera = (
  options?: OrthographicCameraOptions,
): OrthographicCamera => createCamera([0, -1, 0], [0, 0, 1], options);

/** Canonical TOP_FRAME: camera at +Z looking along -Z. */
export const createTopCamera = (
  options?: OrthographicCameraOptions,
): OrthographicCamera => createCamera([0, 0, 1], [0, 1, 0], options);

/** Canonical RIGHT_END_FRAME: camera at +X looking along -X. */
export const createRightEndCamera = (
  options?: OrthographicCameraOptions,
): OrthographicCamera => createCamera([1, 0, 0], [0, 0, 1], options);

/** Base Aperture pictorial frame (spin 0, not inverted) used by the SVG generator. */
export const createIsometricOrthographicCamera = (
  options?: OrthographicCameraOptions,
): OrthographicCamera => createCamera([-1, -1, 1], [0, 0, 1], options);

/** Azimuth spin (degrees about +Z) applied to the Aperture pictorial frame. */
export type PictorialSpinDegrees = 0 | 90 | 180 | 270;

/**
 * How the printed Aperture pictorial was presented: the azimuth spin drawn
 * by the generator plus whether the image was inverted (upside down, same
 * camera position, image right/up negated). The interactive preview must
 * start from this exact pose so it matches the question figure instead of
 * the fixed spin-0 view (re-audit P2-9).
 */
export interface PictorialPresentation {
  readonly spin: PictorialSpinDegrees;
  readonly inverted: boolean;
}

export interface PictorialCameraPose {
  /** Unit direction from the object centre toward the camera. */
  readonly direction: readonly [number, number, number];
  /** Camera up hint; lookAt orthonormalizes it into the image-up axis. */
  readonly up: readonly [number, number, number];
}

const rotateAboutZ = (
  [x, y, z]: readonly [number, number, number],
  spin: PictorialSpinDegrees,
): readonly [number, number, number] => {
  switch (spin) {
    case 0: return [x, y, z];
    case 90: return [-y, x, z];
    case 180: return [-x, -y, z];
    case 270: return [y, -x, z];
    default: return spin satisfies never;
  }
};

/**
 * Camera pose reproducing the generator's pictorial frame: spin rotates the
 * whole frame about +Z (camera direction and up together); inversion keeps
 * the camera position and negates the up hint, which negates both image
 * axes (180° roll), exactly as the printed pictorial was rendered.
 */
export const pictorialCameraPose = (
  presentation: PictorialPresentation,
): PictorialCameraPose => {
  const direction = rotateAboutZ([-1, -1, 1], presentation.spin);
  const length = Math.hypot(...direction);
  return {
    direction: [
      direction[0] / length,
      direction[1] / length,
      direction[2] / length,
    ],
    up: presentation.inverted ? [0, 0, -1] : [0, 0, 1],
  };
};

/** Orthographic camera at the printed pictorial pose for a presentation. */
export const createPictorialCamera = (
  presentation: PictorialPresentation,
  options?: OrthographicCameraOptions,
): OrthographicCamera => {
  const pose = pictorialCameraPose(presentation);
  return createCamera(pose.direction, pose.up, options);
};
