import type { Vec3 } from "@manipat/core";

export interface ProjectionFrame {
  readonly viewDirection: Vec3;
  readonly imageRight: Vec3;
  readonly imageUp: Vec3;
}

/**
 * Canonical world axes: +X right, +Y depth/back, +Z up (right-handed).
 *
 * Every frame must satisfy imageRight x imageUp = -viewDirection, i.e. the
 * camera sits at -viewDirection and looks along +viewDirection with
 * imageRight pointing to the viewer's right. The previous FRONT frame used
 * viewDirection [0,-1,0] with imageRight [1,0,0], which is left-handed: it
 * computed visibility from the back (+Y) while drawing +X to the right, a
 * hybrid image no real viewpoint produces (audit P0-2, fixed 2026-12-30).
 *
 * FRONT: camera on the -Y (front) side looking toward +Y (back);
 * imageRight = +X, imageUp = +Z.
 */
export const FRONT_FRAME = Object.freeze({
  viewDirection: [0, 1, 0],
  imageRight: [1, 0, 0],
  imageUp: [0, 0, 1],
} as const satisfies ProjectionFrame);

/** TOP: camera at +Z looking down (-Z); imageRight = +X, imageUp = +Y (back is up-page). */
export const TOP_FRAME = Object.freeze({
  viewDirection: [0, 0, -1],
  imageRight: [1, 0, 0],
  imageUp: [0, 1, 0],
} as const satisfies ProjectionFrame);

/** Right-side end view: camera at +X looking toward the origin (-X); imageRight = +Y. */
export const RIGHT_END_FRAME = Object.freeze({
  viewDirection: [-1, 0, 0],
  imageRight: [0, 1, 0],
  imageUp: [0, 0, 1],
} as const satisfies ProjectionFrame);
